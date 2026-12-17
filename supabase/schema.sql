-- =====================================================================
-- 대시보드 공유 서버 (Supabase) 구조
--  · 표에는 직접 접근할 수 없고, 아래 함수로만 읽고 씁니다.
--  · 쓰기는 이름 + 비밀번호 4자리(bcrypt)로 확인, 5번 틀리면 10분 잠금
--  · 실시간 반영은 브라우저끼리 "changed" 신호(Realtime Broadcast, 채널 dash-<공유코드>)로 합니다.
-- 새 Supabase 프로젝트의 SQL Editor에서 이 파일 전체를 한 번 실행하면 됩니다.
-- =====================================================================
create extension if not exists pgcrypto with schema extensions;

create table public.members (
  room text not null, name text not null, pin_hash text not null,
  fail_count int not null default 0, locked_until timestamptz,
  created_at timestamptz not null default now(),
  primary key (room, name)
);
create table public.rooms (
  room text primary key,
  admin_name text,
  settings jsonb not null default '{}'::jsonb,   -- {schoolName, schoolCode, officeCode, periods, lunch}
  updated_at timestamptz not null default now()
);
create table public.shared_events (
  id uuid primary key default gen_random_uuid(),
  room text not null, date date not null, end_date date,
  skip_weekend boolean not null default false,
  title text not null check (char_length(title) between 1 and 60),
  author text not null,
  created_at timestamptz not null default now(),
  check (end_date is null or (end_date >= date and end_date - date <= 90))
);
create index shared_events_room_date on public.shared_events (room, date);
create table public.school_events (
  id uuid primary key default gen_random_uuid(),
  room text not null, date date not null, end_date date,
  skip_weekend boolean not null default false,
  title text not null check (char_length(title) between 1 and 80),
  holiday boolean not null default false,
  minor boolean not null default false,
  created_at timestamptz not null default now()
);
create index school_events_room_date on public.school_events (room, date);
create table public.timetables (
  room text not null, teacher text not null,
  data jsonb not null,           -- {"월":[7칸], ... "금":[7칸]}
  primary key (room, teacher)
);
create table public.meals (
  room text not null, date date not null,
  meals jsonb not null,          -- [{kind, dishes:[{name,allergy}], cal}]
  updated_at timestamptz not null default now(),
  primary key (room, date)
);

alter table public.members enable row level security;
alter table public.rooms enable row level security;
alter table public.shared_events enable row level security;
alter table public.school_events enable row level security;
alter table public.timetables enable row level security;
alter table public.meals enable row level security;
revoke all on public.members, public.rooms, public.shared_events, public.school_events, public.timetables, public.meals
  from anon, authenticated;

-- 이름 + 비밀번호 확인 (처음이면 등록). 결과: null = 통과, 그 밖에는 안내 문구 / 'PIN_WRONG'
-- (예외를 던지면 실패 횟수 기록까지 되돌려지므로 값으로 돌려줌)
create function public._check_member(p_room text, p_name text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare m public.members;
begin
  if char_length(coalesce(p_room,'')) < 8 then return '공유코드가 너무 짧습니다'; end if;
  if char_length(coalesce(trim(p_name),'')) not between 1 and 20 then return '이름을 확인해 주세요'; end if;
  if coalesce(p_pin,'') !~ '^[0-9]{4}$' then return '비밀번호는 숫자 4자리입니다'; end if;
  select * into m from public.members where room = p_room and name = trim(p_name) for update;
  if not found then
    insert into public.members(room, name, pin_hash) values (p_room, trim(p_name), crypt(p_pin, gen_salt('bf')));
    return null;
  end if;
  if m.locked_until is not null and m.locked_until > now() then
    return '비밀번호를 여러 번 틀려 잠겼습니다. 10분 뒤에 다시 해 주세요';
  end if;
  if m.pin_hash <> crypt(p_pin, m.pin_hash) then
    update public.members set fail_count = fail_count + 1,
      locked_until = case when fail_count + 1 >= 5 then now() + interval '10 minutes' else null end
      where room = m.room and name = m.name;
    return 'PIN_WRONG';
  end if;
  if m.fail_count > 0 then
    update public.members set fail_count = 0, locked_until = null where room = m.room and name = m.name;
  end if;
  return null;
end $$;

create function public._check_admin(p_room text, p_name text, p_pin text)
returns text language plpgsql security definer set search_path = public as $$
declare e text; a text;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return e; end if;
  select admin_name into a from public.rooms where room = p_room;
  if a is null or a <> trim(p_name) then return '관리자만 할 수 있습니다'; end if;
  return null;
end $$;

create function public.check_member(p_room text, p_name text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text := public._check_member(p_room, p_name, p_pin);
begin
  if e is null then return jsonb_build_object('ok', true); end if;
  return jsonb_build_object('ok', false, 'error', e);
end $$;

-- 관리자 등록: 아직 관리자가 없는 방이면 처음 등록한 사람이 관리자
create function public.claim_admin(p_room text, p_name text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; a text;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  insert into public.rooms(room) values (p_room) on conflict (room) do nothing;
  select admin_name into a from public.rooms where room = p_room for update;
  if a is null then
    update public.rooms set admin_name = trim(p_name), updated_at = now() where room = p_room;
    return jsonb_build_object('ok', true, 'admin', trim(p_name));
  end if;
  if a = trim(p_name) then return jsonb_build_object('ok', true, 'admin', a); end if;
  return jsonb_build_object('ok', false, 'error', '이미 다른 관리자(' || a || ')가 있습니다');
end $$;

-- 한 번에 모두 받기: 공유 일정, 학교 일정, 급식, 학교 설정, 내 시간표
create function public.get_all(p_room text, p_name text)
returns jsonb language sql security definer set search_path = public stable as $$
  select case when char_length(coalesce(p_room,'')) < 8 then null else jsonb_build_object(
    'shared', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'date', e.date, 'end', e.end_date,
        'skipWeekend', e.skip_weekend, 'title', e.title, 'author', e.author) order by e.date, e.created_at)
      from public.shared_events e where e.room = p_room and coalesce(e.end_date, e.date) >= current_date - 60), '[]'::jsonb),
    'school', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'date', s.date, 'end', s.end_date,
        'skipWeekend', s.skip_weekend, 'title', s.title, 'holiday', s.holiday, 'minor', s.minor) order by s.date, s.created_at)
      from public.school_events s where s.room = p_room and coalesce(s.end_date, s.date) >= current_date - 60), '[]'::jsonb),
    'meals', coalesce((select jsonb_agg(jsonb_build_object('date', m.date, 'meals', m.meals) order by m.date)
      from public.meals m where m.room = p_room and m.date >= current_date - 1), '[]'::jsonb),
    'settings', coalesce((select r.settings from public.rooms r where r.room = p_room), '{}'::jsonb),
    'admin', (select r.admin_name from public.rooms r where r.room = p_room),
    'timetable', (select t.data from public.timetables t where t.room = p_room and t.teacher = trim(coalesce(p_name,'')))
  ) end;
$$;

-- 공유 일정 (누구나 올림, 지우기는 올린 사람 또는 관리자)
create function public.add_event(p_room text, p_name text, p_pin text,
  p_date date, p_end date, p_skip boolean, p_title text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; new_id uuid;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if char_length(coalesce(trim(p_title),'')) not between 1 and 60 then
    return jsonb_build_object('ok', false, 'error', '일정 이름은 1~60자로 적어 주세요');
  end if;
  if p_date is null or (p_end is not null and (p_end < p_date or p_end - p_date > 90)) then
    return jsonb_build_object('ok', false, 'error', '날짜를 확인해 주세요 (최대 90일)');
  end if;
  insert into public.shared_events(room, date, end_date, skip_weekend, title, author)
  values (p_room, p_date, nullif(p_end, p_date), coalesce(p_skip,false), trim(p_title), trim(p_name))
  returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create function public.delete_event(p_room text, p_name text, p_pin text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; a text; adm text;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  select author into a from public.shared_events where id = p_id and room = p_room;
  if not found then return jsonb_build_object('ok', true); end if;
  select admin_name into adm from public.rooms where room = p_room;
  if a <> trim(p_name) and (adm is null or adm <> trim(p_name)) then
    return jsonb_build_object('ok', false, 'error', '다른 선생님이 넣은 일정은 지울 수 없습니다');
  end if;
  delete from public.shared_events where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

-- 학교 일정 (관리자만)
create function public.admin_add_school_event(p_room text, p_name text, p_pin text,
  p_date date, p_end date, p_skip boolean, p_title text, p_holiday boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; new_id uuid;
begin
  e := public._check_admin(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if char_length(coalesce(trim(p_title),'')) not between 1 and 80 then
    return jsonb_build_object('ok', false, 'error', '일정 이름은 1~80자로 적어 주세요');
  end if;
  if p_date is null or (p_end is not null and (p_end < p_date or p_end - p_date > 90)) then
    return jsonb_build_object('ok', false, 'error', '날짜를 확인해 주세요 (최대 90일)');
  end if;
  insert into public.school_events(room, date, end_date, skip_weekend, title, holiday)
  values (p_room, p_date, nullif(p_end, p_date), coalesce(p_skip,false), trim(p_title), coalesce(p_holiday,false))
  returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create function public.admin_delete_school_event(p_room text, p_name text, p_pin text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text;
begin
  e := public._check_admin(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  delete from public.school_events where id = p_id and room = p_room;
  return jsonb_build_object('ok', true);
end $$;

-- 관리자 PC가 나이스에서 받은 급식표를 올림 (인증키는 올리지 않음)
create function public.admin_put_meals(p_room text, p_name text, p_pin text, p_days jsonb, p_school jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; d jsonb;
begin
  e := public._check_admin(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) > 31 or octet_length(p_days::text) > 200000 then
    return jsonb_build_object('ok', false, 'error', '급식 자료 형식이 맞지 않습니다');
  end if;
  for d in select * from jsonb_array_elements(p_days) loop
    insert into public.meals(room, date, meals) values (p_room, (d->>'date')::date, d->'meals')
    on conflict (room, date) do update set meals = excluded.meals, updated_at = now();
  end loop;
  delete from public.meals where room = p_room and date < current_date - 14;
  if p_school is not null and jsonb_typeof(p_school) = 'object' then
    update public.rooms set settings = settings || jsonb_strip_nulls(jsonb_build_object(
      'schoolName', p_school->>'name', 'schoolCode', p_school->>'code', 'officeCode', p_school->>'office')),
      updated_at = now() where room = p_room;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- 권한: 내부 함수는 막고, 화면에서 쓰는 함수만 anon에게 열어 둠
revoke all on function public._check_member(text,text,text) from public, anon, authenticated;
revoke all on function public._check_admin(text,text,text) from public, anon, authenticated;
revoke all on function public.check_member(text,text,text) from public, authenticated;
revoke all on function public.claim_admin(text,text,text) from public, authenticated;
revoke all on function public.get_all(text,text) from public, authenticated;
revoke all on function public.add_event(text,text,text,date,date,boolean,text) from public, authenticated;
revoke all on function public.delete_event(text,text,text,uuid) from public, authenticated;
revoke all on function public.admin_add_school_event(text,text,text,date,date,boolean,text,boolean) from public, authenticated;
revoke all on function public.admin_delete_school_event(text,text,text,uuid) from public, authenticated;
revoke all on function public.admin_put_meals(text,text,text,jsonb,jsonb) from public, authenticated;
grant execute on function public.check_member(text,text,text) to anon;
grant execute on function public.claim_admin(text,text,text) to anon;
grant execute on function public.get_all(text,text) to anon;
grant execute on function public.add_event(text,text,text,date,date,boolean,text) to anon;
grant execute on function public.delete_event(text,text,text,uuid) to anon;
grant execute on function public.admin_add_school_event(text,text,text,date,date,boolean,text,boolean) to anon;
grant execute on function public.admin_delete_school_event(text,text,text,uuid) to anon;
grant execute on function public.admin_put_meals(text,text,text,jsonb,jsonb) to anon;

-- 관리자: 공유코드 바꾸기 (모든 자료를 새 코드로 옮김)
create or replace function public.admin_change_room(p_room text, p_name text, p_pin text, p_new text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; n text := trim(coalesce(p_new, ''));
begin
  e := public._check_admin(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if char_length(n) not between 8 and 60 or n !~ '^[A-Za-z0-9_-]+$' then
    return jsonb_build_object('ok', false, 'error', '새 공유코드는 영문·숫자·-·_ 로 8~60글자여야 합니다');
  end if;
  if n = p_room then return jsonb_build_object('ok', false, 'error', '지금 코드와 같습니다'); end if;
  if exists (select 1 from public.rooms where room = n) or exists (select 1 from public.members where room = n)
     or exists (select 1 from public.school_events where room = n) or exists (select 1 from public.timetables where room = n)
     or exists (select 1 from public.shared_events where room = n) or exists (select 1 from public.meals where room = n) then
    return jsonb_build_object('ok', false, 'error', '이미 쓰이고 있는 코드입니다. 다른 코드를 적어 주세요');
  end if;
  update public.rooms set room = n, updated_at = now() where room = p_room;
  update public.members set room = n where room = p_room;
  update public.school_events set room = n where room = p_room;
  update public.timetables set room = n where room = p_room;
  update public.shared_events set room = n where room = p_room;
  update public.meals set room = n where room = p_room;
  return jsonb_build_object('ok', true, 'room', n);
end $$;
revoke all on function public.admin_change_room(text, text, text, text) from public;
grant execute on function public.admin_change_room(text, text, text, text) to anon;
