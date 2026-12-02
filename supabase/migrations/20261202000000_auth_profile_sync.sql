-- Keep Supabase Auth users and CrewLink profiles in sync on signup.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_role public.user_role;
  requested_skills text[];
begin
  requested_role := case
    when new.raw_user_meta_data ->> 'role' = 'worker' then 'worker'::public.user_role
    else 'customer'::public.user_role
  end;

  requested_skills := case
    when jsonb_typeof(new.raw_user_meta_data -> 'skills') = 'array'
      then array(select jsonb_array_elements_text(new.raw_user_meta_data -> 'skills'))
    else array['General Labor']::text[]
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
      requested_skills,
      coalesce(new.raw_user_meta_data ->> 'is_crew_leader' = 'true', false),
      'pending',
      'offline'
    )
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Repair profiles for Auth accounts created before the profile trigger was installed.
insert into public.profiles (id, full_name, email, phone, role)
select
  users.id,
  coalesce(
    nullif(trim(users.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(users.raw_user_meta_data ->> 'name'), ''),
    split_part(users.email, '@', 1)
  ),
  users.email,
  nullif(users.raw_user_meta_data ->> 'phone', ''),
  case
    when users.raw_user_meta_data ->> 'role' = 'worker' then 'worker'::public.user_role
    else 'customer'::public.user_role
  end
from auth.users as users
where users.email is not null
on conflict (id) do nothing;

insert into public.worker_profiles (user_id, skills, is_crew_leader, verification_status, availability_status)
select
  users.id,
  case
    when jsonb_typeof(users.raw_user_meta_data -> 'skills') = 'array'
      then array(select jsonb_array_elements_text(users.raw_user_meta_data -> 'skills'))
    else array['General Labor']::text[]
  end,
  coalesce(users.raw_user_meta_data ->> 'is_crew_leader' = 'true', false),
  'pending',
  'offline'
from auth.users as users
where users.email is not null
  and users.raw_user_meta_data ->> 'role' = 'worker'
on conflict (user_id) do nothing;
