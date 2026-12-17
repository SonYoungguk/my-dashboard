/* =====================================================================
   대시보드 동작 코드 — 고칠 필요 없습니다. 내 정보는 화면의 ⚙ 설정(또는 data.js)에서 고치세요.
   ===================================================================== */
"use strict";

(function () {
  const DAYS = ["일", "월", "화", "수", "목", "금", "토"];
  const $ = (id) => document.getElementById(id);

  /* ---------- data.js 확인 ---------- */
  if (window.__dataError || typeof SCHOOL === "undefined" || typeof MY === "undefined") {
    showDataError();
    return;
  }
  /* ---------- 내 설정 (화면의 ⚙ 설정에서 저장 → data.js·share.js보다 먼저 씀) ---------- */
  const SET_KEY = "dashboard.settings";
  // 웹 주소로 열었을 때(share.js 없이 server.js만 있을 때)는 안내 문구를 "⚙ 설정" 기준으로
  const WEB = typeof SERVER !== "undefined" && typeof SHARE === "undefined";
  const NAME_WHERE = WEB ? "⚙ 설정의 이름" : "data.js의 teacherName";
  let USER = {};
  try { USER = JSON.parse(localStorage.getItem(SET_KEY) || "{}") || {}; } catch (e) { USER = {}; }
  if (USER.name) MY.teacherName = USER.name;
  if (Array.isArray(USER.shortcuts)) {
    MY.shortcuts = USER.shortcuts;
  } else if (USER.links) {   // 예전 설정(업무포털·교육연수원 주소만 저장) 이어 쓰기
    MY.shortcuts = (MY.shortcuts || []).map((x) => (USER.links[x.name] ? Object.assign({}, x, { url: USER.links[x.name] }) : x));
  }
  if (Array.isArray(USER.ddays)) SCHOOL.ddays = USER.ddays;
  if (typeof USER.showMeal === "boolean") SCHOOL.showMeal = USER.showMeal;
  if (typeof USER.showAllergy === "boolean") SCHOOL.showAllergy = USER.showAllergy;
  const NEIS_CFG = Object.assign({ apiKey: "", officeCode: "C10" }, typeof NEIS !== "undefined" ? NEIS : {});
  if (USER.apiKey) NEIS_CFG.apiKey = USER.apiKey;
  const HAS_KEY = !!String(NEIS_CFG.apiKey || "").trim();
  // school.js (학교 공용 자료: 교시 시각, 학사일정, 교사 시간표) — 공유 서버에 자료가 있으면 그쪽을 씁니다
  const SF = typeof SCHOOL_FILE !== "undefined" ? SCHOOL_FILE : {};

  /* ---------- 공유 서버 설정 (share.js) ---------- */
  const SH_BASE = typeof SHARE !== "undefined" ? SHARE : typeof SERVER !== "undefined" ? SERVER : null;
  const SH = SH_BASE ? Object.assign({}, SH_BASE, USER.code ? { code: USER.code } : {}, USER.admin ? { admin: true } : {}) : null;
  const SHARE_ON = !!(SH && /^https:\/\//i.test(String(SH.url || "")) && String(SH.key || "").trim() &&
    String(SH.code || "").trim().length >= 8 && typeof supabase !== "undefined" && supabase.createClient);
  const ROOM = SHARE_ON ? String(SH.code).trim() : "";
  const IS_ADMIN_CFG = SHARE_ON && SH.admin === true;
  const MY_NAME = String(MY.teacherName || "").trim();
  const NAME_OK = !!MY_NAME && MY_NAME !== "홍길동" && MY_NAME !== "이름";
  const SH_CACHE = "dashboard.shared.v2." + ROOM + "." + MY_NAME;
  const PIN_KEY = "dashboard.shared.pin." + ROOM + "." + MY_NAME;
  const APW_KEY = "dashboard.shared.apw." + ROOM + "." + MY_NAME;     // 관리자 비밀번호 (관리자를 연 기기에만)
  const APPLIED_KEY = "dashboard.shared.applied." + ROOM + "." + MY_NAME;
  // 공유 서버에서 받은 자료 (지난번 받은 것을 먼저 꺼내 씀)
  const srv = { loaded: false, shared: [], school: [], meals: [], settings: {}, timetable: null, admin: null, at: "",
    hasAdminPw: true, isAdmin: false, pending: 0 };
  try {
    const c = JSON.parse(localStorage.getItem(SH_CACHE) || "null");
    if (SHARE_ON && c && c.data) { Object.assign(srv, c.data); srv.loaded = true; srv.at = c.at || ""; }
  } catch (e) { /* 무시 */ }

  /* ---------- 작은 도우미 ---------- */
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const ymdNeis = (d) => ymd(d).replace(/-/g, "");
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const diffDays = (from, to) => Math.round((startOfDay(to) - startOfDay(from)) / 86400000);
  function parseDate(s) {
    const m = String(s || "").trim().match(/^(\d{4})[-./]?(\d{1,2})[-./]?(\d{1,2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }
  function toMin(s) {
    const m = String(s || "").match(/(\d{1,2}):(\d{2})/);
    return m ? +m[1] * 60 + +m[2] : null;
  }
  function fmtDur(min) {
    const total = Math.max(0, Math.ceil(min));
    if (total < 1) return "1분 미만";
    const h = Math.floor(total / 60), m = total % 60;
    if (h === 0) return `${m}분`;
    return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
  }
  const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
  let uidSeq = 0;
  const uid = () => Date.now() * 1000 + Math.floor(Math.random() * 900) + (uidSeq++ % 100);   // 겹치지 않는 번호

  /* ---------- 교시 · 학사일정 · 내 시간표 (공유 서버 → school.js → data.js 순서) ---------- */
  const DAY5 = ["월", "화", "수", "목", "금"];
  let PERIODS = [], LUNCH = null, MY_TT = null, FILE_EVENTS = [];
  function applySchool() {
    const st = srv.settings || {};
    PERIODS = (st.periods || SF.periods || SCHOOL.periods || [])
      .map((p) => ({ name: p.name, start: toMin(p.start), end: toMin(p.end), startText: p.start }))
      .filter((p) => p.start !== null && p.end !== null);
    const L = st.lunch || SF.lunch || SCHOOL.lunch;
    LUNCH = L ? { start: toMin(L.start), end: toMin(L.end) } : null;
    FILE_EVENTS = srv.school && srv.school.length ? srv.school : Array.isArray(SF.events) ? SF.events : [];
    const src = srv.timetable || (SF.timetables || {})[MY_NAME] || MY.timetable || null;
    MY_TT = null;
    if (src) {
      MY_TT = {};
      DAY5.forEach((d) => { MY_TT[d] = PERIODS.map((_, i) => String((src[d] || [])[i] || "").trim()); });
    }
  }
  applySchool();
  const schoolName = () => (srv.settings && srv.settings.schoolName) || SCHOOL.name || "";

  /* ---------- 상태 ---------- */
  const state = {
    neisEvents: null,          // 나이스 학사일정
    mealDays: null,            // 나이스 급식 [{date, meals:[{kind, dishes:[{name, allergy}], cal}]}]
    mealMsg: "",
    neisMsg: "",
  };

  /* =================================================================
     1. 상단: 날짜 · 시계 · 지금 몇 교시
     ================================================================= */
  function nowMinutes(now) {
    return now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  }

  // 지금이 어떤 시간인지 계산
  function currentSlot(now) {
    const dow = now.getDay();
    if (dow === 0 || dow === 6) return { type: "weekend" };
    if (!PERIODS.length) return { type: "none" };
    const m = nowMinutes(now);
    if (m < PERIODS[0].start) return { type: "before", next: 0, left: PERIODS[0].start - m };
    for (let i = 0; i < PERIODS.length; i++) {
      const p = PERIODS[i];
      if (m >= p.start && m < p.end) return { type: "class", idx: i, left: p.end - m };
      const nx = PERIODS[i + 1];
      if (nx && m >= p.end && m < nx.start) {
        const isLunch = LUNCH && m >= LUNCH.start && m < LUNCH.end;
        return { type: isLunch ? "lunch" : "break", next: i + 1, left: nx.start - m };
      }
    }
    return { type: "after" };
  }

  function todayHolidayTitle(now) {
    const key = ymd(now);
    const h = mergedEvents().find((e) => e.date === key && e.holiday);
    return h ? h.title : null;
  }

  function renderHeader(now) {
    $("schoolName").textContent = (schoolName() ? schoolName() + " · " : "") + `${now.getFullYear()}년`;
    const dateEl = $("dateText");
    dateEl.textContent = `${now.getMonth() + 1}월 ${now.getDate()}일`;
    dateEl.appendChild(el("span", "dow", `${DAYS[now.getDay()]}요일`));

    const clock = $("clock");
    clock.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    clock.appendChild(el("span", "sec", pad(now.getSeconds())));

    const slot = currentSlot(now);
    const box = $("status");
    let main = "", sub = "";
    const holiday = slot.type !== "weekend" ? todayHolidayTitle(now) : null;

    if (holiday) {
      main = "오늘은 쉬는 날"; sub = holiday;
    } else switch (slot.type) {
      case "weekend": main = "주말"; sub = "편안한 주말 보내세요"; break;
      case "before":  main = "수업 전"; sub = `${PERIODS[0].name} 시작까지 ${fmtDur(slot.left)}`; break;
      case "class":   main = `${PERIODS[slot.idx].name} 수업 중`; sub = `끝날 때까지 ${fmtDur(slot.left)}`; break;
      case "break":   main = "쉬는 시간"; sub = `${PERIODS[slot.next].name} 시작까지 ${fmtDur(slot.left)}`; break;
      case "lunch":   main = "점심시간"; sub = `${PERIODS[slot.next].name} 시작까지 ${fmtDur(slot.left)}`; break;
      case "after":   main = "방과 후"; sub = "오늘 수업이 모두 끝났습니다"; break;
      default:        main = "교시 정보 없음"; sub = WEB ? "⚙ 설정에서 공유코드를 확인하세요" : "data.js의 periods를 확인하세요";
    }
    box.classList.toggle("off", !!holiday || ["weekend", "after", "none"].includes(slot.type));
    $("statusMain").textContent = main;
    $("statusSub").textContent = sub;

    // 내 다음 수업 (시간표가 있을 때) / 없으면 오늘 일정
    const next = $("statusNext");
    next.textContent = "";
    if (MY_TT && !holiday && !["weekend", "none", "after"].includes(slot.type)) {
      const row = MY_TT[DAYS[now.getDay()]] || [];
      const m = nowMinutes(now);
      if (slot.type === "class" && row[slot.idx]) {
        next.append("지금 내 수업 ", el("b", "", row[slot.idx]));
      } else {
        const i = PERIODS.findIndex((p, k) => p.start > m && row[k]);
        if (i === -1) next.textContent = "오늘 남은 내 수업 없음";
        else next.append("내 다음 수업 ", el("b", "", `${PERIODS[i].name} ${row[i]}`), ` · ${fmtDur(PERIODS[i].start - m)} 후`);
      }
      return;
    }
    const todays = mergedEvents().filter((e) => e.date === ymd(now) && !e.holiday && !e.minor).map((e) => e.title);
    if (todays.length) next.append("오늘 일정 ", el("b", "", todays.join(" · ")));
  }

  /* =================================================================
     3. 내 시간표 (작게)
     ================================================================= */
  function renderTimetable(now) {
    const card = $("ttCard");
    if (!MY_TT) {
      card.querySelector(".card-note").textContent = "";
      const t = $("timetable");
      t.textContent = "";
      const td = el("td", "tt-msg", !NAME_OK
        ? `${NAME_WHERE}에 내 이름을 넣으면 내 시간표가 보입니다.`
        : `'${MY_NAME}' 선생님 시간표를 찾지 못했습니다. ${NAME_WHERE}을 시간표에 적힌 이름 그대로 적어 주세요.`);
      const tr = el("tr"); tr.appendChild(td); t.appendChild(tr);
      return;
    }
    $("ttNote").textContent = MY.teacherName ? `${MY.teacherName} 선생님` : "";
    const table = $("timetable");
    table.textContent = "";
    const dow = now.getDay();
    const todayIdx = dow >= 1 && dow <= 5 ? dow - 1 : -1;
    const slot = currentSlot(now);
    const m = nowMinutes(now);
    const hr = el("tr");
    hr.appendChild(el("th"));
    DAY5.forEach((d, i) => hr.appendChild(el("th", i === todayIdx ? "today" : "", d)));
    const thead = el("thead"); thead.appendChild(hr); table.appendChild(thead);
    const tbody = el("tbody");
    PERIODS.forEach((p, i) => {
      const tr = el("tr");
      const isNow = slot.type === "class" && slot.idx === i;
      tr.appendChild(el("th", isNow ? "now" : "", String(i + 1)));
      DAY5.forEach((d, k) => {
        const text = MY_TT[d][i];
        const cls = [text ? "has" : "empty"];
        if (k === todayIdx) {
          cls.push("today");
          if (isNow) cls.push("now");
          else if (m >= p.end) cls.push("past");
        }
        tr.appendChild(el("td", cls.join(" "), text));
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
  }

  /* =================================================================
     2. 학교 행사 일정 (오늘부터 14일)
     ================================================================= */
  function isHidden(title) {
    return (SCHOOL.hideEvents || []).some((h) => h && title.includes(h));
  }

  function mergedEvents() {
    const list = [];
    const seen = new Set();
    const add = (date, title, holiday, src, minor, id, author) => {
      title = String(title || "").trim();
      if (!date || !title || isHidden(title)) return;
      const key = date + "|" + title.replace(/\s/g, "");
      if (seen.has(key)) return;
      seen.add(key);
      list.push({ date, title, holiday: !!holiday, src, minor: !!minor, id, author });
    };
    FILE_EVENTS.forEach((e) => expandMyEvent(e).forEach((x) => add(x.date, x.title, e.holiday, "file", e.minor, e.id)));
    if (!FILE_EVENTS.length || SCHOOL.showNeisEvents) {
      (state.neisEvents || []).forEach((e) => add(e.date, e.title, e.holiday, "neis"));
    }
    (SCHOOL.events || []).forEach((e) => {
      const d = parseDate(e.date);
      if (d) add(ymd(d), e.title, e.holiday, "manual");
    });
    sharedEvents().forEach((e) => expandMyEvent(e).forEach((x) => add(x.date, x.title, false, "shared", false, e.id, e.author)));
    myEvents.forEach((e) => expandMyEvent(e).forEach((x) => add(x.date, x.title, false, "mine", false, e.id)));
    return list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  // 이번 주 월요일부터 2주 (월~일)
  function calendarStart(now) {
    const dow = now.getDay();
    return addDays(now, dow === 0 ? -6 : 1 - dow);
  }

  function renderCalendar(now) {
    const box = $("calendar");
    box.textContent = "";
    const start = calendarStart(now);
    ["월", "화", "수", "목", "금", "토", "일"].forEach((d, i) =>
      box.appendChild(el("div", "cal-dow" + (i === 5 ? " sat" : i === 6 ? " sun" : ""), d)));

    const byDate = new Map();
    mergedEvents().forEach((e) => {
      if (!byDate.has(e.date)) byDate.set(e.date, []);
      byDate.get(e.date).push(e);
    });

    for (let i = 0; i < 14; i++) {
      const d = addDays(start, i);
      const gap = diffDays(now, d);
      const items = byDate.get(ymd(d)) || [];
      const cls = ["cal-day"];
      if (gap === 0) cls.push("today");
      if (gap < 0) cls.push("past");
      if (d.getDay() === 6) cls.push("sat");
      if (d.getDay() === 0) cls.push("sun");
      if (items.some((e) => e.holiday)) cls.push("off");
      const cell = el("div", cls.join(" "));

      const head = el("div", "cal-head");
      const showMonth = i === 0 || d.getDate() === 1;
      head.appendChild(el("span", "cal-num", showMonth ? `${d.getMonth() + 1}/${d.getDate()}` : String(d.getDate())));
      head.appendChild(el("span", "cal-wd", "일월화수목금토"[d.getDay()]));   // 휴대폰 화면에서만 보임
      if (gap === 0) head.appendChild(el("span", "cal-tag", "오늘"));
      else if (gap === 1) head.appendChild(el("span", "cal-tag soft", "내일"));
      cell.appendChild(head);

      items.filter((e) => !e.minor).forEach((e) => {
        const ev = el("div", "cal-ev" + (e.holiday ? " holiday" : "") + (e.src === "manual" ? " manual" : "") +
          (e.src === "mine" ? " mine" : "") + (e.src === "shared" ? " shared" : ""), e.title);
        if (e.src === "manual") ev.title = "data.js에 직접 적은 일정";
        if (e.src === "shared") ev.title = `공유 일정 · ${e.author} 선생님이 넣음`;
        cell.appendChild(ev);
      });
      // 매주 반복되는 수업 표시는 날짜 옆에 작게
      const minors = items.filter((e) => e.minor).map((e) => e.title);
      if (minors.length) {
        const mi = el("span", "cal-minor", minors.join(" · "));
        mi.title = minors.join("\n");
        head.appendChild(mi);
      }
      const dateKey = ymd(d);
      cell.title = "눌러서 이 날 일정 추가";
      cell.addEventListener("click", () => openEventDialog(dateKey));
      box.appendChild(cell);
    }
    const end = addDays(start, 13);
    const srcName = FILE_EVENTS.length ? "학교 학사일정" : state.neisEvents ? "나이스 학사일정" : "";
    $("eventsNote").textContent = `${md(start)} ~ ${md(end)}` + (srcName ? " · " + srcName : "");
    const st = shareStatusText();
    if (st) {
      const s = el("span", "share-state " + share.status, st.text);
      s.title = st.tip;
      $("eventsNote").appendChild(s);
    }
  }

  /* =================================================================
     6. D-day
     ================================================================= */
  /* =================================================================
     오늘 급식
     ================================================================= */
  function renderMeal(now) {
    const card = $("mealCard");
    const show = SCHOOL.showMeal !== false;
    card.style.display = show ? "" : "none";
    document.querySelector(".grid").classList.toggle("no-meal", !show);
    if (!show) return;

    const box = $("meal");
    box.textContent = "";
    $("mealNote").textContent = "";
    if (!HAS_KEY && !SHARE_ON) {
      box.appendChild(el("div", "meal-empty", WEB ? "⚙ 설정에 공유코드를 넣으면 급식이 보입니다." : "data.js에 나이스 인증키를 넣으면 급식이 보입니다."));
      return;
    }
    if (state.mealDays === null) {
      box.appendChild(el("div", "meal-empty", state.mealMsg || "급식 정보를 불러오는 중…"));
      return;
    }
    const today = ymd(now);
    const todayMeals = state.mealDays.find((d) => d.date === today);
    const next = state.mealDays.find((d) => d.date > today);

    const section = (label, sub, day, emptyText) => {
      const sec = el("div", "meal-day");
      const h = el("div", "meal-day-head");
      h.appendChild(el("span", "meal-day-label", label));
      if (sub) h.appendChild(el("span", "meal-day-sub", sub));
      if (day) {
        const cal = day.meals.map((m) => m.cal).filter(Boolean).join(" · ");
        if (cal) h.appendChild(el("span", "meal-day-cal", cal));
      }
      sec.appendChild(h);
      if (!day) { sec.appendChild(el("div", "meal-empty", emptyText)); return sec; }
      const many = day.meals.length > 1;
      day.meals.forEach((m) => {
        const row = el("div", "meal-row");
        if (many) row.appendChild(el("span", "meal-kind", m.kind));
        const dishes = el("div", "meal-dishes");
        m.dishes.forEach((d) => {
          const s = el("span", "dish", d.name);
          if (SCHOOL.showAllergy && d.allergy) s.appendChild(el("span", "alg", d.allergy));
          dishes.appendChild(s);
        });
        row.appendChild(dishes);
        sec.appendChild(row);
      });
      return sec;
    };

    const dow = now.getDay();
    box.appendChild(section("오늘", `${md(now)} (${DAYS[dow]})`, todayMeals,
      dow === 0 || dow === 6 ? "주말에는 급식이 없습니다." : "오늘은 급식 정보가 없습니다."));
    if (next) {
      const nd = parseDate(next.date);
      const label = diffDays(now, nd) === 1 ? "내일" : "다음 급식";
      box.appendChild(section(label, `${md(nd)} (${DAYS[nd.getDay()]})`, next, ""));
    } else {
      box.appendChild(section("내일", "", null, "다음 급식 정보가 아직 없습니다."));
    }
  }

  // "쌀밥<br/>된장국 (5.6.13.)<br/>..." → [{name:"된장국", allergy:"5.6.13"}, ...]
  function parseDishes(text) {
    return String(text || "")
      .split(/<br\s*\/?>|\n/i)
      .map((line) => {
        let s = line.replace(/<[^>]*>/g, "").trim();
        let allergy = "";
        const m = s.match(/\s*\(\s*(\d{1,2}(?:\.\d{1,2})*)\.?\s*\)\s*$/) ||
                  s.match(/\s+((?:\d{1,2}\.)+\d{0,2})\s*$/);
        if (m) { allergy = m[1].replace(/\.$/, ""); s = s.slice(0, m.index).trim(); }
        s = s.replace(/[\s*#.'"]+$/, "").trim();
        return s ? { name: s, allergy } : null;
      })
      .filter(Boolean);
  }

  // 오늘부터 열흘 치를 받아 오늘 급식과 다음 급식일을 찾습니다.
  async function loadNeisMeal(school, now) {
    const from = ymdNeis(now), to = ymdNeis(addDays(now, 10));
    const r = await cached(`meals:${school.code}:${from}`, 180, () =>
      neisGet("mealServiceDietInfo", { SD_SCHUL_CODE: school.code, MLSV_FROM_YMD: from, MLSV_TO_YMD: to }));
    const order = { 조식: 1, 중식: 2, 석식: 3 };
    const byDate = new Map();
    r.data.forEach((x) => {
      const d = parseDate(x.MLSV_YMD);
      const dishes = parseDishes(x.DDISH_NM);
      if (!d || !dishes.length) return;
      const key = ymd(d);
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push({ kind: String(x.MMEAL_SC_NM || "급식"), dishes, cal: String(x.CAL_INFO || "").trim() });
    });
    state.mealDays = [...byDate.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([date, meals]) => ({ date, meals: meals.sort((a, b) => (order[a.kind] || 9) - (order[b.kind] || 9)) }));
    return r.from;
  }

  function renderDdays(now) {
    const box = $("ddays");
    box.textContent = "";
    const today = ymd(now);
    const items = (SCHOOL.ddays || [])
      .map((x) => {
        let date = parseDate(x.date);
        if (x.findInNeis) {
          const pool = mergedEvents().concat(state.neisEvents || []);
          const hit = pool.find((e) => e.date >= today && e.title.includes(x.findInNeis));
          if (hit) date = parseDate(hit.date);
        }
        return date ? { title: x.title, date, gap: diffDays(now, date) } : null;
      })
      .filter((x) => x && x.gap >= 0)
      .sort((a, b) => a.gap - b.gap);

    items.forEach((x, i) => {
      const card = el("div", "dday" + (i === 0 ? " first" : ""));
      const label = el("span", "nm", x.title);
      card.appendChild(label);
      card.appendChild(el("span", "dt", md(x.date)));
      card.appendChild(el("span", "cnt", x.gap === 0 ? "D-DAY" : `D-${x.gap}`));
      box.appendChild(card);
    });
  }

  /* =================================================================
     5. 바로가기
     ================================================================= */
  function renderShortcuts() {
    const nav = $("shortcuts");
    nav.textContent = "";
    (MY.shortcuts || []).forEach((s) => {
      const a = el("a");
      a.appendChild(el("span", "ic", String(s.name || "?").trim().charAt(0)));
      a.appendChild(document.createTextNode(s.name));
      const url = String(s.url || "").trim();
      if (/^https?:\/\//i.test(url)) {
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.title = url;
      } else {
        a.href = "#";
        a.className = "disabled";
        a.title = WEB ? "바로가기 줄 끝의 ⚙ 설정에서 주소를 넣어 주세요" : "data.js의 shortcuts에 주소를 넣어 주세요";
        a.addEventListener("click", (e) => {
          e.preventDefault();
          alert(WEB ? `'${s.name}' 주소가 아직 없습니다.\n바로가기 줄 끝의 ⚙ 설정에서 주소를 넣어 주세요.`
                    : `'${s.name}' 주소가 아직 없습니다.\ndata.js 파일의 shortcuts 부분에 주소를 넣어 주세요.`);
        });
      }
      nav.appendChild(a);
    });
    const sb = el("button", "set-link");
    sb.type = "button";
    sb.appendChild(el("span", "ic", "⚙"));
    sb.appendChild(document.createTextNode("설정"));
    sb.title = "이름 · 공유코드 · 바로가기 · D-day · 화면 설정";
    sb.addEventListener("click", () => openSettings(false));
    nav.appendChild(sb);
  }

  /* =================================================================
     4. 내 업무 (브라우저에 저장)
     ================================================================= */
  const TASK_KEY = "dashboard.tasks." + (MY.teacherName || "me");
  const SEED_KEY = TASK_KEY + ".seeded";
  // 이름을 바꿨을 때 예전 이름으로 저장된 업무를 그대로 가져옵니다.
  try {
    if (!localStorage.getItem(TASK_KEY)) {
      const old = Object.keys(localStorage).filter((k) => /^dashboard\.tasks\.[^.]+$/.test(k) && k !== TASK_KEY);
      if (old.length === 1) {
        localStorage.setItem(TASK_KEY, localStorage.getItem(old[0]));
        localStorage.setItem(SEED_KEY, "1");
      }
    }
  } catch (e) { /* 무시 */ }

  function loadTasks() {
    try {
      const raw = localStorage.getItem(TASK_KEY);
      if (raw) return JSON.parse(raw);
      if (!localStorage.getItem(SEED_KEY)) {
        // 처음 열었을 때만 보이는 예시 업무
        localStorage.setItem(SEED_KEY, "1");
        const t = new Date();
        const ex = [
          { text: "기말고사 문항 검토 제출", due: ymd(addDays(t, 2)) },
          { text: "방과후 출석부 제출", due: ymd(addDays(t, -1)) },
          { text: "2학기 세특 입력", due: ymd(addDays(t, 10)) },
          { text: "학부모 상담 일지 정리 (예시 — 지워도 됩니다)", due: "" },
        ].map((x, i) => ({ id: Date.now() + i, text: x.text, due: x.due, done: false }));
        saveTasks(ex);
        return ex;
      }
    } catch (e) { /* 저장소를 쓸 수 없는 경우 */ }
    return [];
  }
  /* =================================================================
     내가 추가하는 일정 (브라우저에 저장)
     ================================================================= */
  const EVENT_KEY = "dashboard.myEvents";
  function loadMyEvents() {
    try { return JSON.parse(localStorage.getItem(EVENT_KEY) || "[]"); } catch (e) { return []; }
  }
  function saveMyEvents() {
    try { localStorage.setItem(EVENT_KEY, JSON.stringify(myEvents)); } catch (e) { /* 무시 */ }
  }
  let myEvents = loadMyEvents();

  // 여러 날 일정 → 날짜별로 펼치기. 예) 수련회 (1/3), (2/3), (3/3)
  function expandMyEvent(e) {
    const start = parseDate(e.date);
    const end = parseDate(e.end) || start;
    if (!start) return [];
    const days = [];
    for (let d = start, k = 0; d <= end && k < 100; d = addDays(d, 1), k++) {
      if (e.skipWeekend && (d.getDay() === 0 || d.getDay() === 6)) continue;
      days.push(ymd(d));
    }
    if (days.length <= 1) return days.map((date) => ({ date, title: e.title }));
    return days.map((date, i) => ({ date, title: `${e.title} (${i + 1}/${days.length})` }));
  }
  function spanText(e) {
    const a = parseDate(e.date), b = parseDate(e.end);
    return b && b > a ? `${md(a)}~${md(b)}` : "";
  }

  /* =================================================================
     공유 서버 — share.js의 공유코드가 같은 선생님끼리 함께 봅니다
     (학교 학사일정 · 교사 시간표 · 급식 · 공유 일정. 쓰기는 이름 + 비밀번호 4자리로 확인)
     ================================================================= */
  // share.auth: "" 정상 / "nopin" 비밀번호 없음 / "PENDING" 승인 대기 / "NOT_MEMBER" / "PIN_WRONG" / 잠김 안내 문구
  const share = { status: SHARE_ON ? "loading" : "off", client: null, channel: null, channelOk: false, loadOk: null, timer: null, auth: "" };
  const sharedEvents = () => (SHARE_ON ? srv.shared || [] : []);
  const isAdmin = () => SHARE_ON && NAME_OK && !share.auth && !!getApw() && srv.isAdmin === true;
  function store(key, v) { try { if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); } catch (e) { /* 무시 */ } }
  function load(key) { try { return localStorage.getItem(key) || ""; } catch (e) { return ""; } }
  const getPin = () => load(PIN_KEY);
  const setPin = (v) => store(PIN_KEY, v);
  const getApw = () => load(APW_KEY);
  const setApw = (v) => store(APW_KEY, v);

  function updateShareStatus() {
    if (!SHARE_ON) return;
    share.status = share.moved ? "moved" : share.auth ? "auth" : share.loadOk === false ? "bad" : share.loadOk && share.channelOk ? "live" : share.loadOk ? "poll" : "loading";
  }
  function shareStatusText() {
    if (!SHARE_ON) return null;
    switch (share.status) {
      case "live": return { text: "● 공유 실시간", tip: "다른 선생님이 넣은 공유 일정이 바로 나타납니다" };
      case "poll": return { text: "● 공유", tip: "실시간 연결을 다시 시도하는 중입니다. 그동안 5분마다 새 일정을 확인합니다" };
      case "moved": return { text: "○ 공유코드 바뀜", tip: "관리자 선생님께 새 공유코드를 받아 ⚙ 설정에 넣어 주세요" };
      case "auth": return share.auth === "PENDING"
        ? { text: "○ 승인 대기", tip: "관리자 선생님이 가입 신청을 승인하면 자동으로 열립니다" }
        : { text: "○ 로그인 필요", tip: "⚙ 설정에서 이름·공유코드·비밀번호를 확인해 주세요" };
      case "bad": return { text: "○ 공유 연결 안 됨", tip: "인터넷 연결을 확인해 주세요." + (srv.at ? ` ${srv.at}에 받은 자료를 보여 주는 중` : "") };
      default: return { text: "○ 공유 연결 중", tip: "" };
    }
  }

  async function loadShared() {
    if (!SHARE_ON) return;
    try {
      if (!NAME_OK || !getPin()) {
        share.auth = "nopin";
        share.loadOk = true;
        clearServerData();
      } else {
      const { data, error } = await share.client.rpc("get_all", { p_room: ROOM, p_name: MY_NAME, p_pin: getPin(), p_apw: getApw() || null });
      if (error) throw error;
      const d = data || {};
      if (d.ok === false && d.error === "NO_ROOM" && srv.loaded && ((srv.school && srv.school.length) || srv.admin)) {
        // 관리자가 공유코드를 바꾼 경우: 지난번 받은 자료는 그대로 두고 안내
        share.moved = true;
        share.loadOk = true;
        updateShareStatus();
        setNeisMsg("공유코드가 바뀌었습니다. 관리자 선생님께 새 코드를 받아 [⚙ 설정]에 넣어 주세요.", true);
        renderCalendar(new Date());
        return;
      }
      if (d.ok === false) {
        // 승인 대기 · 목록에 없음 · 비밀번호 틀림 · 잠김: 서버 자료는 보여 주지 않음
        share.auth = d.error === "NO_ROOM" ? "NOT_MEMBER" : d.error || "NOT_MEMBER";
        share.loadOk = true;
        // 틀린 비밀번호로 계속 확인하면 잠기므로, 이 기기의 비밀번호는 지움 (⚙ 설정에서 다시 넣기)
        if (d.error === "PIN_WRONG" || d.error === "PIN_RESET") setPin("");
        clearServerData();
      } else {
      share.auth = "";
      if (d.adminError === "APW_WRONG") setApw("");
      srv.isAdmin = !!d.isAdmin;
      srv.hasAdminPw = !!d.hasAdminPw;
      srv.pending = d.pending || 0;
      srv.shared = d.shared || [];
      srv.school = d.school || [];
      srv.meals = d.meals || [];
      srv.settings = d.settings || {};
      srv.timetable = d.timetable || null;
      srv.admin = d.admin || null;
      srv.loaded = true;
      const t = new Date();
      srv.at = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
      share.loadOk = true;
      try {
        localStorage.setItem(SH_CACHE, JSON.stringify({ at: srv.at, data: {
          shared: srv.shared, school: srv.school, meals: srv.meals, settings: srv.settings, timetable: srv.timetable, admin: srv.admin } }));
      } catch (e) { /* 무시 */ }
      }
      }
    } catch (e) {
      share.loadOk = false;
    }
    updateShareStatus();
    applySchool();
    applyServerMeals();
    updateAdminBar();
    if (isAdmin() && state.school) uploadMeals(state.school);   // 관리자를 연 뒤 급식표 올리기
    if (isAdmin() && $("setDialog").open && !$("setAdmBody").hidden) loadMembers();   // 열어 둔 선생님 목록도 새로
    renderAll(new Date());
    if (dlg.open) { updateShareRow(); renderDialogList(); }
  }
  function clearServerData() {
    Object.assign(srv, { loaded: false, shared: [], school: [], meals: [], settings: {}, timetable: null, isAdmin: false, pending: 0 });
    store(SH_CACHE, "");
    if (state.mealSrc === "server") { state.mealDays = null; state.mealSrc = ""; }
  }
  // 신호가 여러 번 한꺼번에 와도 한 번만 불러오기
  function scheduleShared() {
    clearTimeout(share.timer);
    share.timer = setTimeout(loadShared, 300);
  }

  function startShare() {
    if (!SHARE_ON) return;
    try {
      share.client = supabase.createClient(String(SH.url).trim(), String(SH.key).trim(), {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      share.channel = share.client.channel("dash-" + ROOM);
      share.channel
        .on("broadcast", { event: "changed" }, scheduleShared)
        .subscribe((st) => {
          const ok = st === "SUBSCRIBED";
          // 다시 연결되면 그사이 바뀐 자료를 받아 온다
          if (ok && !share.channelOk && share.loadOk !== null) scheduleShared();
          share.channelOk = ok;
          if (ok && load(APPLIED_KEY)) { store(APPLIED_KEY, ""); notifyOthers(); }   // 방금 가입 신청 → 관리자 화면에 알림
          updateShareStatus();
          renderCalendar(new Date());
        });
    } catch (e) {
      share.loadOk = false;
      updateShareStatus();
      return;
    }
    loadShared();
    setInterval(loadShared, 5 * 60 * 1000);   // 혹시 신호를 놓쳐도 5분마다 확인
    document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleShared(); });
    window.addEventListener("online", scheduleShared);
  }

  // 자료를 바꾼 뒤 같은 공유코드를 쓰는 다른 화면에 "새로 불러오세요" 신호 보내기 (내용은 보내지 않음)
  function notifyOthers() {
    try {
      if (share.channel && share.channelOk) share.channel.send({ type: "broadcast", event: "changed", payload: {} });
    } catch (e) { /* 신호를 못 보내도 5분 안에 다른 화면이 스스로 확인 */ }
  }

  // 서버 호출 결과 정리: 성공이면 null, 아니면 안내 문구
  function shareErrorText(res) {
    if (res.error) return "공유 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.";
    const r = res.data || {};
    if (r.ok) return null;
    if (r.error === "PIN_WRONG") return `'${MY_NAME}' 이름으로 정한 비밀번호와 다릅니다. ⚙ 설정에서 다시 넣어 주세요.`;
    if (r.error === "APW_WRONG") { setApw(""); return "관리자 비밀번호가 다릅니다."; }
    if (r.error === "PENDING") return "아직 관리자 선생님의 승인 전입니다.";
    if (r.error === "PIN_RESET") return "비밀번호가 초기화되었습니다. ⚙ 설정에서 새 비밀번호 4자리를 정해 주세요.";
    if (r.error === "NOT_MEMBER") return "선생님 목록에 없는 이름입니다. ⚙ 설정에서 가입 신청해 주세요.";
    if (r.error === "NO_ROOM") return "공유코드가 맞지 않습니다. 관리자 선생님께 받은 코드를 확인해 주세요.";
    return r.error || "알 수 없는 오류가 났습니다.";
  }
  async function callRpc(fn, args) {
    try { return await share.client.rpc(fn, Object.assign({ p_room: ROOM, p_name: MY_NAME }, args)); }
    catch (e) { return { error: e }; }
  }

  /* ---------- 급식: 인증키가 없으면 관리자 선생님이 올린 급식표를 씀 ---------- */
  function applyServerMeals() {
    if (HAS_KEY || !SHARE_ON || !srv.loaded) return;
    const today = ymd(new Date());
    const days = (srv.meals || []).filter((d) => d.date >= today && d.meals && d.meals.length);
    if (days.length) {
      state.mealDays = days;
      state.mealSrc = "server";
    } else if (state.mealSrc !== "keyless") {
      loadKeylessMeal();
    }
  }
  // 공유 급식표가 비어 있으면(방학 등) 인증키 없이 나이스에서 5건까지 가져오기
  let keylessTried = false;
  async function loadKeylessMeal() {
    const code = srv.settings && srv.settings.schoolCode;
    if (keylessTried) return;
    keylessTried = true;
    if (!code) { state.mealDays = state.mealDays || []; state.mealMsg = ""; renderMeal(new Date()); return; }
    try {
      await loadNeisMeal({ code, office: srv.settings.officeCode }, new Date());
      state.mealSrc = "keyless";
    } catch (e) {
      state.mealMsg = "급식 정보를 불러오지 못했습니다.";
    }
    renderMeal(new Date());
  }

  // 관리자 PC: 인증키로 받은 급식표를 공유 서버에 올림 (인증키는 올라가지 않음)
  const MEAL_UP_KEY = "dashboard.shared.mealUpload." + ROOM;
  async function uploadMeals(school) {
    if (!IS_ADMIN_CFG || !isAdmin() || !state.mealDays || !state.mealDays.length || !school) return;
    const body = JSON.stringify(state.mealDays);
    const sig = ymd(new Date()) + "|" + body.length + "|" + body.slice(0, 200) + body.slice(-200);
    try { if (localStorage.getItem(MEAL_UP_KEY) === sig) return; } catch (e) { /* 무시 */ }
    const res = await callRpc("admin_put_meals", {
      p_pin: getPin(), p_apw: getApw(), p_days: state.mealDays,
      p_school: { name: school.name, code: school.code, office: NEIS_CFG.officeCode || "C10" },
    });
    if (shareErrorText(res)) return;
    try { localStorage.setItem(MEAL_UP_KEY, sig); } catch (e) { /* 무시 */ }
    notifyOthers();
  }

  /* ---------- 알림 막대: 승인 대기 · 로그인 문제 · (관리자) 가입 신청 ---------- */
  function updateAdminBar() {
    const bar = $("adminBar");
    if (!bar) return;
    let msg = "", btn = "";
    if (SHARE_ON) {
      const a = share.auth;
      if (a === "PENDING") msg = `가입 신청을 보냈습니다. 관리자 선생님이 승인하면 자동으로 열립니다. ('${MY_NAME}')`;
      else if (a === "NOT_MEMBER") { msg = `'${MY_NAME}' 이름이 선생님 목록에 없습니다. ⚙ 설정에서 다시 가입 신청해 주세요.`; btn = "⚙ 설정"; }
      else if (a === "PIN_WRONG") { msg = "비밀번호가 맞지 않습니다. ⚙ 설정에서 다시 넣어 주세요."; btn = "⚙ 설정"; }
      else if (a === "PIN_RESET") { msg = "관리자 선생님이 비밀번호를 초기화했습니다. ⚙ 설정에서 새 비밀번호 4자리를 정해 주세요."; btn = "⚙ 설정"; }
      else if (a === "nopin") { msg = "공유 자료를 보려면 ⚙ 설정에서 이름과 비밀번호 4자리를 넣어 주세요."; btn = "⚙ 설정"; }
      else if (a) msg = a;
      else if (isAdmin() && srv.pending > 0) { msg = `가입 신청 ${srv.pending}명이 승인을 기다리고 있습니다.`; btn = "확인하기"; }
      else if (srv.loaded && !srv.hasAdminPw && srv.admin === MY_NAME) { msg = "관리자 비밀번호를 정해 주세요. (⚙ 설정 → 관리자용)"; btn = "정하기"; }
    }
    bar.hidden = !msg;
    $("adminMsg").textContent = msg;
    $("adminGo").hidden = !btn;
    $("adminGo").textContent = btn;
  }
  $("adminGo").addEventListener("click", () => openSettings(false, share.auth ? "" : "admin"));

  /* =================================================================
     일정 추가 창
     ================================================================= */
  const dlg = $("eventDialog");
  const whoValue = () => (document.querySelector('input[name="evWho"]:checked') || {}).value || "mine";
  function showMsg(text) {
    $("evMsg").textContent = text || "";
    $("evMsg").hidden = !text;
  }
  function updateShareRow(forcePin) {
    $("evShareRow").hidden = !SHARE_ON;
    $("evWhoSchool").hidden = !isAdmin();
    const sharedRadio = document.querySelector('input[name="evWho"][value="shared"]');
    sharedRadio.disabled = !NAME_OK || !!share.auth;
    if (((!NAME_OK || share.auth) && whoValue() === "shared") || (!isAdmin() && whoValue() === "school")) {
      document.querySelector('input[name="evWho"][value="mine"]').checked = true;
    }
    const who = SHARE_ON ? whoValue() : "mine";
    const needPin = who === "shared" || who === "school";
    $("evPinWrap").hidden = !(forcePin || (needPin && !getPin()));
    $("evHolidayWrap").hidden = who !== "school";
    $("evPin").placeholder = getPin() ? "숫자 4자리" : "처음이면 지금 정하기";
    $("evHint").textContent = !SHARE_ON
      ? '하루짜리 일정은 "끝"을 비워 두세요. 내가 추가한 일정은 이 컴퓨터 브라우저에 저장되고, 달력에 초록색으로 보입니다.'
      : who === "school"
        ? "학교 일정은 모든 선생님 달력에 학교 학사일정으로 보입니다. (관리자만 넣고 지울 수 있어요)"
        : who === "shared"
          ? `공유 일정은 같은 공유코드를 쓰는 모든 선생님 화면에 바로 나타납니다(주황색). '${MY_NAME}' 이름으로 올라가며, 넣은 사람만 지울 수 있어요.`
          : !NAME_OK || share.auth
            ? (share.auth === "PENDING" ? "관리자 승인 뒤에 공유 일정을 올릴 수 있습니다. 지금은 이 컴퓨터에만 저장됩니다."
              : `공유 일정을 올리려면 ⚙ 설정에서 이름과 비밀번호를 넣어 주세요. 지금은 이 컴퓨터에만 저장됩니다.`)
            : "나만 보기 일정은 이 컴퓨터에만 저장되고, 달력에 초록색으로 보입니다.";
  }
  document.querySelectorAll('input[name="evWho"]').forEach((r) => r.addEventListener("change", () => { showMsg(""); updateShareRow(); }));

  function openEventDialog(dateKey) {
    $("evDate").value = dateKey || ymd(new Date());
    $("evEnd").value = "";
    $("evEnd").min = $("evDate").value;
    $("evSkipWk").checked = false;
    $("evHoliday").checked = false;
    $("evTitle").value = "";
    $("evPin").value = "";
    showMsg("");
    updateShareRow();
    renderDialogList();
    if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
    setTimeout(() => $("evTitle").focus(), 0);
  }
  function closeEventDialog() {
    if (typeof dlg.close === "function") dlg.close(); else dlg.removeAttribute("open");
  }

  // 비밀번호: 저장된 것 → 입력 칸. 없으면 입력 칸을 보여 주고 null
  function pinOrAsk(text) {
    const pin = getPin() || $("evPin").value.trim();
    if (/^\d{4}$/.test(pin)) return pin;
    showMsg(text);
    updateShareRow(true);
    $("evPin").focus();
    return null;
  }

  // 공유 일정 지우기 (넣은 사람 또는 관리자) / 학교 일정 지우기 (관리자)
  async function deleteOnServer(kind, id, btn) {
    const pin = pinOrAsk("지우려면 아래 '내 비밀번호' 칸에 숫자 4자리를 넣고 다시 눌러 주세요.");
    if (!pin) return;
    btn.disabled = true;
    const res = await callRpc(kind === "school" ? "admin_delete_school_event" : "delete_event",
      { p_pin: pin, p_id: id, p_apw: isAdmin() ? getApw() : null });
    const err = shareErrorText(res);
    if (err) {
      btn.disabled = false;
      showMsg(err);
      updateShareRow(true);
      return;
    }
    setPin(pin);
    $("evPin").value = "";
    showMsg("");
    if (kind === "school") srv.school = srv.school.filter((x) => x.id !== id);
    else srv.shared = srv.shared.filter((x) => x.id !== id);
    applySchool();
    updateShareRow();
    renderDialogList();
    renderAll(new Date());
    notifyOthers();
    loadShared();
  }

  function delButton(label, onClick) {
    const b = el("button", "ev-del", label);
    b.type = "button";
    b.addEventListener("click", () => onClick(b));
    return b;
  }

  function renderDialogList() {
    const dateKey = $("evDate").value;
    const d = parseDate(dateKey);
    $("evHeading").textContent = d ? `${d.getMonth() + 1}월 ${d.getDate()}일 (${DAYS[d.getDay()]}) 일정` : "일정 추가";
    const ul = $("evList");
    ul.textContent = "";
    const items = mergedEvents().filter((e) => e.date === dateKey);
    if (!items.length) ul.appendChild(el("li", "ev-none", "이 날은 일정이 없습니다."));
    items.forEach((e) => {
      const li = el("li", e.src === "mine" || e.src === "shared" ? e.src : "");
      li.appendChild(el("span", "ev-t", e.title));
      if (e.src === "mine") {
        const orig = myEvents.find((x) => x.id === e.id);
        const span = orig ? spanText(orig) : "";
        li.appendChild(el("span", "ev-src", "나만" + (span ? " · " + span : "")));
        li.appendChild(delButton(span ? "전체 삭제" : "삭제", () => {
          myEvents = myEvents.filter((x) => x.id !== e.id);
          saveMyEvents();
          renderDialogList();
          renderAll(new Date());
        }));
      } else if (e.src === "shared") {
        const orig = srv.shared.find((x) => x.id === e.id);
        const span = orig ? spanText(orig) : "";
        li.appendChild(el("span", "ev-src", `공유 · ${e.author}` + (span ? " · " + span : "")));
        if (NAME_OK && (e.author === MY_NAME || isAdmin())) {
          li.appendChild(delButton(span ? "전체 삭제" : "삭제", (b) => deleteOnServer("shared", e.id, b)));
        }
      } else {
        const fromServer = e.src === "file" && typeof e.id === "string";
        const orig = fromServer ? srv.school.find((x) => x.id === e.id) : null;
        const span = orig ? spanText(orig) : "";
        li.appendChild(el("span", "ev-src", (e.src === "manual" ? "data.js" : "학교") + (span ? " · " + span : "")));
        if (fromServer && isAdmin()) {
          li.appendChild(delButton(span ? "전체 삭제" : "삭제", (b) => deleteOnServer("school", e.id, b)));
        }
      }
      ul.appendChild(li);
    });
  }
  $("evDate").addEventListener("change", () => {
    $("evEnd").min = $("evDate").value;
    if ($("evEnd").value && $("evEnd").value < $("evDate").value) $("evEnd").value = "";
    renderDialogList();
  });
  let sending = false;
  $("evForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sending) return;
    showMsg("");
    const title = $("evTitle").value.trim();
    const date = $("evDate").value;
    if (!title || !parseDate(date)) { $("evTitle").focus(); return; }
    let end = $("evEnd").value;
    if (end && end < date) { alert("끝나는 날이 시작하는 날보다 빠릅니다."); return; }
    if (end && diffDays(parseDate(date), parseDate(end)) > 90) { alert("여러 날 일정은 90일까지 넣을 수 있습니다."); return; }
    const item = { id: uid(), date, title };
    if (end && end > date) { item.end = end; if ($("evSkipWk").checked) item.skipWeekend = true; }
    const who = SHARE_ON ? whoValue() : "mine";

    if (who === "shared" || who === "school") {
      const pin = pinOrAsk(getPin() ? "" : "처음 한 번만 '내 비밀번호'(숫자 4자리)를 정해 주세요. 내 공유 일정을 지울 때 씁니다.");
      if (!pin) return;
      sending = true;
      const btn = $("evForm").querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.textContent = "올리는 중…";
      const args = { p_pin: pin, p_date: date, p_end: item.end || null, p_skip: !!item.skipWeekend, p_title: title };
      if (who === "school") { args.p_holiday = $("evHoliday").checked; args.p_apw = getApw(); }
      const res = await callRpc(who === "school" ? "admin_add_school_event" : "add_event", args);
      sending = false;
      btn.disabled = false;
      btn.textContent = "추가";
      const err = shareErrorText(res);
      if (err) { showMsg(err); updateShareRow(true); return; }
      setPin(pin);
      $("evPin").value = "";
      const row = { id: res.data.id, date, end: item.end, skipWeekend: !!item.skipWeekend, title };
      if (who === "school") { row.holiday = $("evHoliday").checked; srv.school.push(row); applySchool(); }
      else { row.author = MY_NAME; srv.shared.push(row); }
      notifyOthers();
      loadShared();
    } else {
      myEvents.push(item);
      saveMyEvents();
    }
    $("evEnd").value = "";
    $("evSkipWk").checked = false;
    $("evHoliday").checked = false;
    $("evTitle").value = "";
    updateShareRow();
    renderDialogList();
    renderAll(new Date());
    $("evTitle").focus();
  });
  $("evClose").addEventListener("click", closeEventDialog);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) closeEventDialog(); });   // 바깥 누르면 닫기
  $("addEventBtn").addEventListener("click", () => openEventDialog(ymd(new Date())));

  function saveTasks(list) {
    try { localStorage.setItem(TASK_KEY, JSON.stringify(list)); } catch (e) { /* 무시 */ }
  }
  let tasks = loadTasks();

  function renderTasks(now) {
    const ul = $("tasks");
    ul.textContent = "";
    const info = (t) => {
      const d = parseDate(t.due);
      return d ? { d, gap: diffDays(now, d) } : null;
    };
    const sorted = tasks.slice().sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      const da = info(a), db = info(b);
      if (da && db) return da.gap - db.gap;
      if (da) return -1;
      if (db) return 1;
      return a.id - b.id;
    });

    if (!sorted.length) ul.appendChild(el("li", "empty-msg", "등록된 업무가 없습니다. 위 칸에 입력해 보세요."));

    sorted.forEach((t) => {
      const di = info(t);
      const cls = [];
      if (t.done) cls.push("done");
      else if (di && di.gap < 0) cls.push("over");
      else if (di && di.gap <= 3) cls.push("soon");
      const li = el("li", cls.join(" "));

      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = !!t.done;
      cb.id = "task-" + t.id;
      cb.addEventListener("change", () => {
        t.done = cb.checked;
        saveTasks(tasks);
        renderTasks(new Date());
      });
      li.appendChild(cb);

      const text = el("label", "tk-text", t.text);
      text.htmlFor = cb.id;
      li.appendChild(text);

      if (di) {
        let label;
        if (t.done) label = md(di.d);
        else if (di.gap < 0) label = `${md(di.d)} · ${-di.gap}일 지남`;
        else if (di.gap === 0) label = "오늘 마감";
        else if (di.gap === 1) label = "내일 마감";
        else label = `${md(di.d)} · D-${di.gap}`;
        li.appendChild(el("span", "tk-due", label));
      }

      const del = el("button", "tk-del", "×");
      del.type = "button";
      del.title = "삭제";
      del.addEventListener("click", () => {
        if (!t.done && !confirm(`'${t.text}' 업무를 삭제할까요?`)) return;
        tasks = tasks.filter((x) => x.id !== t.id);
        saveTasks(tasks);
        renderTasks(new Date());
      });
      li.appendChild(del);
      ul.appendChild(li);
    });

    const left = tasks.filter((t) => !t.done).length;
    const urgent = tasks.filter((t) => {
      const di = info(t);
      return !t.done && di && di.gap <= 3;
    }).length;
    $("tasksNote").textContent = `남은 업무 ${left}개` + (urgent ? ` · 마감 임박 ${urgent}개` : "");
  }

  $("taskForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("taskText").value.trim();
    if (!text) { $("taskText").focus(); return; }
    tasks.push({ id: uid(), text, due: $("taskDue").value || "", done: false });
    saveTasks(tasks);
    $("taskText").value = "";
    $("taskDue").value = "";
    renderTasks(new Date());
    $("taskText").focus();
  });

  /* =================================================================
     나이스(NEIS) 연동
     ================================================================= */
  const NEIS_BASE = "https://open.neis.go.kr/hub/";
  const CACHE_KEY = "dashboard.neis.cache.v1";

  async function neisGet(service, params) {
    const q = new URLSearchParams(Object.assign({
      KEY: String(NEIS_CFG.apiKey || "").trim(),
      Type: "json",
      pSize: "1000",
      ATPT_OFCDC_SC_CODE: NEIS_CFG.officeCode || "C10",
    }, params));
    let all = [];
    for (let page = 1; page <= 10; page++) {
      q.set("pIndex", String(page));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      let res;
      try {
        res = await fetch(NEIS_BASE + service + "?" + q.toString(), { signal: ctrl.signal });
      } catch (e) {
        throw new Error(e.name === "AbortError"
          ? "나이스 서버가 10초 안에 응답하지 않았습니다"
          : "나이스 서버에 접속하지 못했습니다 (인터넷 연결 또는 학교망 차단 확인)");
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) throw new Error("서버 응답 " + res.status);
      const data = await res.json();
      if (data.RESULT) {
        if (data.RESULT.CODE === "INFO-200") return all;          // 자료 없음
        throw new Error(friendlyNeisError(data.RESULT));
      }
      const block = data[service];
      if (!block || !block[0] || !block[0].head) throw new Error("응답 형식이 예상과 다릅니다");
      const head = block[0].head;
      const total = (head[0] && head[0].list_total_count) || 0;
      const result = head[1] && head[1].RESULT;
      if (result && result.CODE !== "INFO-000") throw new Error(friendlyNeisError(result));
      const rows = (block[1] && block[1].row) || [];
      // 같은 페이지가 되풀이되면 멈춤 (인증키 없는 예시 모드 대비)
      if (page > 1 && rows.length && JSON.stringify(rows[0]) === JSON.stringify(all[0])) return all;
      all = all.concat(rows);
      if (all.length >= total || rows.length === 0) return all;
    }
    return all;
  }

  function friendlyNeisError(r) {
    const code = r.CODE || "";
    if (code === "ERROR-290") return WEB ? "인증키가 맞지 않습니다. ⚙ 설정 → 관리자용의 나이스 인증키를 확인하세요" : "인증키가 맞지 않습니다. data.js의 apiKey에 발급받은 키를 정확히 붙여 넣었는지 확인하세요";
    if (code === "ERROR-337") return "오늘 나이스 조회 한도를 넘었습니다. 내일 다시 됩니다";
    return (r.MESSAGE || code) + (code ? ` (${code})` : "");
  }

  function cacheRead() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch (e) { return {}; }
  }
  function cacheWrite(c) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) { /* 무시 */ }
  }
  // 한 번 받은 자료는 잠시 저장해 두고, 인터넷이 끊기면 저장된 자료를 씁니다.
  async function cached(key, maxAgeMin, loader) {
    const c = cacheRead();
    const hit = c[key];
    if (hit && Date.now() - hit.t < maxAgeMin * 60000) return { data: hit.data, from: "cache" };
    try {
      const data = await loader();
      const fresh = cacheRead();
      Object.keys(fresh).forEach((k) => { if (Date.now() - fresh[k].t > 14 * 86400000) delete fresh[k]; });
      fresh[key] = { t: Date.now(), data };
      cacheWrite(fresh);
      return { data, from: "live" };
    } catch (e) {
      if (hit) return { data: hit.data, from: "stale", error: e };
      throw e;
    }
  }

  async function findSchool() {
    const nm = String(USER.schoolName || SCHOOL.name || (srv.settings && srv.settings.schoolName) || "").trim();
    const code = NEIS_CFG.schoolCode || (!USER.schoolName && srv.settings && srv.settings.schoolCode) || "";
    if (!code && !nm) throw new Error("학교 이름이 없습니다. ⚙ 설정 → 관리자용에서 학교 이름을 적어 주세요");
    const params = code ? { SD_SCHUL_CODE: code } : { SCHUL_NM: nm };
    const key = "school:" + (NEIS_CFG.officeCode || "C10") + ":" + (code || nm);
    const { data } = await cached(key, 60 * 24 * 7, async () => {
      const rows = await neisGet("schoolInfo", params);
      if (!rows.length) throw new Error("NOT_FOUND");   // 못 찾은 결과는 저장하지 않음
      return rows;
    }).catch((e) => { if (e.message === "NOT_FOUND") return { data: [] }; throw e; });
    if (!data.length) throw new Error(`'${nm}' 학교를 부산 지역에서 찾지 못했습니다. 학교 이름을 나이스에 등록된 정식 이름으로 적어 주세요`);
    let row = code ? data[0] : data.find((r) => r.SCHUL_NM === nm);
    if (!row && data.length === 1) row = data[0];
    if (!row) throw new Error(`'${nm}'(으)로 여러 학교가 찾아졌습니다: ${data.slice(0, 5).map((r) => r.SCHUL_NM).join(", ")} … 정확한 이름을 적어 주세요`);
    return { code: row.SD_SCHUL_CODE, kind: row.SCHUL_KND_SC_NM || "", name: row.SCHUL_NM };
  }


  async function loadNeisEvents(school, now) {
    const from = ymdNeis(calendarStart(now)), to = ymdNeis(addDays(now, 200));
    const r = await cached(`events:${school.code}:${from}`, 180, () =>
      neisGet("SchoolSchedule", { SD_SCHUL_CODE: school.code, AA_FROM_YMD: from, AA_TO_YMD: to }));
    state.neisEvents = r.data
      .map((x) => {
        const d = parseDate(x.AA_YMD);
        return d ? { date: ymd(d), title: String(x.EVENT_NM || "").trim(), holiday: x.SBTR_DD_SC_NM === "휴업일" || x.SBTR_DD_SC_NM === "공휴일" } : null;
      })
      .filter((x) => x && x.title);
    return r.from;
  }

  function setNeisMsg(text, bad) {
    const box = $("neisState");
    box.textContent = text;
    box.classList.toggle("bad", !!bad);
  }

  async function loadNeis() {
    if (!HAS_KEY) {
      // 인증키가 없으면 급식은 공유 서버(관리자 선생님이 올린 급식표)에서 받습니다
      setNeisMsg(SHARE_ON ? "학교 자료: 공유 서버" : WEB ? "" : "나이스 인증키 없음 · data.js에 적은 내용을 보여 주는 중");
      return;
    }
    setNeisMsg("나이스에서 불러오는 중…");
    const now = new Date();
    const parts = [];
    let failed = false;
    let school;
    try {
      school = await findSchool();
    } catch (e) {
      setNeisMsg(`나이스 연결 실패: ${e.message}` + (WEB ? "" : " · data.js 내용 표시 중"), true);
      state.mealMsg = "나이스에 연결하지 못해 급식을 불러오지 못했습니다.";
      renderMeal(new Date());
      return;
    }
    try {
      const f = await loadNeisEvents(school, now);
      const from = ymd(calendarStart(now)), to = ymd(addDays(calendarStart(now), 13));
      const n = state.neisEvents.filter((e) => e.date >= from && e.date <= to && !isHidden(e.title)).length;
      parts.push(FILE_EVENTS.length ? "학사일정: 학교 자료 사용" : `학사일정 ✓(2주 ${n}건)` + (f === "stale" ? "(저장본)" : ""));
    } catch (e) {
      failed = true;
      parts.push(`학사일정 ✗(${e.message})`);
    }
    if (SCHOOL.showMeal !== false) {
      try {
        const f = await loadNeisMeal(school, now);
        state.school = school;
        uploadMeals(school);   // 관리자 PC면 급식표를 공유 서버에 올림
        parts.push("급식 ✓" + (f === "stale" ? "(저장본)" : ""));
      } catch (e) {
        failed = true;
        state.mealMsg = "급식 정보를 불러오지 못했습니다.";
        parts.push(`급식 ✗(${e.message})`);
      }
    }
    const t = new Date();
    setNeisMsg(`나이스 ${school.name} · ${parts.join(" · ")} · ${pad(t.getHours())}:${pad(t.getMinutes())} 확인`, failed);
    renderAll(new Date());
  }

  /* =================================================================
     화면 그리기 · 매초 갱신
     ================================================================= */
  function renderAll(now) {
    renderTimetable(now);
    renderHeader(now);
    renderCalendar(now);
    renderDdays(now);
    renderMeal(now);
    renderTasks(now);
  }

  const started = new Date();
  let lastMinuteKey = "";
  const startDay = ymd(started);

  function tick() {
    const now = new Date();
    if (ymd(now) !== startDay) { location.reload(); return; }   // 날짜가 바뀌면 새로고침
    renderHeader(now);
    const minuteKey = `${now.getHours()}:${now.getMinutes()}`;
    if (minuteKey !== lastMinuteKey) {
      lastMinuteKey = minuteKey;
      renderTimetable(now);
    }
  }

  renderShortcuts();
  if (!HAS_KEY && srv.loaded) {   // 지난번 받은 공유 급식표를 먼저 보여 줌
    const t = ymd(started);
    const d = (srv.meals || []).filter((x) => x.date >= t);
    if (d.length) state.mealDays = d;
  }
  updateAdminBar();
  renderAll(started);
  lastMinuteKey = `${started.getHours()}:${started.getMinutes()}`;
  setInterval(tick, 1000);
  loadNeis();
  setInterval(loadNeis, 3 * 60 * 60 * 1000);   // 3시간마다 나이스 다시 확인
  startShare();   // 공유 일정 연결

  /* ---------- ⚙ 설정 창 ---------- */
  const setDlg = $("setDialog");
  const SET_READY = NAME_OK && SHARE_ON && !!getPin();
  const MAX_LINKS = 8, MAX_DDAYS = 4;
  function setMsg(t) { $("setMsg").textContent = t || ""; $("setMsg").hidden = !t; }

  function linkRow(name, url) {
    const row = el("div", "set-item");
    const n = el("input"); n.type = "text"; n.className = "si-name"; n.placeholder = "버튼 이름"; n.maxLength = 12; n.value = name || "";
    const u = el("input"); u.type = "url"; u.className = "si-url"; u.placeholder = "https://..."; u.value = url || "";
    const x = el("button", "si-del", "×"); x.type = "button"; x.title = "지우기";
    x.addEventListener("click", () => { row.remove(); updateAddButtons(); });
    row.append(n, u, x);
    return row;
  }
  function ddayRow(d) {
    const row = el("div", "set-item");
    const n = el("input"); n.type = "text"; n.className = "si-name"; n.placeholder = "이름 (예: 겨울방학)"; n.maxLength = 12; n.value = d.title || "";
    const t = el("input"); t.type = "date"; t.className = "si-date"; t.value = d.date || "";
    const x = el("button", "si-del", "×"); x.type = "button"; x.title = "지우기";
    x.addEventListener("click", () => { row.remove(); updateAddButtons(); });
    if (d.findInNeis) row.dataset.find = d.findInNeis;   // 학교 일정에서 날짜를 자동으로 찾는 항목
    row.dataset.orig = d.title || "";
    row.append(n, t, x);
    return row;
  }
  function updateAddButtons() {
    $("setAddLink").hidden = $("setLinks").children.length >= MAX_LINKS;
    $("setAddDday").hidden = $("setDdays").children.length >= MAX_DDAYS;
  }
  $("setAddLink").addEventListener("click", () => { $("setLinks").appendChild(linkRow("", "")); updateAddButtons(); $("setLinks").lastChild.querySelector("input").focus(); });
  $("setAddDday").addEventListener("click", () => { $("setDdays").appendChild(ddayRow({})); updateAddButtons(); $("setDdays").lastChild.querySelector("input").focus(); });

  function openSettings(first, focus) {
    $("setName").value = USER.name || (NAME_OK ? MY_NAME : "");
    $("setCode").value = USER.code || ROOM || "";
    $("setPin").value = getPin();
    $("setLinks").textContent = "";
    (MY.shortcuts || []).forEach((x) => $("setLinks").appendChild(linkRow(x.name, x.url)));
    $("setDdays").textContent = "";
    // D-day: 지금 화면에 보이는 날짜(학교 일정에서 찾은 날짜 포함)로 채움
    const today = ymd(new Date());
    (SCHOOL.ddays || []).forEach((x) => {
      let date = x.date || "";
      if (x.findInNeis) {
        const hit = mergedEvents().concat(state.neisEvents || []).find((e) => e.date >= today && e.title.includes(x.findInNeis));
        if (hit) date = hit.date;
      }
      $("setDdays").appendChild(ddayRow({ title: x.title, date, findInNeis: x.findInNeis }));
    });
    updateAddButtons();
    $("setMeal").checked = SCHOOL.showMeal !== false;
    $("setAllergy").checked = !!SCHOOL.showAllergy;
    $("setSchool").value = USER.schoolName || "";
    $("setKey").value = USER.apiKey || "";
    $("setAdmin").checked = !!USER.admin;
    $("setNewRoom").value = "";
    $("setNewApw").value = "";
    $("setApw").value = "";
    // 관리자용: 승인된 선생님에게만 보이고, 관리자 비밀번호를 넣어야 열림
    $("setAdminBox").hidden = !SET_READY || !!share.auth;
    $("setAdminBox").open = focus === "admin" || (!first && isAdmin());
    showAdminPart();
    ["setLinksBox", "setDdaysBox", "setViewBox"].forEach((id) => { $(id).open = !first; });
    $("setIntro").textContent = first
      ? "처음 한 번만 적으면 이 컴퓨터가 기억합니다. 이름은 학교 시간표에 적힌 그대로 적어 주세요."
      : "바꾼 뒤 [저장]을 누르면 화면에 바로 반영됩니다. (이 컴퓨터에만 저장)";
    $("setClose").hidden = !!first;
    delete $("setForm").dataset.warned;
    setMsg("");
    if (typeof setDlg.showModal === "function") setDlg.showModal(); else setDlg.setAttribute("open", "");
    setTimeout(() => {
      if (focus === "admin") { $("setAdminBox").scrollIntoView({ block: "start" }); if (!isAdmin()) $("setApw").focus(); }
      else if (first || !$("setName").value) $("setName").focus();
    }, 0);
  }
  function closeSettings() { if (typeof setDlg.close === "function") setDlg.close(); else setDlg.removeAttribute("open"); }
  $("setClose").addEventListener("click", closeSettings);
  setDlg.addEventListener("cancel", (e) => { if (!SET_READY) e.preventDefault(); });   // 처음 설정은 Esc로 닫지 않음

  $("setForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("setName").value.trim();
    const code = $("setCode").value.trim();
    if (!name || name.length > 20) { setMsg("이름을 적어 주세요."); $("setName").focus(); return; }
    if (code.length < 8) { setMsg("공유코드를 정확히 적어 주세요. (관리자 선생님께 받은 코드)"); $("setCode").focus(); return; }

    // 바로가기 · D-day 정리
    const shortcuts = [];
    for (const row of $("setLinks").children) {
      const n = row.querySelector(".si-name").value.trim(), u = row.querySelector(".si-url").value.trim();
      if (!n && !u) continue;
      if (!n) { setMsg("바로가기 버튼 이름을 적어 주세요."); $("setLinksBox").open = true; row.querySelector(".si-name").focus(); return; }
      if (u && !/^https?:\/\//i.test(u)) { setMsg(`'${n}' 주소는 https:// 로 시작해야 합니다.`); $("setLinksBox").open = true; row.querySelector(".si-url").focus(); return; }
      shortcuts.push({ name: n, url: u });
    }
    const ddays = [];
    for (const row of $("setDdays").children) {
      const n = row.querySelector(".si-name").value.trim(), d = row.querySelector(".si-date").value;
      if (!n && !d) continue;
      if (!n || !parseDate(d)) { setMsg("D-day는 이름과 날짜를 모두 적어 주세요."); $("setDdaysBox").open = true; return; }
      const item = { title: n, date: d };
      if (row.dataset.find && row.dataset.orig === n) item.findInNeis = row.dataset.find;
      ddays.push(item);
    }

    // 이름·공유코드·비밀번호가 바뀌었을 때만 서버에서 확인 (처음 보는 이름이면 가입 신청)
    const pin = $("setPin").value.trim();
    if (!/^\d{4}$/.test(pin)) { setMsg("내 비밀번호는 숫자 4자리입니다. 처음이면 지금 정하는 번호가 비밀번호가 됩니다."); $("setPin").focus(); return; }
    const changed = !(SET_READY && code === ROOM && name === MY_NAME && pin === getPin());
    let applied = false;
    if (changed) {
      const base = SH_BASE;
      if (!base || typeof supabase === "undefined") { setMsg("공유 서버 설정을 찾지 못했습니다."); return; }
      $("setSave").disabled = true;
      $("setSave").textContent = "확인 중…";
      let res;
      try {
        const c = supabase.createClient(String(base.url).trim(), String(base.key).trim(), { auth: { persistSession: false, autoRefreshToken: false } });
        res = await c.rpc("login", { p_room: code, p_name: name, p_pin: pin, p_force: !!$("setForm").dataset.warned });
      } catch (err) { res = { error: err }; }
      $("setSave").disabled = false;
      $("setSave").textContent = "저장";
      if (res.error) { setMsg("공유 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요."); return; }
      const d = res.data || {};
      if (!d.ok) {
        if (d.error === "NO_ROOM") { setMsg("이 공유코드로 등록된 학교가 없습니다. 코드를 다시 확인해 주세요."); $("setCode").focus(); return; }
        if (d.error === "NOT_IN_TT") {
          $("setForm").dataset.warned = "1";
          setMsg(`시간표에서 '${name}' 이름을 찾지 못했습니다. 시간표에 적힌 이름과 똑같은지(띄어쓰기 포함) 확인해 주세요.\n이대로 가입 신청하려면 [저장]을 한 번 더 누르세요.`);
          return;
        }
        if (d.error === "PIN_WRONG") {
          setMsg(`'${name}' 이름은 이미 가입되어 있고, 비밀번호가 다릅니다.\n비밀번호를 잊었다면 관리자 선생님께 초기화를 부탁하세요.`);
          $("setPin").focus();
          return;
        }
        setMsg(d.error || "알 수 없는 오류가 났습니다.");
        return;
      }
      applied = d.new && d.status === "pending";
    }

    const next = { name, code, shortcuts, ddays, showMeal: $("setMeal").checked, showAllergy: $("setAllergy").checked };
    const school = $("setSchool").value.trim(), key = $("setKey").value.trim();
    if (school) next.schoolName = school;
    if (key) next.apiKey = key;
    if ($("setAdmin").checked) next.admin = true;
    try {
      localStorage.setItem("dashboard.shared.pin." + code + "." + name, pin);
      if (applied) localStorage.setItem("dashboard.shared.applied." + code + "." + name, "1");
      localStorage.setItem(SET_KEY, JSON.stringify(next));
    } catch (err) { setMsg("이 브라우저에 저장하지 못했습니다."); return; }
    if (applied) alert("가입 신청을 보냈습니다.\n관리자 선생님이 승인하면 학사일정·시간표가 자동으로 보입니다.");
    location.reload();
  });

  /* ---------- 관리자용 (관리자 비밀번호로 열기) ---------- */
  function showAdminPart() {
    const open = isAdmin();
    $("setAdmLock").hidden = open;
    $("setAdmBody").hidden = !open;
    if (open) { loadMembers(); return; }
    $("setAdmNote").textContent = !srv.hasAdminPw
      ? (srv.admin && srv.admin !== MY_NAME
        ? `관리자 비밀번호는 ${srv.admin} 선생님이 처음 정합니다.`
        : "처음이면 지금 적는 비밀번호(6글자 이상)가 관리자 비밀번호가 됩니다. 잊지 않게 따로 적어 두세요.")
      : "관리자 비밀번호를 넣으면 열립니다.";
    $("setApwGo").textContent = srv.hasAdminPw ? "열기" : "정하고 열기";
  }
  async function unlockAdmin() {
    const v = $("setApw").value;
    if (!v) { $("setApw").focus(); return; }
    $("setApwGo").disabled = true;
    const res = await callRpc("admin_unlock", { p_pin: getPin(), p_apw: v });
    $("setApwGo").disabled = false;
    const err = shareErrorText(res);
    if (err) { setMsg(err); $("setApw").select(); return; }
    setApw(v);
    $("setApw").value = "";
    srv.isAdmin = true;
    srv.hasAdminPw = true;
    setMsg("");
    showAdminPart();
    scheduleShared();
  }
  $("setApwGo").addEventListener("click", unlockAdmin);
  $("setApw").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); unlockAdmin(); } });

  async function loadMembers() {
    const box = $("setMembers");
    const res = await callRpc("admin_members", { p_pin: getPin(), p_apw: getApw() });
    const err = shareErrorText(res);
    box.textContent = "";
    if (err) { box.appendChild(el("div", "set-note", err)); if (!getApw()) showAdminPart(); return; }
    const list = res.data.members || [];
    const waiting = list.filter((m) => !m.approved).length;
    $("setMemCount").textContent = `· ${list.length - waiting}명` + (waiting ? ` · 승인 대기 ${waiting}명` : "");
    $("setApproveTt").hidden = !list.some((m) => !m.approved && m.inTt);
    $("setRejectAll").hidden = !waiting;
    list.forEach((m) => {
      const row = el("div", "set-member" + (m.approved ? "" : " wait"));
      row.appendChild(el("span", "sm-name", m.name));
      const tags = [];
      if (!m.approved) tags.push(["대기 · " + m.at, "wait"]);
      if (m.admin) tags.push(["관리자", "adm"]);
      if (!m.inTt) tags.push(["시간표에 없음", "warn"]);
      if (m.locked) tags.push(["잠김", "warn"]);
      if (m.reset) tags.push(["비밀번호 초기화됨", ""]);
      const tg = el("span", "sm-tags");
      tags.forEach(([t, c]) => tg.appendChild(el("span", "sm-tag " + c, t)));
      row.appendChild(tg);
      const act = (label, cls, action, ask) => {
        const b = el("button", cls, label);
        b.type = "button";
        b.addEventListener("click", () => memberAction(m.name, action, ask, b));
        row.appendChild(b);
      };
      if (!m.approved) {
        act("승인", "sm-btn ok", "approve");
        act("거절", "sm-btn", "reject", `${m.name} 선생님의 가입 신청을 거절할까요?`);
      } else if (m.name !== MY_NAME) {
        act("비번 초기화", "sm-btn", "reset", `${m.name} 선생님 비밀번호를 초기화할까요?\n선생님이 다음에 넣는 4자리가 새 비밀번호가 됩니다. 바로 알려 드리세요.`);
        act("내보내기", "sm-btn bad", "reject", `${m.name} 선생님을 목록에서 뺄까요?\n다시 쓰려면 가입 신청부터 다시 해야 합니다. (올린 공유 일정은 남습니다)`);
      }
      box.appendChild(row);
    });
  }
  async function memberAction(target, action, ask, btn) {
    if (ask && !confirm(ask)) return;
    if (btn) btn.disabled = true;
    const res = await callRpc("admin_member", { p_pin: getPin(), p_apw: getApw(), p_target: target, p_action: action });
    const err = shareErrorText(res);
    if (err) { setMsg(err); if (btn) btn.disabled = false; return; }
    setMsg("");
    notifyOthers();   // 승인된 선생님 화면이 바로 열리도록
    loadMembers();
    scheduleShared();
  }
  $("setApproveTt").addEventListener("click", (e) => memberAction("", "approve_tt", "", e.currentTarget));
  $("setRejectAll").addEventListener("click", (e) => memberAction("", "reject_pending", "승인 대기 중인 신청을 모두 거절할까요?", e.currentTarget));
  $("setDoApw").addEventListener("click", async () => {
    const v = $("setNewApw").value;
    if (v.length < 6) { setMsg("관리자 비밀번호는 6글자 이상으로 정해 주세요."); $("setNewApw").focus(); return; }
    if (!confirm("관리자 비밀번호를 바꿀까요?\n다른 기기에서 열어 둔 관리자용은 새 비밀번호로 다시 열어야 합니다.")) return;
    const res = await callRpc("admin_set_password", { p_pin: getPin(), p_apw: getApw(), p_new: v });
    const err = shareErrorText(res);
    if (err) { setMsg(err); return; }
    setApw(v);
    $("setNewApw").value = "";
    setMsg("");
    alert("관리자 비밀번호를 바꿨습니다.");
  });
  $("setLock").addEventListener("click", () => {
    if (!confirm("이 기기에서 관리자용을 닫을까요?\n다시 열려면 관리자 비밀번호를 넣어야 합니다.")) return;
    setApw("");
    location.reload();
  });

  // 관리자: 공유코드 바꾸기
  function randomRoom() {
    const abc = "abcdefghijkmnpqrstuvwxyz23456789";   // 헷갈리는 글자(l, o, 0, 1) 뺌
    const buf = new Uint32Array(20);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    const ch = Array.from(buf, (x) => abc[x % abc.length]).join("");
    return ch.match(/.{5}/g).join("-");
  }
  $("setGenRoom").addEventListener("click", () => { $("setNewRoom").value = randomRoom(); setMsg(""); });
  $("setDoRoom").addEventListener("click", async () => {
    const n = $("setNewRoom").value.trim();
    if (!/^[A-Za-z0-9_-]{8,60}$/.test(n)) { setMsg("새 공유코드는 영문·숫자·-·_ 로 8글자 이상이어야 합니다. [자동 만들기]를 눌러도 됩니다."); $("setNewRoom").focus(); return; }
    if (n === ROOM) { setMsg("지금 쓰는 코드와 같습니다."); return; }
    if (!isAdmin()) { setMsg("먼저 관리자 비밀번호로 관리자용을 열어 주세요."); return; }
    if (!confirm(`공유코드를 바꿀까요?\n\n새 코드: ${n}\n\n바꾸면 다른 선생님 화면에는 "공유코드가 바뀌었습니다" 안내가 뜨고,\n모두 ⚙ 설정에서 새 코드를 다시 넣어야 합니다.`)) return;
    $("setDoRoom").disabled = true;
    const res = await callRpc("admin_change_room", { p_pin: getPin(), p_apw: getApw(), p_new: n });
    $("setDoRoom").disabled = false;
    const err = shareErrorText(res);
    if (err) { setMsg(err); return; }
    try {
      localStorage.setItem("dashboard.shared.pin." + n + "." + MY_NAME, getPin());
      localStorage.setItem("dashboard.shared.apw." + n + "." + MY_NAME, getApw());
      localStorage.setItem(SET_KEY, JSON.stringify(Object.assign({}, USER, { name: MY_NAME, code: n })));
    } catch (e2) { /* 무시 */ }
    notifyOthers();   // 다른 화면이 바로 다시 불러와 "코드 바뀜" 안내를 띄우도록
    alert(`공유코드가 바뀌었습니다.\n\n새 공유코드: ${n}\n\n선생님들께 새 코드를 알려 주세요. (이 컴퓨터는 새 코드로 바꿔 두었습니다)`);
    location.reload();
  });
  ["setName", "setCode", "setPin"].forEach((id) => $(id).addEventListener("input", () => { delete $("setForm").dataset.warned; }));
  // 웹 주소로 열었는데 이름이나 공유코드가 없으면 설정 창부터
  if (!SET_READY && typeof SERVER !== "undefined") openSettings(true);

  /* ---------- data.js 오류 안내 ---------- */
  function showDataError() {
    const err = window.__dataError;
    const box = document.createElement("div");
    box.className = "data-error";
    const inner = document.createElement("div");
    const h = document.createElement("h1");
    h.textContent = "data.js에 오류가 있어요";
    const p = document.createElement("p");
    p.textContent = err && err.line
      ? `data.js의 ${err.line}번째 줄 근처를 확인해 주세요. 큰따옴표(")가 짝이 맞는지, 줄 끝 쉼표(,)가 빠지지 않았는지 보면 대부분 해결됩니다.`
      : "data.js 파일을 읽지 못했습니다. 방금 고친 부분의 큰따옴표(\")와 쉼표(,)를 확인하거나, data.js가 index.html과 같은 폴더에 있는지 확인해 주세요.";
    inner.append(h, p);
    box.appendChild(inner);
    document.body.appendChild(box);
  }
})();
