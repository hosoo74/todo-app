-- Todo app schema for Supabase (Postgres).
-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to run again (idempotent).
--
-- Security model
--   * Row Level Security (RLS) is ON for every table. Rows are visible/changeable only to their owner
--     (user_id = auth.uid()), and only for the `authenticated` role. `anon` has no access at all.
--   * The backend calls these tables/functions with the logged-in user's own JWT, so RLS is really applied.
--     The RLS-bypassing service_role / secret key is never used by the app.
--   * All dates are timestamptz (stored as UTC); the screen converts to KST.

-- ---------------------------------------------------------------- tables
create table if not exists public.todos (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title      text not null check (length(btrim(title)) > 0),
  is_done    boolean not null default false,
  due_at     timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tags (
  id      bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name    varchar(255) not null check (length(btrim(name)) > 0)
);

-- Relation by plain indexes only (no PK / no FK between todos and tags), as agreed for this project.
create table if not exists public.todo_tags (
  todo_id bigint not null,
  tag_id  bigint not null,
  user_id uuid   not null default auth.uid() references auth.users (id) on delete cascade
);

create index if not exists idx_todos_user_id      on public.todos (user_id);
create index if not exists idx_todos_due_at       on public.todos (due_at);
create index if not exists idx_tags_user_id       on public.tags (user_id);
create index if not exists idx_tags_name          on public.tags (name);
create index if not exists idx_todo_tags_tag_id   on public.todo_tags (tag_id);
create index if not exists idx_todo_tags_user_id  on public.todo_tags (user_id);
create unique index if not exists ux_todo_tags_todo_id_tag_id on public.todo_tags (todo_id, tag_id);

-- ---------------------------------------------------------------- privileges
revoke all on public.todos, public.tags, public.todo_tags from anon;
revoke all on public.todos, public.tags, public.todo_tags from authenticated;
grant select, insert, update, delete on public.todos, public.tags, public.todo_tags to authenticated;

-- ---------------------------------------------------------------- row level security
alter table public.todos     enable row level security;
alter table public.tags      enable row level security;
alter table public.todo_tags enable row level security;
alter table public.todos     force row level security;
alter table public.tags      force row level security;
alter table public.todo_tags force row level security;

-- todos
drop policy if exists todos_select_own on public.todos;
drop policy if exists todos_insert_own on public.todos;
drop policy if exists todos_update_own on public.todos;
drop policy if exists todos_delete_own on public.todos;
create policy todos_select_own on public.todos for select to authenticated
  using (user_id = (select auth.uid()));
create policy todos_insert_own on public.todos for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy todos_update_own on public.todos for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy todos_delete_own on public.todos for delete to authenticated
  using (user_id = (select auth.uid()));

-- tags
drop policy if exists tags_select_own on public.tags;
drop policy if exists tags_insert_own on public.tags;
drop policy if exists tags_update_own on public.tags;
drop policy if exists tags_delete_own on public.tags;
create policy tags_select_own on public.tags for select to authenticated
  using (user_id = (select auth.uid()));
create policy tags_insert_own on public.tags for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy tags_update_own on public.tags for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy tags_delete_own on public.tags for delete to authenticated
  using (user_id = (select auth.uid()));

-- todo_tags: a link may only join the caller's own todo with the caller's own tag
drop policy if exists todo_tags_select_own on public.todo_tags;
drop policy if exists todo_tags_insert_own on public.todo_tags;
drop policy if exists todo_tags_delete_own on public.todo_tags;
create policy todo_tags_select_own on public.todo_tags for select to authenticated
  using (user_id = (select auth.uid()));
create policy todo_tags_insert_own on public.todo_tags for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.todos t where t.id = todo_id and t.user_id = (select auth.uid()))
    and exists (select 1 from public.tags  g where g.id = tag_id  and g.user_id = (select auth.uid()))
  );
create policy todo_tags_delete_own on public.todo_tags for delete to authenticated
  using (user_id = (select auth.uid()));
-- (no UPDATE policy on todo_tags: links are only added or removed)

-- ---------------------------------------------------------------- functions
-- All of these run as SECURITY INVOKER (the default): they execute with the caller's rights,
-- so the RLS policies above apply inside them. The backend calls them through supabase.rpc().

create or replace function public.todo_to_json(t public.todos)
returns jsonb
language sql stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', t.id,
    'title', t.title,
    'isDone', t.is_done,
    'dueAt', case when t.due_at is null then null
                  else to_char(t.due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'createdAt', to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(t.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'tags', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) order by g.name)
      from public.todo_tags tt
      join public.tags g on g.id = tt.tag_id
      where tt.todo_id = t.id and g.user_id = (select auth.uid())
    ), '[]'::jsonb)
  )
$$;

create or replace function public.get_todo(p_id bigint)
returns jsonb
language sql stable
set search_path = public
as $$
  select public.todo_to_json(t)
  from public.todos t
  where t.id = p_id and t.user_id = (select auth.uid())
$$;

-- unfinished first, nearest due date first, no due date last
create or replace function public.list_todos(
  p_q text default null,
  p_tag text default null,
  p_untagged boolean default false,
  p_done boolean default null
)
returns jsonb
language sql stable
set search_path = public
as $$
  select coalesce(
    jsonb_agg(public.todo_to_json(t) order by t.is_done, t.due_at nulls last, t.id),
    '[]'::jsonb)
  from public.todos t
  where t.user_id = (select auth.uid())
    and (p_q is null or p_q = ''
         or t.title ilike '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\')
    and (p_done is null or t.is_done = p_done)
    and (case
           when coalesce(p_untagged, false) then
             not exists (select 1 from public.todo_tags tt where tt.todo_id = t.id)
           when p_tag is not null and p_tag <> '' then
             exists (select 1 from public.todo_tags tt join public.tags g on g.id = tt.tag_id
                     where tt.todo_id = t.id and g.user_id = (select auth.uid()) and g.name = p_tag)
           else true
         end)
$$;

-- replace the tag set of one of the caller's todos (find-or-create tags by name, per user)
create or replace function public.set_todo_tags(p_todo_id bigint, p_names text[])
returns void
language plpgsql
set search_path = public
as $$
declare
  n text;
  v_tag bigint;
begin
  delete from public.todo_tags where todo_id = p_todo_id;
  foreach n in array coalesce(p_names, '{}') loop
    select g.id into v_tag
    from public.tags g
    where g.user_id = (select auth.uid()) and g.name = n
    order by g.id limit 1;
    if v_tag is null then
      insert into public.tags (name) values (n) returning id into v_tag;
    end if;
    insert into public.todo_tags (todo_id, tag_id) values (p_todo_id, v_tag) on conflict do nothing;
  end loop;
end;
$$;

create or replace function public.create_todo(p_title text, p_due_at timestamptz, p_tags text[])
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_id bigint;
begin
  insert into public.todos (title, due_at) values (p_title, p_due_at) returning id into v_id;
  perform public.set_todo_tags(v_id, p_tags);
  return public.get_todo(v_id);
end;
$$;

-- p_patch holds only the fields to change: title, isDone, dueAt (null clears it), tags
-- returns null when the todo does not exist or is not the caller's
create or replace function public.update_todo(p_id bigint, p_patch jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.todos where id = p_id and user_id = (select auth.uid())) then
    return null;
  end if;
  update public.todos set
    title      = case when p_patch ? 'title'  then p_patch->>'title' else title end,
    is_done    = case when p_patch ? 'isDone' then (p_patch->>'isDone')::boolean else is_done end,
    due_at     = case when p_patch ? 'dueAt'  then (p_patch->>'dueAt')::timestamptz else due_at end,
    updated_at = now()
  where id = p_id and user_id = (select auth.uid());
  if p_patch ? 'tags' then
    perform public.set_todo_tags(p_id, array(select jsonb_array_elements_text(p_patch->'tags')));
  end if;
  return public.get_todo(p_id);
end;
$$;

create or replace function public.delete_todo(p_id bigint)
returns boolean
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.todos where id = p_id and user_id = (select auth.uid())) then
    return false;
  end if;
  delete from public.todo_tags where todo_id = p_id;
  delete from public.todos where id = p_id and user_id = (select auth.uid());
  return true;
end;
$$;

create or replace function public.list_tags()
returns jsonb
language sql stable
set search_path = public
as $$
  select jsonb_build_object(
    'tags', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'todoCount', x.cnt) order by x.name)
      from (
        select g.id, g.name, count(td.id) as cnt
        from public.tags g
        left join public.todo_tags tt on tt.tag_id = g.id
        left join public.todos td on td.id = tt.todo_id and td.user_id = (select auth.uid())
        where g.user_id = (select auth.uid())
        group by g.id, g.name
      ) x
    ), '[]'::jsonb),
    'untaggedCount', (
      select count(*) from public.todos t
      where t.user_id = (select auth.uid())
        and not exists (select 1 from public.todo_tags tt where tt.todo_id = t.id)
    )
  )
$$;

-- Used only to tell "unknown email" from "wrong password" on the login screen (a product decision:
-- it lets the screen offer sign-up). It exposes whether an email is registered, and nothing else.
-- SECURITY DEFINER because auth.users is not readable by anon; search_path is pinned.
create or replace function public.email_exists(p_email text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from auth.users u where lower(u.email) = lower(p_email))
$$;

-- ---------------------------------------------------------------- function privileges
revoke all on function public.todo_to_json(public.todos)                     from public, anon;
revoke all on function public.get_todo(bigint)                               from public, anon;
revoke all on function public.list_todos(text, text, boolean, boolean)       from public, anon;
revoke all on function public.set_todo_tags(bigint, text[])                  from public, anon;
revoke all on function public.create_todo(text, timestamptz, text[])         from public, anon;
revoke all on function public.update_todo(bigint, jsonb)                     from public, anon;
revoke all on function public.delete_todo(bigint)                            from public, anon;
revoke all on function public.list_tags()                                    from public, anon;
revoke all on function public.email_exists(text)                             from public;

grant execute on function public.todo_to_json(public.todos)                  to authenticated;
grant execute on function public.get_todo(bigint)                            to authenticated;
grant execute on function public.list_todos(text, text, boolean, boolean)    to authenticated;
grant execute on function public.set_todo_tags(bigint, text[])               to authenticated;
grant execute on function public.create_todo(text, timestamptz, text[])      to authenticated;
grant execute on function public.update_todo(bigint, jsonb)                  to authenticated;
grant execute on function public.delete_todo(bigint)                         to authenticated;
grant execute on function public.list_tags()                                 to authenticated;
grant execute on function public.email_exists(text)                          to anon, authenticated;
