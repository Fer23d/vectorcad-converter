-- VetorCAD: migrations pendentes (geradas em 2026-12-10). Cole no SQL Editor do Supabase e execute.
-- Tudo roda numa transacao: se algo falhar, nada e aplicado. Idempotente (pode rodar de novo).
begin;

-- [0] admin_logs (vem de enterprise.sql; a migration 20260930 depende dela)
create table if not exists public.admin_logs (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  target_type text not null,
  target_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_logs_created_at_idx
  on public.admin_logs (created_at desc);

create index if not exists admin_logs_target_idx
  on public.admin_logs (target_type, target_id);

alter table public.admin_logs enable row level security;

drop policy if exists "No client access to admin logs" on public.admin_logs;
create policy "No client access to admin logs"
  on public.admin_logs
  for all
  using (false)
  with check (false);

-- ===== 20260721120000_project_images_storage.sql =====
insert into storage.buckets (id, name, public)
values ('project-images', 'project-images', true)
on conflict (id) do update set public = excluded.public;

drop policy if exists "Project owners can upload project images" on storage.objects;
create policy "Project owners can upload project images"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

drop policy if exists "Project owners can update project images" on storage.objects;
create policy "Project owners can update project images"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
)
with check (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

drop policy if exists "Project owners can delete project images" on storage.objects;
create policy "Project owners can delete project images"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

-- ===== 20260729100000_security_hardening.sql =====
-- Security hardening: server-managed admin roles, private project images and webhook replay protection.
create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  role text not null default 'USER' check (role in ('USER', 'ADMIN')),
  created_at timestamptz not null default now()
);

create index if not exists user_roles_user_id_idx on public.user_roles (user_id);
alter table public.user_roles enable row level security;

drop policy if exists "Service role can manage user roles" on public.user_roles;
create policy "Service role can manage user roles"
  on public.user_roles for all to service_role
  using (true) with check (true);

-- No authenticated-user policy is intentional: role decisions are server-side only.

update storage.buckets
set public = false
where id = 'project-images';

drop policy if exists "Project owners can read project images" on storage.objects;
create policy "Project owners can read project images"
on storage.objects for select to authenticated
using (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

create table if not exists public.payment_webhook_events (
  event_id text primary key,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

alter table public.payment_webhook_events enable row level security;
drop policy if exists "No client access to payment webhook events" on public.payment_webhook_events;
create policy "No client access to payment webhook events"
  on public.payment_webhook_events for all
  using (false) with check (false);

-- ===== 20260729120000_storage_upload_hardening.sql =====
-- Enforce private project images and constrain client-managed object paths.
update storage.buckets
set public = false,
    file_size_limit = 31457280,
    allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp', 'image/tiff']::text[]
where id = 'project-images';

drop policy if exists "Project owners can upload project images" on storage.objects;
create policy "Project owners can upload project images"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'project-images'
  and array_length(storage.foldername(name), 1) = 1
  and storage.extension(name) in ('png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff')
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

drop policy if exists "Project owners can update project images" on storage.objects;
create policy "Project owners can update project images"
on storage.objects for update to authenticated
using (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
)
with check (
  bucket_id = 'project-images'
  and array_length(storage.foldername(name), 1) = 1
  and storage.extension(name) in ('png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff')
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

drop policy if exists "Project owners can read project images" on storage.objects;
create policy "Project owners can read project images"
on storage.objects for select to authenticated
using (
  bucket_id = 'project-images'
  and exists (
    select 1 from public.projects
    where projects.id::text = (storage.foldername(name))[1]
      and projects.user_id = auth.uid()
  )
);

-- ===== 20260729130000_atomic_usage_consumption.sql =====
-- Atomically claims a usage unit so concurrent requests cannot bypass daily limits.
create or replace function public.consume_usage(
  p_user_id uuid,
  p_action text,
  p_usage_limit integer,
  p_export3d_limit integer
)
returns table(allowed boolean, usage_count integer, export3d_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_usage integer;
  current_export3d integer;
  last_reset timestamptz;
begin
  select usage_count_today, export3d_count_today, last_usage_reset
    into current_usage, current_export3d, last_reset
    from public.profiles
   where user_id = p_user_id
   for update;

  if not found then
    insert into public.profiles (user_id, usage_count_today, export3d_count_today, last_usage_reset)
    values (p_user_id, 0, 0, now())
    on conflict (user_id) do nothing;
    current_usage := 0;
    current_export3d := 0;
    last_reset := now();
  end if;

  if last_reset is null or last_reset::date <> now()::date then
    current_usage := 0;
    current_export3d := 0;
  end if;

  if p_action in ('vectorize', 'export_svg', 'export_png')
     and p_usage_limit is not null and current_usage >= p_usage_limit then
    return query select false, current_usage, current_export3d;
    return;
  end if;

  if p_action = 'export3d'
     and p_export3d_limit is not null and current_export3d >= p_export3d_limit then
    return query select false, current_usage, current_export3d;
    return;
  end if;

  if p_action in ('vectorize', 'export_svg', 'export_png') then current_usage := current_usage + 1; end if;
  if p_action = 'export3d' then current_export3d := current_export3d + 1; end if;

  update public.profiles
     set usage_count_today = current_usage,
         export3d_count_today = current_export3d,
         last_usage_reset = now(),
         updated_at = now()
   where user_id = p_user_id;

  return query select true, current_usage, current_export3d;
end;
$$;

revoke all on function public.consume_usage(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_usage(uuid, text, integer, integer) to service_role;

-- ===== 20260810120000_admin_realtime.sql =====
-- Publish public tables used as invalidation signals by the admin dashboard.
-- Admin data is still fetched through APIs protected by requireAdmin().
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['profiles', 'users', 'subscriptions', 'projects', 'companies', 'companies_users'] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = table_name
       ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', table_name);
    END IF;
  END LOOP;
END $$;

-- ===== 20260820120000_auth_security_events.sql =====
-- Server-side authentication and security audit events.
create table if not exists public.auth_security_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  success boolean not null,
  ip text,
  user_agent text,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists auth_security_events_user_id_idx
  on public.auth_security_events (user_id, created_at desc);

create index if not exists auth_security_events_type_idx
  on public.auth_security_events (event_type, created_at desc);

alter table public.auth_security_events enable row level security;

drop policy if exists "Service role can insert auth security events" on public.auth_security_events;
create policy "Service role can insert auth security events"
  on public.auth_security_events for insert to service_role
  with check (true);

drop policy if exists "Service role can read auth security events" on public.auth_security_events;
create policy "Service role can read auth security events"
  on public.auth_security_events for select to service_role
  using (true);

-- ===== 20260823130000_auth_security_events_schema_cache.sql =====
-- Idempotent repair for authentication security event storage and PostgREST schema cache.
create table if not exists public.auth_security_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  success boolean not null,
  ip text,
  user_agent text,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create index if not exists auth_security_events_user_id_idx
  on public.auth_security_events (user_id, created_at desc);

create index if not exists auth_security_events_type_idx
  on public.auth_security_events (event_type, created_at desc);

alter table public.auth_security_events enable row level security;

grant insert, select on public.auth_security_events to service_role;

drop policy if exists "Service role can insert auth security events" on public.auth_security_events;
create policy "Service role can insert auth security events"
  on public.auth_security_events for insert to service_role
  with check (true);

drop policy if exists "Service role can read auth security events" on public.auth_security_events;
create policy "Service role can read auth security events"
  on public.auth_security_events for select to service_role
  using (true);

notify pgrst, 'reload schema';

-- ===== 20260913180000_vetorcad_academy.sql =====
create table if not exists public.academy_modules (
  id text primary key,
  sequence integer not null unique,
  code text not null,
  title text not null,
  summary text not null,
  is_active boolean not null default true,
  required_plan text not null default 'free',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.academy_steps (
  id text primary key,
  module_id text not null references public.academy_modules(id) on delete cascade,
  sequence integer not null,
  title text not null,
  objective text not null,
  description text not null,
  media_type text not null default 'video',
  media_url text,
  article_url text,
  checklist jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (module_id, sequence)
);

create table if not exists public.user_academy_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  completed_steps text[] not null default '{}',
  current_step_id text references public.academy_steps(id) on delete set null,
  certificate_issued_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists academy_steps_module_idx
  on public.academy_steps (module_id, sequence);

create index if not exists user_academy_progress_user_id_idx
  on public.user_academy_progress (user_id);

alter table public.academy_modules enable row level security;
alter table public.academy_steps enable row level security;
alter table public.user_academy_progress enable row level security;

drop policy if exists "Authenticated users can read active academy modules" on public.academy_modules;
create policy "Authenticated users can read active academy modules"
  on public.academy_modules
  for select
  to authenticated
  using (is_active = true);

drop policy if exists "Authenticated users can read active academy steps" on public.academy_steps;
create policy "Authenticated users can read active academy steps"
  on public.academy_steps
  for select
  to authenticated
  using (is_active = true);

drop policy if exists "Users can read their own academy progress" on public.user_academy_progress;
create policy "Users can read their own academy progress"
  on public.user_academy_progress
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own academy progress" on public.user_academy_progress;
create policy "Users can create their own academy progress"
  on public.user_academy_progress
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own academy progress" on public.user_academy_progress;
create policy "Users can update their own academy progress"
  on public.user_academy_progress
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

insert into public.academy_modules (id, sequence, code, title, summary)
values
  ('fundamentos-vetorcad', 1, '01', 'Fundamentos do VetorCAD', 'Entenda a lógica do workspace, projetos e fluxo técnico da plataforma.'),
  ('importacao-arquivos', 2, '02', 'Importação de arquivos', 'Prepare imagens e PDFs técnicos para processamento CAD.'),
  ('vetorizacao', 3, '03', 'Vetorização', 'Transforme imagens técnicas em elementos vetoriais editáveis.'),
  ('ajustes-edicao', 4, '04', 'Ajustes e edição', 'Revise o resultado e prepare o documento para uso profissional.'),
  ('exportacao-dxf-svg', 5, '05', 'Exportação DXF/SVG', 'Gere arquivos compatíveis com CAD, CNC e fluxos técnicos.'),
  ('fluxo-profissional', 6, '06', 'Fluxo profissional', 'Combine importação, vetorização, revisão e exportação em uma rotina confiável.')
on conflict (id) do update
set sequence = excluded.sequence,
    code = excluded.code,
    title = excluded.title,
    summary = excluded.summary,
    updated_at = now();

insert into public.academy_steps (id, module_id, sequence, title, objective, description, media_type, checklist)
values
  ('fundamentos-interface', 'fundamentos-vetorcad', 1, 'Interface profissional do VetorCAD', 'Reconhecer as áreas principais do editor e do painel SaaS.', 'Conheça a separação entre projetos, editor CAD, perfil, processamento e exportação para trabalhar com menos tentativa e erro.', 'video', '["Identificar painel esquerdo","Localizar área central de preview","Localizar exportações e perfil"]'::jsonb),
  ('fundamentos-projeto', 'fundamentos-vetorcad', 2, 'Projetos e persistência', 'Entender quando um documento está salvo e pronto para continuar depois.', 'Veja como criar projetos, salvar alterações e evitar abrir fluxos avançados antes da persistência ser concluída.', 'image', '["Criar um projeto","Verificar status salvo","Abrir projeto existente"]'::jsonb),
  ('importacao-formatos', 'importacao-arquivos', 1, 'Formatos aceitos', 'Escolher o arquivo correto para obter melhor qualidade de vetorização.', 'Entenda quando usar PNG, JPG, WEBP, TIFF ou PDF e como a primeira página do PDF entra no pipeline de imagem.', 'video', '["Identificar formato do arquivo","Enviar PDF técnico","Confirmar preview processado"]'::jsonb),
  ('importacao-qualidade', 'importacao-arquivos', 2, 'Qualidade de entrada', 'Avaliar nitidez, contraste e resolução antes da conversão.', 'Aprenda a reconhecer arquivos adequados para CAD e quando usar melhoria de imagem antes da vetorização.', 'image', '["Conferir linhas finas","Avaliar contraste","Usar melhoria quando necessário"]'::jsonb),
  ('vetorizacao-contornos', 'vetorizacao', 1, 'Contornos e precisão', 'Converter linhas e formas em caminhos vetoriais com controle técnico.', 'Veja como os contornos são extraídos e como ajustes de precisão impactam o resultado final.', 'video', '["Gerar contornos","Comparar preview vetorial","Ajustar precisão"]'::jsonb),
  ('vetorizacao-limpeza', 'vetorizacao', 2, 'Limpeza de ruído', 'Reduzir interferências sem perder informação técnica importante.', 'Aprenda a interpretar ruído, linhas quebradas e excesso de pontos durante a conversão.', 'image', '["Identificar ruídos","Reprocessar com ajustes","Validar caminhos gerados"]'::jsonb),
  ('ajustes-camadas', 'ajustes-edicao', 1, 'Camadas e leitura técnica', 'Organizar o resultado por camadas e reconhecer informações úteis.', 'Entenda como os dados do documento ajudam a validar o resultado antes da exportação.', 'video', '["Abrir layers","Revisar resumo do vetor","Checar pontos editáveis"]'::jsonb),
  ('exportacao-formatos', 'exportacao-dxf-svg', 1, 'Escolhendo DXF ou SVG', 'Exportar o formato adequado ao seu fluxo profissional.', 'Compare DXF, SVG e PDF visual para escolher a saída correta sem misturar raster e vetor.', 'video', '["Exportar SVG","Exportar DXF","Validar arquivo gerado"]'::jsonb),
  ('fluxo-operacional', 'fluxo-profissional', 1, 'Rotina completa de conversão', 'Executar um fluxo profissional de ponta a ponta.', 'Consolide os passos anteriores em um processo repetível para plantas, desenhos mecânicos e arquivos de fabricação.', 'video', '["Importar arquivo","Processar imagem","Vetorizar","Exportar resultado"]'::jsonb)
on conflict (id) do update
set module_id = excluded.module_id,
    sequence = excluded.sequence,
    title = excluded.title,
    objective = excluded.objective,
    description = excluded.description,
    media_type = excluded.media_type,
    checklist = excluded.checklist,
    updated_at = now();

-- ===== 20260921100000_user_locations.sql =====
create table if not exists public.user_locations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  ip_address text,
  city text,
  region text,
  country text,
  created_at timestamptz not null default now()
);

create index if not exists user_locations_user_id_idx
  on public.user_locations (user_id);

create index if not exists user_locations_created_at_idx
  on public.user_locations (created_at desc);

create unique index if not exists user_locations_user_daily_idx
  on public.user_locations (user_id, ((created_at at time zone 'utc')::date))
  where user_id is not null;

create unique index if not exists user_locations_ip_daily_idx
  on public.user_locations (ip_address, ((created_at at time zone 'utc')::date))
  where user_id is null and ip_address is not null;

alter table public.user_locations enable row level security;

drop policy if exists "Users can read their own location rows" on public.user_locations;
create policy "Users can read their own location rows"
  on public.user_locations
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own location rows" on public.user_locations;
create policy "Users can create their own location rows"
  on public.user_locations
  for insert
  to authenticated
  with check (auth.uid() = user_id);

-- ===== 20260921110000_user_locations_coordinates.sql =====
alter table public.user_locations
  add column if not exists latitude numeric,
  add column if not exists longitude numeric;

create index if not exists user_locations_coordinates_idx
  on public.user_locations (latitude, longitude)
  where latitude is not null and longitude is not null;

-- ===== 20260930120000_admin_user_access_management.sql =====
-- Admin user access management.
-- Blocked users keep their account/data, but server-side checks deny access.
alter table public.profiles
  add column if not exists status text not null default 'active';

alter table public.profiles
  drop constraint if exists profiles_status_check;

alter table public.profiles
  add constraint profiles_status_check check (status in ('active', 'blocked'));

create index if not exists profiles_status_idx
  on public.profiles (status);

alter table public.users
  add column if not exists status text not null default 'active';

alter table public.users
  drop constraint if exists users_status_check;

alter table public.users
  add constraint users_status_check check (status in ('active', 'blocked'));

create index if not exists users_status_idx
  on public.users (status);

-- Preserve administrative audit history even if an administrator account is
-- permanently deleted later. Operation target ids are already stored as text.
alter table public.admin_logs
  alter column admin_id drop not null;

alter table public.admin_logs
  drop constraint if exists admin_logs_admin_id_fkey;

alter table public.admin_logs
  add constraint admin_logs_admin_id_fkey
  foreign key (admin_id) references auth.users(id) on delete set null;

-- Registro no historico de migrations
insert into supabase_migrations.schema_migrations (version, name) values
('20260721120000','project_images_storage'),
('20260729100000','security_hardening'),
('20260729120000','storage_upload_hardening'),
('20260729130000','atomic_usage_consumption'),
('20260810120000','admin_realtime'),
('20260820120000','auth_security_events'),
('20260823130000','auth_security_events_schema_cache'),
('20260913180000','vetorcad_academy'),
('20260921100000','user_locations'),
('20260921110000','user_locations_coordinates'),
('20260930120000','admin_user_access_management')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
