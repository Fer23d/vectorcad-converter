import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { consumeRateLimit, requestAddress } from "@/lib/security/rate-limit";
import { createSupabaseAuthServerClient } from "@/lib/supabase/server";
import { recordSecurityEvent } from "@/lib/security/security-events";

type MfaAdminFactor = {
  id?: string;
  factor_type?: string;
  status?: string;
};

type OwnTotpFactor = {
  id: string;
  factor_type: "totp";
  status?: string;
};

function safeReason(value: unknown) {
  return typeof value === "string" ? value.slice(0, 80) : "UNSPECIFIED";
}

function ownTotpFactors(factors: unknown): OwnTotpFactor[] {
  if (!Array.isArray(factors)) return [];
  return factors.filter((factor): factor is OwnTotpFactor => {
    if (!factor || typeof factor !== "object") return false;
    const row = factor as MfaAdminFactor;
    return typeof row.id === "string" && row.factor_type === "totp";
  });
}

export async function POST(request: Request) {
  const adminAuth = await requireAdmin(request);
  if ("response" in adminAuth) return adminAuth.response;

  const limit = await consumeRateLimit(`auth:mfa:reset:user:${adminAuth.user.id}`, 5, 60 * 60 * 1000, { failureMode: "closed" });
  if (!limit.allowed) {
    await recordSecurityEvent({
      eventType: "MFA_RESET",
      success: false,
      userId: adminAuth.user.id,
      ip: requestAddress(request),
      userAgent: request.headers.get("user-agent"),
      metadata: { reason: "RATE_LIMITED" },
    });
    return NextResponse.json(
      { error: "Muitas tentativas. Aguarde antes de tentar novamente." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds || 3600) } },
    );
  }

  const body = await request.json().catch(() => ({}));
  const requestedFactorId = typeof body.factorId === "string" ? body.factorId.trim() : "";

  const { data, error } = await adminAuth.adminClient.auth.admin.mfa.listFactors({
    userId: adminAuth.user.id,
  });

  if (error) {
    await recordSecurityEvent({
      eventType: "MFA_RESET",
      success: false,
      userId: adminAuth.user.id,
      ip: requestAddress(request),
      userAgent: request.headers.get("user-agent"),
      metadata: { reason: "LIST_FACTORS_FAILED", code: safeReason(error.name || error.message) },
    });
    return NextResponse.json({ error: "Não foi possível validar os fatores MFA." }, { status: 500 });
  }

  const totpFactors = ownTotpFactors(data?.factors);

  // Removing a verified authenticator requires proof of the current second factor (AAL2).
  // A password-only (AAL1) session may only clear an unfinished, unverified enrollment.
  const hasVerifiedFactor = totpFactors.some((factor) => factor.status === "verified");
  if (hasVerifiedFactor) {
    const authClient = createSupabaseAuthServerClient(adminAuth.token);
    const { data: aal, error: aalError } = await authClient.auth.mfa.getAuthenticatorAssuranceLevel(adminAuth.token);
    if (aalError || aal?.currentLevel !== "aal2") {
      await recordSecurityEvent({
        eventType: "MFA_RESET",
        success: false,
        userId: adminAuth.user.id,
        ip: requestAddress(request),
        userAgent: request.headers.get("user-agent"),
        metadata: { reason: aalError ? "AAL_LOOKUP_FAILED" : "AAL2_REQUIRED", currentLevel: aal?.currentLevel || null },
      });
      return NextResponse.json(
        { error: "Confirme o código do seu autenticador atual antes de redefinir o MFA.", code: "MFA_REQUIRED" },
        { status: 403 },
      );
    }
  }
  const factorsToRemove = requestedFactorId
    ? totpFactors.filter((factor) => factor.id === requestedFactorId)
    : totpFactors;

  if (factorsToRemove.length === 0) {
    await recordSecurityEvent({
      eventType: "MFA_RESET",
      success: false,
      userId: adminAuth.user.id,
      ip: requestAddress(request),
      userAgent: request.headers.get("user-agent"),
      metadata: { reason: requestedFactorId ? "TOTP_FACTOR_NOT_FOUND" : "NO_TOTP_FACTOR" },
    });
    return NextResponse.json({ error: "Nenhum fator TOTP elegível para redefinição foi encontrado." }, { status: 404 });
  }

  for (const factor of factorsToRemove) {
    const deleteResult = await adminAuth.adminClient.auth.admin.mfa.deleteFactor({
      userId: adminAuth.user.id,
      id: factor.id,
    });

    if (deleteResult.error) {
      await recordSecurityEvent({
        eventType: "MFA_RESET",
        success: false,
        userId: adminAuth.user.id,
        ip: requestAddress(request),
        userAgent: request.headers.get("user-agent"),
        metadata: { reason: "DELETE_FACTOR_FAILED", code: safeReason(deleteResult.error.name || deleteResult.error.message) },
      });
      return NextResponse.json({ error: "Não foi possível redefinir o MFA administrativo." }, { status: 500 });
    }
  }

  await recordSecurityEvent({
    eventType: "MFA_RESET",
    success: true,
    userId: adminAuth.user.id,
    ip: requestAddress(request),
    userAgent: request.headers.get("user-agent"),
    metadata: {
      factorType: "totp",
      removedFactors: factorsToRemove.length,
    },
  });

  return NextResponse.json({ ok: true, removedFactors: factorsToRemove.length });
}
