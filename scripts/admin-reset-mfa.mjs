// Recuperação de MFA de administrador (perdeu o celular do autenticador).
// Roda só no terminal, com a service role. Uso (PowerShell):
//   $env:SUPABASE_SERVICE_ROLE_KEY = "<secret key>"
//   $env:NEXT_PUBLIC_SUPABASE_URL  = "<url do projeto>"
//   node scripts/admin-reset-mfa.mjs admin@exemplo.com --confirm
import { createClient } from "@supabase/supabase-js";

function cleanEnv(value) {
  return value?.trim().replace(/^["']|["']$/g, "") || "";
}

const supabaseUrl = cleanEnv(process.env.SUPABASE_URL) || cleanEnv(process.env.NEXT_PUBLIC_SUPABASE_URL);
const serviceRoleKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
const email = (process.argv[2] || "").trim().toLowerCase();
const confirmed = process.argv.includes("--confirm");

if (!supabaseUrl || !serviceRoleKey) {
  console.error("SUPABASE_URL (ou NEXT_PUBLIC_SUPABASE_URL) e SUPABASE_SERVICE_ROLE_KEY são obrigatórios.");
  process.exit(1);
}
if (!email || !email.includes("@")) {
  console.error("Informe o e-mail do administrador: node scripts/admin-reset-mfa.mjs email@exemplo.com --confirm");
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

let user = null;
for (let page = 1; !user; page += 1) {
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
  if (error) {
    console.error(`Falha ao listar usuários: ${error.message}`);
    process.exit(1);
  }
  user = data.users.find((candidate) => candidate.email?.toLowerCase() === email) || null;
  if (data.users.length < 1000) break;
}
if (!user) {
  console.error("Usuário não encontrado.");
  process.exit(1);
}

const { data: roleRow, error: roleError } = await supabase.from("user_roles").select("role").eq("user_id", user.id).maybeSingle();
if (roleError || roleRow?.role !== "ADMIN") {
  console.error("Este usuário não é ADMIN. Nada foi alterado.");
  process.exit(1);
}

const { data: factorData, error: factorError } = await supabase.auth.admin.mfa.listFactors({ userId: user.id });
if (factorError) {
  console.error(`Falha ao listar fatores MFA: ${factorError.message}`);
  process.exit(1);
}
const totpFactors = (factorData?.factors || []).filter((factor) => factor.factor_type === "totp");
console.log(`Administrador: ${email} — fatores TOTP encontrados: ${totpFactors.length}`);

if (!confirmed) {
  console.log("Simulação. Nada foi removido. Rode de novo com --confirm para redefinir o MFA.");
  process.exit(0);
}

for (const factor of totpFactors) {
  const { error } = await supabase.auth.admin.mfa.deleteFactor({ userId: user.id, id: factor.id });
  if (error) {
    console.error(`Falha ao remover fator: ${error.message}`);
    process.exit(1);
  }
}

await supabase.from("admin_logs").insert([{
  admin_id: null,
  action: "MFA_RESET_CLI",
  target_type: "user",
  target_id: user.id,
  metadata: { removedFactors: totpFactors.length, source: "scripts/admin-reset-mfa.mjs" },
}]).then(({ error }) => {
  if (error) console.warn(`Aviso: não foi possível registrar em admin_logs (${error.message}).`);
});

console.log(`MFA redefinido (${totpFactors.length} fator(es) removido(s)). No próximo login, configure um novo autenticador em /mfa/setup.`);
