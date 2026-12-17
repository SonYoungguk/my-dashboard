-- =====================================================================
-- 대시보드 공유 서버 (Supabase) 구조
--  · 표에는 직접 접근할 수 없고, 아래 함수로만 읽고 씁니다.
--  · 보기·쓰기 모두 이름 + 비밀번호 4자리(bcrypt)로 확인. 새 선생님은 관리자가 승인해야 볼 수 있음
--  · 관리자 일은 관리자 비밀번호(6글자 이상)로 확인
--  · 5번 틀릴 때마다 잠금(10분 → 20분 → 40분 … 최대 24시간)
--  · 실시간 반영은 브라우저끼리 "changed" 신호(Realtime Broadcast, 채널 dash-<공유코드>)로 합니다.
-- 새 Supabase 프로젝트의 SQL Editor에서 이 파일 전체를 한 번 실행하면 됩니다.
-- =====================================================================
create extension if not exists pgcrypto with schema extensions;

create table public.members (
  room text not null, name text not null,
  pin_hash text,                                  -- null = 관리자가 초기화함 (다음에 넣는 번호가 새 비밀번호)
  approved boolean not null default false,        -- 관리자 승인 전에는 아무것도 못 봄
  fail_count int not null default 0, locked_until timestamptz,
  created_at timestamptz not null default now(),
  primary key (room, name)
);
create table public.rooms (
  room text primary key,
  admin_name text,
  settings jsonb not null default '{}'::jsonb,   -- {schoolName, schoolCode, officeCode, periods, lunch}
  admin_pw_hash text,                             -- 관리자 비밀번호 (bcrypt)
  admin_fail int not null default 0, admin_locked_until timestamptz,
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

-- ---------------------------------------------------------------------
-- 잠금 시간: 5번 틀릴 때마다 10분, 20분, 40분 … (최대 24시간)
-- ---------------------------------------------------------------------
create function public._lock_until(n int)
returns timestamptz language sql stable as $$
  select case when n > 0 and n % 5 = 0
    then now() + least(interval '10 minutes' * power(2, least(n / 5 - 1, 10)), interval '24 hours')
    else null end;
$$;
create function public._lock_msg(t timestamptz)
returns text language sql stable as $$
  select '비밀번호를 여러 번 틀려 잠겼습니다. ' || to_char(t at time zone 'Asia/Seoul', 'FMMM월 FMDD일 HH24:MI') || ' 이후에 다시 해 주세요';
$$;

-- 이름 + 비밀번호 확인. 결과: null = 통과(승인된 선생님)
--   'NO_ROOM' 없는 공유코드 / 'NOT_MEMBER' 등록 안 됨 / 'PIN_WRONG' / 'PIN_RESET' 초기화됨 / 'PENDING' 승인 전 / 그 밖의 안내 문구
-- (예외를 던지면 실패 횟수 기록까지 되돌려지므로 값으로 돌려줌)
create function public._check_member(p_room text, p_name text, p_pin text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare m public.members; n int;
begin
  if not exists (select 1 from public.rooms where room = coalesce(p_room, '')) then return 'NO_ROOM'; end if;
  if char_length(coalesce(trim(p_name),'')) not between 1 and 20 then return '이름을 확인해 주세요'; end if;
  if coalesce(p_pin,'') !~ '^[0-9]{4}$' then return '비밀번호는 숫자 4자리입니다'; end if;
  select * into m from public.members where room = p_room and name = trim(p_name) for update;
  if not found then return 'NOT_MEMBER'; end if;
  if m.locked_until is not null and m.locked_until > now() then return public._lock_msg(m.locked_until); end if;
  if m.pin_hash is null then return 'PIN_RESET'; end if;   -- 관리자가 초기화함: ⚙ 설정(login)에서만 새로 정함
  if m.pin_hash <> crypt(p_pin, m.pin_hash) then
    n := m.fail_count + 1;
    update public.members set fail_count = n, locked_until = public._lock_until(n)
      where room = m.room and name = m.name;
    return 'PIN_WRONG';
  elsif m.fail_count > 0 then
    update public.members set fail_count = 0, locked_until = null where room = m.room and name = m.name;
  end if;
  if not m.approved then return 'PENDING'; end if;
  return null;
end $$;

-- 관리자 비밀번호 확인. 결과: null = 통과 / 'APW_WRONG' / 안내 문구
create function public._check_apw(p_room text, p_apw text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms; n int;
begin
  select * into r from public.rooms where room = p_room for update;
  if not found then return 'NO_ROOM'; end if;
  if r.admin_pw_hash is null then return '관리자 비밀번호가 아직 정해지지 않았습니다'; end if;
  if r.admin_locked_until is not null and r.admin_locked_until > now() then return public._lock_msg(r.admin_locked_until); end if;
  if coalesce(p_apw,'') = '' or r.admin_pw_hash <> crypt(p_apw, r.admin_pw_hash) then
    n := r.admin_fail + 1;
    update public.rooms set admin_fail = n, admin_locked_until = public._lock_until(n) where room = p_room;
    return 'APW_WRONG';
  end if;
  if r.admin_fail > 0 then update public.rooms set admin_fail = 0, admin_locked_until = null where room = p_room; end if;
  return null;
end $$;

create function public._check_admin(p_room text, p_name text, p_pin text, p_apw text)
returns text language plpgsql security definer set search_path = public as $$
declare e text;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return e; end if;
  return public._check_apw(p_room, p_apw);
end $$;

-- 로그인 · 가입 신청
--   처음 보는 이름이면 '승인 대기'로 등록 (시간표에 없는 이름이면 p_force = true 일 때만)
--   결과: {ok, status: 'ok' | 'pending', new, in_tt} 또는 {ok:false, error}
create function public.login(p_room text, p_name text, p_pin text, p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare e text; nm text := trim(coalesce(p_name,'')); in_tt boolean; first boolean;
begin
  if not exists (select 1 from public.rooms where room = coalesce(p_room, '')) then
    return jsonb_build_object('ok', false, 'error', 'NO_ROOM');
  end if;
  if char_length(nm) not between 1 and 20 then return jsonb_build_object('ok', false, 'error', '이름을 확인해 주세요'); end if;
  if coalesce(p_pin,'') !~ '^[0-9]{4}$' then return jsonb_build_object('ok', false, 'error', '비밀번호는 숫자 4자리입니다'); end if;
  in_tt := exists (select 1 from public.timetables where room = p_room and teacher = nm);
  if not exists (select 1 from public.members where room = p_room and name = nm) then
    if not in_tt and not coalesce(p_force, false) then
      return jsonb_build_object('ok', false, 'error', 'NOT_IN_TT');
    end if;
    if (select count(*) from public.members where room = p_room and not approved) >= 30 then
      return jsonb_build_object('ok', false, 'error', '가입 신청이 너무 많이 밀려 있습니다. 관리자 선생님께 알려 주세요');
    end if;
    first := not exists (select 1 from public.members where room = p_room and approved);   -- 첫 사람은 바로 승인
    insert into public.members(room, name, pin_hash, approved) values (p_room, nm, crypt(p_pin, gen_salt('bf')), first);
    return jsonb_build_object('ok', true, 'status', case when first then 'ok' else 'pending' end, 'new', true, 'in_tt', in_tt);
  end if;
  -- 관리자가 비밀번호를 초기화했으면 지금 넣은 번호가 새 비밀번호
  update public.members set pin_hash = crypt(p_pin, gen_salt('bf')), fail_count = 0, locked_until = null
    where room = p_room and name = nm and pin_hash is null;
  e := public._check_member(p_room, nm, p_pin);
  if e is null then return jsonb_build_object('ok', true, 'status', 'ok', 'new', false, 'in_tt', in_tt); end if;
  if e = 'PENDING' then return jsonb_build_object('ok', true, 'status', 'pending', 'new', false, 'in_tt', in_tt); end if;
  return jsonb_build_object('ok', false, 'error', e);
end $$;

-- 한 번에 모두 받기 (승인된 선생님만): 공유 일정, 학교 일정, 급식, 학교 설정, 내 시간표
-- 관리자 비밀번호를 같이 보내면 isAdmin과 승인 대기 수도 알려 줌
create function public.get_all(p_room text, p_name text, p_pin text, p_apw text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; ae text; r public.rooms;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if coalesce(p_apw, '') <> '' then ae := public._check_apw(p_room, p_apw); end if;
  select * into r from public.rooms where room = p_room;
  return jsonb_build_object(
    'ok', true,
    'shared', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'date', x.date, 'end', x.end_date,
        'skipWeekend', x.skip_weekend, 'title', x.title, 'author', x.author) order by x.date, x.created_at)
      from public.shared_events x where x.room = p_room and coalesce(x.end_date, x.date) >= current_date - 60), '[]'::jsonb),
    'school', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'date', s.date, 'end', s.end_date,
        'skipWeekend', s.skip_weekend, 'title', s.title, 'holiday', s.holiday, 'minor', s.minor) order by s.date, s.created_at)
      from public.school_events s where s.room = p_room and coalesce(s.end_date, s.date) >= current_date - 60), '[]'::jsonb),
    'meals', coalesce((select jsonb_agg(jsonb_build_object('date', m.date, 'meals', m.meals) order by m.date)
      from public.meals m where m.room = p_room and m.date >= current_date - 1), '[]'::jsonb),
    'settings', r.settings,
    'admin', r.admin_name,
    'hasAdminPw', r.admin_pw_hash is not null,
    'isAdmin', coalesce(p_apw, '') <> '' and ae is null,
    'adminError', ae,
    'pending', case when coalesce(p_apw, '') <> '' and ae is null
      then (select count(*) from public.members where room = p_room and not approved) else null end,
    'timetable', (select t.data from public.timetables t where t.room = p_room and t.teacher = trim(coalesce(p_name,'')))
  );
end $$;

-- 공유 일정 (승인된 선생님 누구나 올림, 지우기는 올린 사람 또는 관리자)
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

create function public.delete_event(p_room text, p_name text, p_pin text, p_id uuid, p_apw text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; a text;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  select author into a from public.shared_events where id = p_id and room = p_room;
  if not found then return jsonb_build_object('ok', true); end if;
  if a <> trim(p_name) then
    if coalesce(p_apw, '') = '' then
      return jsonb_build_object('ok', false, 'error', '다른 선생님이 넣은 일정은 지울 수 없습니다');
    end if;
    e := public._check_apw(p_room, p_apw);
    if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  end if;
  delete from public.shared_events where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

-- 관리자 열기: 관리자 비밀번호 확인 (아직 없으면 관리자 선생님이 지금 정함)
create function public.admin_unlock(p_room text, p_name text, p_pin text, p_apw text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare e text; r public.rooms;
begin
  e := public._check_member(p_room, p_name, p_pin);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  select * into r from public.rooms where room = p_room for update;
  if r.admin_pw_hash is null then
    if r.admin_name is not null and r.admin_name <> trim(p_name) then
      return jsonb_build_object('ok', false, 'error', '관리자 비밀번호는 ' || r.admin_name || ' 선생님이 처음 정합니다');
    end if;
    if char_length(coalesce(p_apw,'')) not between 6 and 40 then
      return jsonb_build_object('ok', false, 'error', '관리자 비밀번호는 6글자 이상으로 정해 주세요');
    end if;
    update public.rooms set admin_pw_hash = crypt(p_apw, gen_salt('bf')), admin_name = trim(p_name),
      admin_fail = 0, admin_locked_until = null, updated_at = now() where room = p_room;
    return jsonb_build_object('ok', true, 'created', true);
  end if;
  e := public._check_apw(p_room, p_apw);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  return jsonb_build_object('ok', true, 'created', false);
end $$;

create function public.admin_set_password(p_room text, p_name text, p_pin text, p_apw text, p_new text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare e text;
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if char_length(coalesce(p_new,'')) not between 6 and 40 then
    return jsonb_build_object('ok', false, 'error', '관리자 비밀번호는 6글자 이상으로 정해 주세요');
  end if;
  update public.rooms set admin_pw_hash = crypt(p_new, gen_salt('bf')), updated_at = now() where room = p_room;
  return jsonb_build_object('ok', true);
end $$;

-- 선생님 목록 (관리자)
create function public.admin_members(p_room text, p_name text, p_pin text, p_apw text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text;
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  return jsonb_build_object('ok', true, 'members', coalesce((select jsonb_agg(jsonb_build_object(
      'name', m.name, 'approved', m.approved, 'at', to_char(m.created_at at time zone 'Asia/Seoul', 'FMMM/FMDD HH24:MI'),
      'inTt', exists (select 1 from public.timetables t where t.room = m.room and t.teacher = m.name),
      'locked', m.locked_until is not null and m.locked_until > now(),
      'reset', m.pin_hash is null,
      'admin', m.name = r.admin_name)
    order by m.approved, m.name) from public.members m, public.rooms r where m.room = p_room and r.room = p_room), '[]'::jsonb));
end $$;

-- 선생님 관리 (관리자): approve 승인 / approve_tt 시간표 이름 모두 승인 / reject 거절·내보내기 /
--                      reject_pending 대기 모두 거절 / reset 비밀번호 초기화
create function public.admin_member(p_room text, p_name text, p_pin text, p_apw text, p_target text, p_action text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; t text := trim(coalesce(p_target,'')); n int;
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if p_action = 'approve' then
    update public.members set approved = true where room = p_room and name = t;
  elsif p_action = 'approve_tt' then
    update public.members m set approved = true where m.room = p_room and not m.approved
      and exists (select 1 from public.timetables x where x.room = m.room and x.teacher = m.name);
  elsif p_action = 'reject' then
    if t = trim(p_name) then return jsonb_build_object('ok', false, 'error', '나 자신은 내보낼 수 없습니다'); end if;
    delete from public.members where room = p_room and name = t;
  elsif p_action = 'reject_pending' then
    delete from public.members where room = p_room and not approved;
  elsif p_action = 'reset' then
    update public.members set pin_hash = null, fail_count = 0, locked_until = null where room = p_room and name = t;
  else
    return jsonb_build_object('ok', false, 'error', '알 수 없는 요청입니다');
  end if;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'count', n);
end $$;

-- 학교 일정 (관리자만)
create function public.admin_add_school_event(p_room text, p_name text, p_pin text, p_apw text,
  p_date date, p_end date, p_skip boolean, p_title text, p_holiday boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; new_id uuid;
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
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

create function public.admin_delete_school_event(p_room text, p_name text, p_pin text, p_apw text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text;
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  delete from public.school_events where id = p_id and room = p_room;
  return jsonb_build_object('ok', true);
end $$;

-- 관리자 PC가 나이스에서 받은 급식표를 올림 (인증키는 올리지 않음)
create function public.admin_put_meals(p_room text, p_name text, p_pin text, p_apw text, p_days jsonb, p_school jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; d jsonb;
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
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

-- 관리자: 공유코드 바꾸기 (모든 자료를 새 코드로 옮김)
create function public.admin_change_room(p_room text, p_name text, p_pin text, p_apw text, p_new text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e text; n text := trim(coalesce(p_new, ''));
begin
  e := public._check_admin(p_room, p_name, p_pin, p_apw);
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

-- 권한: 내부 함수(_로 시작)는 막고, 화면에서 쓰는 함수만 anon에게 열어 둠
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
           where s.nspname = 'public' and p.proname in ('_lock_until','_lock_msg','_check_member','_check_apw','_check_admin',
             'login','get_all','add_event','delete_event','admin_unlock','admin_set_password','admin_members','admin_member',
             'admin_add_school_event','admin_delete_school_event','admin_put_meals','admin_change_room') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if left(f.proname, 1) <> '_' then execute format('grant execute on function %s to anon', f.sig); end if;
  end loop;
end $$;
