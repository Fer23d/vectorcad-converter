import { NextResponse } from "next/server";
import { normalizeCompany, normalizeCompanyPlan, planHasPremiumAccess } from "@/lib/access-control";
import { normalizeAdminRole } from "@/lib/admin";
import { requireAdminWithMFA } from "@/lib/admin-auth";
import { buildAdminPlanIndex, listAllAuthUsers, type AdminBillingUserRow, type AdminCompanyRow, type AdminMembershipRow, type AdminProfileRow, type AdminSubscriptionRow } from "@/lib/admin-plan-resolution";

function isMissingRelation(error: { code?: string; message?: string }) {
  const message = error.message?.toLowerCase() || "";
  return error.code === "42P01" || error.code === "42703" || error.code === "PGRST205" || message.includes("schema cache");
}

function isMissingAccessStatus(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  const message = error?.message?.toLowerCase() || "";
  return isMissingRelation(error) || message.includes("users.status") || message.includes("profiles.status") || message.includes("status");
}

export async function GET(request: Request) {
  const adminAuth = await requireAdminWithMFA(request);
  if ("response" in adminAuth) return adminAuth.response;

  const requestedCompany = normalizeCompany(new URL(request.url).searchParams.get("company"));
  const { adminClient, role, user: adminUser } = adminAuth;
  const adminFirstName = String(adminUser.user_metadata?.first_name || "").trim();
  const adminLastName = String(adminUser.user_metadata?.last_name || "").trim();
  const adminName = [adminFirstName, adminLastName].filter(Boolean).join(" ") || "Administrador vetorcad";
  const [
    { data: projectsData, error: projectsError },
    { data: companiesData, error: companiesError },
    { data: logsData, error: logsError },
    { data: rolesData, error: rolesError },
  ] = await Promise.all([
    adminClient.from("projects").select("id,name,user_id,type,created_at,updated_at").order("created_at", { ascending: false }),
    adminClient.from("companies").select("id,name,plan,created_at,updated_at").order("name", { ascending: true }),
    adminClient.from("admin_logs").select("id,admin_id,action,target_type,target_id,metadata,created_at").order("created_at", { ascending: false }).limit(40),
    adminClient.from("user_roles").select("user_id,role"),
  ]);

  const appUsersResult = await adminClient
    .from("users")
    .select("id,email,company,company_id,plan,is_premium,status");
  let appUsersData = appUsersResult.data as AdminBillingUserRow[] | null;
  let appUsersError = appUsersResult.error;
  if (appUsersError && isMissingAccessStatus(appUsersError)) {
    const fallback = await adminClient
      .from("users")
      .select("id,email,company,company_id,plan,is_premium");
    appUsersData = fallback.data as AdminBillingUserRow[] | null;
    appUsersError = fallback.error;
  }

  if (projectsError) return NextResponse.json({ error: projectsError.message }, { status: 500 });
  if (appUsersError) return NextResponse.json({ error: appUsersError.message }, { status: 500 });
  if (companiesError && !isMissingRelation(companiesError)) {
    return NextResponse.json({ error: companiesError.message }, { status: 500 });
  }

  const profilesResult = await adminClient
    .from("profiles")
    .select("user_id,plan,is_premium,company,company_id,status");
  let profilesData = profilesResult.data as AdminProfileRow[] | null;
  let profilesError = profilesResult.error;
  if (profilesError && isMissingAccessStatus(profilesError)) {
    const fallback = await adminClient
      .from("profiles")
      .select("user_id,plan,is_premium,company,company_id");
    profilesData = fallback.data as AdminProfileRow[] | null;
    profilesError = fallback.error;
  }

  const [authUsers, { data: membershipsData, error: membershipsError }, { data: subscriptionsData, error: subscriptionsError }] = await Promise.all([
    listAllAuthUsers(adminClient),
    adminClient.from("companies_users").select("user_id,company_id,company_name,plan_grant"),
    adminClient.from("subscriptions").select("user_id,plan,status,amount,created_at,updated_at"),
  ]);
  if (profilesError) return NextResponse.json({ error: profilesError.message }, { status: 500 });
  if (membershipsError) return NextResponse.json({ error: membershipsError.message }, { status: 500 });
  if (subscriptionsError) return NextResponse.json({ error: subscriptionsError.message }, { status: 500 });

  const appUsersById = new Map((appUsersData || []).map((appUser) => [appUser.id, appUser]));
  const profilesById = new Map(((profilesData || []) as AdminProfileRow[]).map((profile) => [profile.user_id, profile]));
  if (rolesError) return NextResponse.json({ error: rolesError.message }, { status: 500 });
  const rolesByUserId = new Map((rolesData || []).map((row) => [row.user_id, normalizeAdminRole(row.role)]));
  const companyRecords = companiesError ? [] : companiesData || [];
  const companyById = new Map(companyRecords.map((company) => [company.id, company]));
  const companyByName = new Map(companyRecords.map((company) => [company.name, company]));

  const { resolutions, integrity } = buildAdminPlanIndex({
    authUsers,
    profiles: (profilesData || []) as AdminProfileRow[],
    billingUsers: (appUsersData || []) as AdminBillingUserRow[],
    memberships: (membershipsData || []) as AdminMembershipRow[],
    companies: companyRecords as AdminCompanyRow[],
    subscriptions: (subscriptionsData || []) as AdminSubscriptionRow[],
  });

  const users = authUsers.map((user) => {
    const appUser = appUsersById.get(user.id);
    const profile = profilesById.get(user.id);
    const effective = resolutions.get(user.id)!;

    const companyRecord = effective.companyId ? companyById.get(effective.companyId) : effective.company ? companyByName.get(effective.company) : null;
    const companyPlan = normalizeCompanyPlan(companyRecord?.plan || effective.companyPlan || null);
    const premium = planHasPremiumAccess(effective.plan);

    return {
      id: user.id,
      email: user.email || appUser?.email || "sem e-mail",
      company: effective.company || appUser?.company || null,
      company_id: effective.companyId,
      companyPlan,
      userPlan: effective.individualPlan,
      plan: effective.plan,
      planSource: effective.source,
      role: rolesByUserId.get(user.id) || "USER",
      status: profile?.status || appUser?.status || user.user_metadata?.access_status || "active",
      is_premium: premium,
      premium,
      created_at: user.created_at,
      last_sign_in_at: user.last_sign_in_at || null,
    };
  });

  const userCompanyById = new Map(users.map((user) => [user.id, user.company]));
  const projects = (projectsData || []).map((project) => ({
    ...project,
    company: userCompanyById.get(project.user_id) || null,
  }));
  const usersWithLogin = users.filter((user) => Boolean(user.last_sign_in_at));
  const companyCounts = users.reduce<Record<string, { total: number; premium: number; enterprise: number; pro: number; plus: number; free: number }>>((totals, user) => {
    const company = user.company || "Sem empresa";
    totals[company] ||= { total: 0, premium: 0, enterprise: 0, pro: 0, plus: 0, free: 0 };
    totals[company].total += 1;
    if (user.premium) totals[company].premium += 1;
    if (user.plan === "empresarial") totals[company].enterprise += 1;
    else if (user.plan === "pro") totals[company].pro += 1;
    else if (user.plan === "plus") totals[company].plus += 1;
    else totals[company].free += 1;
    return totals;
  }, {});

  const companies = companyRecords.map((company) => {
    const counts = companyCounts[company.name] || { total: 0, premium: 0, enterprise: 0, pro: 0, plus: 0, free: 0 };
    return {
      id: company.id,
      name: company.name,
      plan: normalizeCompanyPlan(company.plan),
      user_count: counts.total,
      premium_users: counts.premium,
      enterprise_users: counts.enterprise,
      pro_users: counts.pro,
      plus_users: counts.plus,
      free_users: counts.free,
      created_at: company.created_at || null,
      updated_at: company.updated_at || null,
    };
  });

  if (!companies.some((company) => company.name === "SM&A")) {
    const counts = companyCounts["SM&A"] || { total: 0, premium: 0, enterprise: 0, pro: 0, plus: 0, free: 0 };
    companies.unshift({
      id: "SM&A",
      name: "SM&A",
      plan: normalizeCompanyPlan("empresarial"),
      user_count: counts.total,
      premium_users: counts.premium,
      enterprise_users: counts.enterprise,
      pro_users: counts.pro,
      plus_users: counts.plus,
      free_users: counts.free,
      created_at: null,
      updated_at: null,
    });
  }

  const smAUsers = users.filter((user) => user.company === "SM&A");
  const usersWithoutCompany = users.filter((user) => !user.company);
  const latestLogins = [...usersWithLogin]
    .sort((a, b) => new Date(b.last_sign_in_at || 0).getTime() - new Date(a.last_sign_in_at || 0).getTime())
    .slice(0, 5);
  const matchesSelectedCompany = (company?: string | null) => {
    if (!requestedCompany || requestedCompany === "all") return true;
    if (requestedCompany === "Sem empresa") return !company;
    return company === requestedCompany;
  };
  const filteredUsers = users.filter((user) => matchesSelectedCompany(user.company));
  const filteredProjects = projects.filter((project) => matchesSelectedCompany(project.company));

  return NextResponse.json({
    role,
    adminUser: {
      id: adminUser.id,
      email: adminUser.email,
      name: adminName,
      role,
    },
    stats: {
      totalUsers: users.length,
      totalProjects: projects.length,
      activeUsers: usersWithLogin.length,
      smaUsers: smAUsers.length,
    },
    companyCounts,
    companies,
    adminLogs: logsError ? [] : logsData || [],
    smAUsers,
    usersWithoutCompany,
    latestLogins,
    users,
    projects,
    filteredUsers,
    filteredProjects,
    integrity,
    activeCompanyFilter: requestedCompany || "all",
  });
}
