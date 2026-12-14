-- BandRoom · kho bài online dùng chung (chạy 1 lần trong Supabase → SQL Editor → Run)
-- Bảng bị khoá hoàn toàn (RLS, không có policy); app chỉ gọi được các hàm bên dưới, và mọi hàm đều kiểm tra mã.
--   mã mời : thành viên được tạo / sửa bài và hợp âm
--   mã admin: máy Admin đọc, đánh dấu đã nhập, xoá
create table if not exists public.br_config (
  id int primary key default 1 check (id = 1),
  invite_code text not null,
  admin_code text not null
);
create table if not exists public.br_songs (
  id text primary key,
  song jsonb not null,
  author text not null default '',
  updated_at timestamptz not null default now(),
  imported_at timestamptz
);
alter table public.br_config enable row level security;
alter table public.br_songs enable row level security;
revoke all on public.br_config, public.br_songs from public, anon, authenticated;

create or replace function public.br_role(code text) returns text
language sql stable security definer set search_path = public as $$
  select case when coalesce(code, '') = '' then null
              when code = c.admin_code then 'admin'
              when code = c.invite_code then 'editor' end
  from public.br_config c where c.id = 1
$$;

create or replace function public.br_list(code text) returns setof public.br_songs
language plpgsql stable security definer set search_path = public as $$
begin
  if public.br_role(code) is null then raise exception 'Sai mã' using errcode = '28000'; end if;
  return query select * from public.br_songs order by updated_at desc;
end $$;

create or replace function public.br_save(code text, sid text, song jsonb, author text) returns public.br_songs
language plpgsql security definer set search_path = public as $$
declare r public.br_songs;
begin
  if public.br_role(code) is null then raise exception 'Sai mã' using errcode = '28000'; end if;
  if sid !~ '^[a-z0-9][a-z0-9-]{0,59}$' then raise exception 'ID bài không hợp lệ'; end if;
  if length(song::text) > 200000 then raise exception 'Bài quá lớn'; end if;
  insert into public.br_songs (id, song, author, updated_at) values (sid, song, left(coalesce(author, ''), 60), now())
  on conflict (id) do update set song = excluded.song, author = excluded.author, updated_at = now()
  returning * into r;
  return r;
end $$;

create or replace function public.br_mark(code text, sid text, at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.br_role(code) is distinct from 'admin' then raise exception 'Chỉ Admin' using errcode = '28000'; end if;
  update public.br_songs set imported_at = at where id = sid;
end $$;

create or replace function public.br_remove(code text, sid text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.br_role(code) is distinct from 'admin' then raise exception 'Chỉ Admin' using errcode = '28000'; end if;
  delete from public.br_songs where id = sid;
end $$;

revoke all on function public.br_role(text), public.br_list(text), public.br_save(text, text, jsonb, text), public.br_mark(text, text, timestamptz), public.br_remove(text, text) from public, anon, authenticated;
grant execute on function public.br_list(text), public.br_save(text, text, jsonb, text), public.br_mark(text, text, timestamptz), public.br_remove(text, text) to anon, authenticated;

insert into public.br_config (id, invite_code, admin_code) values (1, '__INVITE__', '__ADMIN__')
on conflict (id) do update set invite_code = excluded.invite_code, admin_code = excluded.admin_code;
