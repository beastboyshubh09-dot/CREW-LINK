-- Align signup roles with the existing CREWLINK schema and prevent self-promotion.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_role public.user_role;
begin
  requested_role := case
    when new.raw_user_meta_data ->> 'role' = 'worker' then 'worker'::public.user_role
    else 'customer'::public.user_role
  end;

  insert into public.profiles (id, full_name, email, phone, role)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
      split_part(new.email, '@', 1)
    ),
    new.email,
    nullif(new.raw_user_meta_data ->> 'phone', ''),
    requested_role
  )
  on conflict (id) do nothing;

  if requested_role = 'worker'::public.user_role then
    insert into public.worker_profiles (
      user_id,
      skills,
      is_crew_leader,
      verification_status,
      availability_status
    )
    values (
      new.id,
      case
        when jsonb_typeof(new.raw_user_meta_data -> 'skills') = 'array'
          then array(select jsonb_array_elements_text(new.raw_user_meta_data -> 'skills'))
        else array['General Labor']::text[]
      end,
      false,
      'pending',
      'offline'
    )
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$$;

drop policy if exists "Public profiles are readable by authenticated users" on public.profiles;
drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()) or public.is_admin());

create or replace function public.prevent_profile_role_escalation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Only an administrator can change profile roles'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_profile_role_escalation on public.profiles;
create trigger trg_prevent_profile_role_escalation
  before update on public.profiles
  for each row execute function public.prevent_profile_role_escalation();
