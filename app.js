import {
  TRACKS, REQUIRED_COURSES, CORE_COURSES,
  SPECIALTY_COURSES, COMMON_COURSES, REMEDIAL_COURSES, RULES,
  NEW_COURSES, SCHEDULE, TERM, DATES, courseTeachers,
  termEnded, clashes, hasKnownTime,
} from "./data.js?v=27";
import { exportInfographic } from "./export.js?v=27";
import { initReviews, openCourse, ratingText, renderReviews } from "./reviews-ui.js?v=27";
import { initCloud, queueSync, isSignedIn } from "./cloud.js?v=27";
import { API_BASE } from "./api-base.js?v=27";

// ── State ─────────────────────────────────────────────────────
let state = {
  track: null,
  required:  new Set(),
  core:      new Set(),
  specialty: new Set(),
  common:    new Set(),
  remedial:  new Set(),
  wish:      new Set(),   // 想修清單，存成「學期:課名」
  ethicsDone:    false,
  seminarDone:   false,
  certSubmitted: false,
};

const STORAGE_KEY = "emba_graduation_progress";

function serializeState() {
  return {
    track: state.track,
    required:  [...state.required],
    core:      [...state.core],
    specialty: [...state.specialty],
    common:    [...state.common],
    remedial:  [...state.remedial],
    wish:      [...state.wish],
    ethicsDone:    state.ethicsDone,
    seminarDone:   state.seminarDone,
    certSubmitted: state.certSubmitted,
  };
}

function saveLocal() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeState()));
}

// 使用者操作造成的變更：存本機，並排程上傳雲端
function saveState() {
  saveLocal();
  queueSync();
}

function setState(d) {
  const set = v => new Set(Array.isArray(v) ? v : []);
  state = {
    track: TRACKS.includes(d?.track) ? d.track : null,
    required:  set(d?.required),
    core:      set(d?.core),
    specialty: set(d?.specialty),
    common:    set(d?.common),
    remedial:  set(d?.remedial),
    wish:      set(d?.wish),
    ethicsDone:    d?.ethicsDone    === true,
    seminarDone:   d?.seminarDone   === true,
    certSubmitted: d?.certSubmitted === true,
  };
}

function hasProgress() {
  return !!state.track || state.ethicsDone || state.seminarDone || state.certSubmitted ||
    ["required", "core", "specialty", "common", "remedial", "wish"].some(k => state[k].size);
}

// 以指定進度取代目前畫面（雲端載入、登出、重置）
function replaceState(d) {
  setState(d);
  saveLocal();
  renderCourses();
  render();
  renderReviews();
}

function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    setState(JSON.parse(raw));
  } catch {}
}

// ── Analysis ──────────────────────────────────────────────────
// 門檻依據：114 學年度聯招群畢業條件明細表（見 data.js 的 RULES）
function analyze() {
  const track = state.track;
  const trackName = track ? `${track}組` : "本組";

  const reqCredits = REQUIRED_COURSES
    .filter(c => state.required.has(c.id))
    .reduce((s, c) => s + c.credits, 0);

  const coreCount = state.core.size;
  const specCount = (SPECIALTY_COURSES[track] || []).filter(c => state.specialty.has(c)).length;

  // 其他選修：共同 + 他組專業 + 超過門檻的核心與本組專業，補滿 12 門所需的其餘門數
  const freeNeed  = RULES.electiveCourses - RULES.coreMin - RULES.specialtyMin;
  const freeCount = Math.min(freeNeed,
    state.common.size + (state.specialty.size - specCount)
    + Math.max(0, coreCount - RULES.coreMin) + Math.max(0, specCount - RULES.specialtyMin));

  const rows = [
    { tab: "required",  label: "必修",              done: reqCredits, need: RULES.requiredCredits, unit: "學分" },
    { tab: "core",      label: "核心",              done: coreCount,  need: RULES.coreMin,         unit: "門" },
    { tab: "specialty", label: `${trackName}專業`,  done: specCount,  need: RULES.specialtyMin,    unit: "門" },
    { tab: "common",    label: "其他選修",          done: freeCount,  need: freeNeed,              unit: "門",
      note: "共同科目、他組專業，以及超過門檻的核心和本組專業" },
  ].map(r => ({ ...r, gap: Math.max(0, r.need - r.done), courses: takenNames(r.tab) }));

  const oral = [
    { label: "學術倫理",   done: state.ethicsDone },
    { label: "論文研討會", done: state.seminarDone },
    { label: "修課證明",   done: state.certSubmitted },
  ];

  const electiveCount = coreCount + state.specialty.size + state.common.size;
  const totalDone = reqCredits + electiveCount * RULES.creditPerElective;
  const totalNeed = RULES.requiredCredits + RULES.electiveCredits;

  // 進度條只計入真正抵到門檻的學分，還有缺項時不會顯示全滿
  const gapCredits = rows.reduce((s, r) => s + r.gap * (r.unit === "門" ? RULES.creditPerElective : 1), 0);
  const pct = Math.round((totalNeed - gapCredits) / totalNeed * 100);

  const missing  = rows.filter(r => r.gap);
  const oralLeft = oral.filter(o => !o.done).length;
  const gapText = missing.map(r => `${r.label} ${r.gap} ${r.unit}`).join("、");
  const headline = missing.length
    ? `還差：${gapText}`
    : oralLeft ? `學分已修滿，口試前還有 ${oralLeft} 項` : "畢業條件全部達成";

  // 頁面大標：只差一項時直接寫出那一項，其餘先寫總學分
  const title = missing.length === 1
    ? { main: `還差 ${missing[0].gap} ${missing[0].unit}`, detail: missing[0].label }
    : missing.length ? { main: `還差 ${gapCredits} 學分`, detail: gapText }
    : oralLeft ? { main: "學分已修滿", detail: `口試前還有 ${oralLeft} 項` }
    : { main: "可以畢業了", detail: "畢業條件全部達成" };

  return { track, rows, oral, totalDone, totalNeed, pct, headline, title, missing, oralLeft,
    creditsComplete: !missing.length, complete: !missing.length && !oralLeft };
}

// ── 課程資料 ──────────────────────────────────────────────────
const TABS = [
  { id: "required",  label: "必修" },
  { id: "core",      label: "核心" },
  { id: "specialty", label: "專業" },
  { id: "common",    label: "共同" },
];

// 展開成單一清單：{ tab, key, name, track, credits }；key 是存進進度的值
const COURSES = [
  ...REQUIRED_COURSES.map(c => ({ tab: "required", key: c.id, name: c.name, credits: c.credits })),
  ...CORE_COURSES.map(name => ({ tab: "core", key: name, name })),
  ...Object.entries(SPECIALTY_COURSES).flatMap(([track, names]) =>
    names.map(name => ({ tab: "specialty", key: name, name, track }))),
  ...COMMON_COURSES.map(name => ({ tab: "common", key: name, name })),
];

const isDone = c => state[c.tab].has(c.key);

function scheduleText(name) {
  const rows = SCHEDULE[name];
  if (!rows) return "";
  const times = [...new Set(rows.map(r => r.time))].join("、");
  const sections = rows.map(r => r.section).filter(Boolean).join("、");
  return sections ? `${times}（${sections}）` : times;
}

// 匯出圖用：各條件底下已修的課；他組專業歸在「其他選修」並註明組別
function takenNames(tab) {
  const taken = COURSES.filter(isDone);
  if (tab === "specialty") return taken.filter(c => c.tab === tab && c.track === state.track).map(c => c.name);
  if (tab === "common") {
    return taken.filter(c => c.tab === tab || (c.tab === "specialty" && c.track !== state.track))
      .map(c => c.track ? `${c.name}（${c.track}）` : c.name);
  }
  return taken.filter(c => c.tab === tab).map(c => c.name);
}

// ── 想修清單 ──────────────────────────────────────────────────
const wishKey    = name => `${TERM}:${name}`;
const isWished   = name => state.wish.has(wishKey(name));
const canWish    = c => !!c && !!SCHEDULE[c.name] && !isDone(c) && !c.name.startsWith("碩士論文");
const wishedList = () => COURSES.filter(c => canWish(c) && isWished(c.name));

function toggleWish(name) {
  const key = wishKey(name);
  state.wish.has(key) ? state.wish.delete(key) : state.wish.add(key);
  saveState();
  render();
  document.querySelectorAll("[data-wish]").forEach(b =>
    b.setAttribute("aria-pressed", String(isWished(b.dataset.wish))));
}

// 假設想修的課都修完，再算一次進度
function analyzeAfter(courses) {
  const current = state;
  state = Object.fromEntries(Object.entries(state).map(([k, v]) => [k, v instanceof Set ? new Set(v) : v]));
  courses.forEach(c => state[c.tab].add(c.key));
  const result = analyze();
  state = current;
  return result;
}

// 超過畢業學分才提示超修；論文大家都要修，還沒勾選也先算進去
function overloadHtml(after) {
  const thesisLeft = REQUIRED_COURSES
    .filter(c => c.name.startsWith("碩士論文") && !state.required.has(c.id))
    .reduce((n, c) => n + c.credits, 0);
  const total = after.totalDone + thesisLeft;
  if (total <= after.totalNeed) return "";
  return `
      <div class="wish-over">
        <b>含論文共 ${total} 學分，超過畢業所需的 ${after.totalNeed} 學分</b>
        <p>超修要填「F3-03 碩專班、碩士班學生互選課申請單」，請下載當學期的版本，期限內交到 E 辦和課務組。每學年截止日不同，請看當學期公告。</p>
        <a href="https://oaa.nchu.edu.tw/zh-tw/course-form" target="_blank" rel="noopener">課務組表格下載</a>
        <p>已修滿畢業學分後再加修本系課程，每學分 1,490 元，但不計入畢業學分。</p>
      </div>`;
}

function wishHtml() {
  const list = wishedList();
  if (!list.length) return "";
  const after   = analyzeAfter(list);
  const pairs   = list.flatMap((a, i) => list.slice(i + 1).filter(b => clashes(a.name, b.name)).map(b => [a.name, b.name]));
  const unknown = list.filter(c => !hasKnownTime(c.name)).map(c => c.name);
  const credits = list.reduce((n, c) => n + (c.credits ?? RULES.creditPerElective), 0);
  const cap     = TERM.endsWith("-1") ? RULES.termCap1 : RULES.termCap2;
  return `
    <section class="wish">
      <h3><span>${TERM} 想修</span><span>${list.length} 門，${credits} 學分</span></h3>
      <ul>${list.map(c => `
        <li class="${pairs.flat().includes(c.name) ? "is-clash" : ""}">
          <button type="button" class="wish-open" data-course="${c.name}" aria-haspopup="dialog"><b>${c.name}</b><small>${scheduleText(c.name)}</small></button>
          <button type="button" class="icon-btn" data-unwish="${c.name}" aria-label="從想修移除 ${c.name}">✕</button>
        </li>`).join("")}</ul>
      ${pairs.map(([a, b]) => `<p class="wish-warn">衝堂：${a}、${b}</p>`).join("")}
      ${credits > cap ? `<p class="wish-warn">超過這學期 ${cap} 學分的上限</p>` : ""}
      ${unknown.length ? `<p class="wish-note">時間未定，無法檢查衝堂：${unknown.join("、")}</p>` : ""}
      <p class="wish-after">修完這些：<b>${after.missing.length ? after.headline : "學分修滿"}</b></p>
      ${overloadHtml(after)}
    </section>`;
}

// ── 選課日期 ──────────────────────────────────────────────────
const showDate = d => dateFmt.format(d).replace("） ", "）");
const taipei  = s => new Date(`${s}:00+08:00`);
const dateFmt = new Intl.DateTimeFormat("zh-TW",
  { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });

function datesHtml(now = new Date()) {
  if (termEnded(now)) return `<p class="notice">${TERM} 已經結束，新學期的課表還沒更新。</p>`;
  const list = DATES.filter(d => taipei(d.end) > now).sort((a, b) => a.start.localeCompare(b.start));
  if (!list.length) return "";
  const upcoming = list.some(d => taipei(d.start) > now);
  return `
    <section class="dates">
      <h3><span>${TERM} 選課日期</span>
        ${upcoming ? `<a class="dates-add" href="${API_BASE}/api/calendar.ics">加入行事曆</a>` : ""}</h3>
      <ul>${list.map(d => {
        const open = taipei(d.start) <= now;
        return `<li><b>${d.label}${open ? "（進行中）" : ""}</b>
          <span>${open ? "" : `${showDate(taipei(d.start))} 開始<br>`}${showDate(taipei(d.end))} 截止</span></li>`;
      }).join("")}</ul>
    </section>`;
}

// ── 課程清單 ──────────────────────────────────────────────────
const ui = { tab: "required", query: "", open: false, todo: false, expanded: new Set() };

function courseRow(c) {
  const time = scheduleText(c.name);
  return `
    <li class="course-row">
      <label class="course-check">
        <input type="checkbox" data-tab="${c.tab}" data-key="${c.key}" aria-label="已修 ${c.name}" ${isDone(c) ? "checked" : ""}>
      </label>
      <button type="button" class="course-open" data-course="${c.name}" aria-haspopup="dialog">
        <span class="course-name">${c.name}${NEW_COURSES.has(c.name) ? ` <span class="new-badge">新課</span>` : ""}</span>
        <span class="course-meta">
          <span>${time || `${TERM} 沒有開課`}</span>
          ${c.credits ? `<span>${c.credits} 學分</span>` : ""}
          <span class="course-rating" data-rating="${c.name}">${ratingText(c.name)}</span>
        </span>
      </button>
      ${canWish(c) ? `<button type="button" class="wish-btn" data-wish="${c.name}" aria-pressed="${isWished(c.name)}" aria-label="想修 ${c.name}">想修</button>` : ""}
    </li>`;
}

function groupHtml({ title, note = "", courses }) {
  return `
    <section class="group">
      <h3 class="group-head"><span>${title}</span><span>${note}</span></h3>
      <ul>${courses.map(courseRow).join("")}</ul>
    </section>`;
}

const countText = courses => {
  const n = courses.filter(isDone).length;
  return n ? `已修 ${n} 門` : "";
};

function specialtyHtml(match) {
  const groups = Object.keys(SPECIALTY_COURSES).map(track => ({
    track, all: COURSES.filter(c => c.track === track),
  }));
  const mine   = groups.find(g => g.track === state.track);
  const others = groups.filter(g => g !== mine)
    .map(g => ({ ...g, shown: g.all.filter(match) })).filter(g => g.shown.length);
  const mineShown = mine?.all.filter(match) ?? [];

  return `
    ${mine ? (mineShown.length
      ? groupHtml({ title: `${mine.track}組`, note: `<span data-count="mine"></span>`, courses: mineShown })
      : `<p class="empty">${mine.track}組沒有符合篩選的課</p>`)
      : `<button type="button" class="pick-track" data-pick-track>先選擇你的組別，才能計算專業科目</button>`}
    ${others.length ? `
      <section class="group">
        <h3 class="group-head group-head-sub"><span>${mine ? "他組專業（算其他選修）" : "各組專業"}</span></h3>
        ${others.map(g => `
          <details data-track="${g.track}" ${ui.expanded.has(g.track) ? "open" : ""}>
            <summary><span>${g.track}組</span><span data-count="${g.track}"></span></summary>
            <ul>${g.shown.map(courseRow).join("")}</ul>
          </details>`).join("")}
      </section>` : ""}`;
}

function simpleRow(cat, name, label, checked) {
  return `
    <li class="course-row"><label class="simple-check">
      <input type="checkbox" data-tab="${cat}" data-key="${name}" ${checked ? "checked" : ""}><span>${label}</span>
    </label></li>`;
}

// 口試前三項：說明依 114 學年度聯招群畢業條件明細表
const ORAL_GUIDE = [
  { key: "ethicsDone", label: "學術倫理教育",
    text: "上線修完研究生課程並通過總測驗，下載 6 小時修課證明。申請論文口試前要拿到。",
    links: [["以「必修學生」登入", "https://ethics-s.moe.edu.tw/login/s/?l=0"], ["查詢自己的身分", "https://ethics.moe.edu.tw/notice/"]] },
  { key: "seminarDone", label: "論文研討會",
    text: "口試前要參加，發表論文大綱和前三章。時間由班上統一安排，不能出席要另外申請書面審查。",
    links: [["EMBA 最新公告", "https://www.emba.nchu.edu.tw/"], ["修業要點", "https://www.emba.nchu.edu.tw/document-detail/0/20/"]] },
  { key: "certSubmitted", label: "繳交「修課證明」",
    text: "依班辦公告的格式和期限繳交。口試要在考試日至少 20 天前提出申請，請提早準備。",
    links: [["寄信問班辦", "mailto:emba@nchu.edu.tw"], ["畢業條件明細表", "https://www.emba.nchu.edu.tw/document/graduation/"]] },
];

function miscHtml() {
  return `
    <section class="group">
      <h3 class="group-head"><span>申請口試前要完成</span></h3>
      <ul>${ORAL_GUIDE.map(g => `
        <li class="oral-item">
          <label class="simple-check"><input type="checkbox" data-tab="flag" data-key="${g.key}" ${state[g.key] ? "checked" : ""}><b>${g.label}</b></label>
          <div class="oral-guide"><p>${g.text}</p>
            <p>${g.links.map(([t, u]) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`).join("")}</p></div>
        </li>`).join("")}</ul>
    </section>
    <section class="group">
      <h3 class="group-head group-head-sub"><span>補修科目（被要求才需要，不計入畢業學分）</span></h3>
      <ul>${REMEDIAL_COURSES.map(n => simpleRow("remedial", n, n, state.remedial.has(n))).join("")}</ul>
    </section>`;
}

function renderCourses() {
  const q = ui.query.toLowerCase();
  const match = c => (!ui.open || SCHEDULE[c.name]) && (!ui.todo || !isDone(c));
  let html;
  if (q) {
    // 搜尋時跨類別
    html = TABS.map(t => {
      const courses = COURSES.filter(c => c.tab === t.id && match(c) &&
        `${c.name} ${courseTeachers(c.name)}`.toLowerCase().includes(q));
      return courses.length ? groupHtml({ title: t.label, courses }) : "";
    }).join("");
  } else if (ui.tab === "misc")      html = miscHtml();
  else if (ui.tab === "specialty")   html = specialtyHtml(match);
  else {
    const courses = COURSES.filter(c => c.tab === ui.tab && match(c));
    const title = { required: "必修", core: "核心", common: "共同科目" }[ui.tab];
    html = courses.length ? groupHtml({ title, note: `<span data-count="tab"></span>`, courses }) : "";
  }
  document.getElementById("course-list").innerHTML = html || `<p class="empty">沒有符合的課</p>`;
  document.getElementById("course-tabs").hidden    = !!q;
  document.getElementById("course-filters").hidden = !q && ui.tab === "misc";
  document.querySelector(".course-help").hidden    = !q && ui.tab === "misc";
  document.querySelectorAll(".tab-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === ui.tab);
    b.setAttribute("aria-pressed", String(b.dataset.tab === ui.tab));
  });
  document.querySelector("[data-filter=open]").textContent = `${TERM} 有開`;
  document.querySelectorAll(".chip").forEach(b =>
    b.setAttribute("aria-pressed", String(ui[b.dataset.filter])));
  updateCounts();
}

// 勾選後只更新數字，不重排清單，避免剛勾的課突然消失
function updateCounts() {
  const rows = analyze().rows;
  document.querySelectorAll("[data-count]").forEach(el => {
    const k = el.dataset.count;
    const row = k === "mine" ? rows[2] : k === "tab" && ui.tab !== "common" ? rows.find(r => r.tab === ui.tab) : null;
    el.textContent = row ? `${row.done} / ${row.need} ${row.unit}`
      : countText(COURSES.filter(c => k === "tab" ? c.tab === "common" : c.track === k));
    el.classList.toggle("is-missing", !!row?.gap);
  });
}

function goCourses(tab, filters = {}) {
  Object.assign(ui, { tab, query: "", open: false, todo: false }, filters);
  document.getElementById("course-search").value = "";
  renderCourses();
  location.hash = "courses";
  if (isDesktop()) document.querySelector(".view-courses").scrollIntoView({ block: "nearest" });
}

// ── 進度 ──────────────────────────────────────────────────────
const SUGGEST_LIMIT = 4;

function suggestHtml(r) {
  if (!r.missing.length || termEnded()) return "";
  const pools = r.missing.map(m => ({
    ...m,
    courses: COURSES.filter(c => c.tab === m.tab && SCHEDULE[c.name] && !isDone(c)
      && (c.tab !== "specialty" || c.track === state.track)),
  })).filter(p => p.courses.length);
  if (!pools.length) return `<p class="suggest-none">${TERM} 沒有開你還缺的課。</p>`;

  // 各缺項輪流取課，避免全被第一類佔滿
  const picked = [];
  for (let i = 0; picked.length < SUGGEST_LIMIT && pools.some(p => p.courses[i]); i++) {
    pools.forEach(p => p.courses[i] && picked.length < SUGGEST_LIMIT && picked.push({ ...p.courses[i], label: p.label }));
  }
  const total = pools.reduce((n, p) => n + p.courses.length, 0);
  return `
    <section class="suggest">
      <h3>${TERM} 有開、你還沒修的</h3>
      <ul>${picked.map(c => `
        <li><button type="button" class="suggest-item" data-course="${c.name}" aria-haspopup="dialog">
          <span><b>${c.name}</b><small>${pools.length > 1 ? `${c.label}，` : ""}${scheduleText(c.name)}，${SCHEDULE[c.name].map(x => x.teachers).join("／")}</small></span>
          <span aria-hidden="true">›</span>
        </button></li>`).join("")}</ul>
      ${total > picked.length ? `<button type="button" class="suggest-more" data-more="${pools[0].tab}">看全部 ${total} 門</button>` : ""}
    </section>`;
}

function render() {
  const r = analyze();
  const $ = id => document.getElementById(id);

  $("track-pill-text").textContent = state.track ? `${state.track}組` : "選擇組別";
  $("btn-track").classList.toggle("is-unset", !state.track);
  $("track-options").innerHTML = TRACKS.map(t => `
    <button type="button" data-track="${t}" aria-pressed="${t === state.track}">${t}組</button>`).join("");

  $("pg-card").classList.toggle("is-complete", r.creditsComplete);
  $("pg-headline").textContent = r.title.main;
  $("pg-detail").textContent   = r.title.detail;
  $("pg-detail").classList.toggle("is-long", r.title.detail.length > 10);
  $("pg-done").textContent = r.totalDone;
  $("pg-need").textContent = `/ ${r.totalNeed} 學分`;
  $("pg-pct").textContent  = `${r.pct}%`;
  $("pg-fill").style.width = `${r.pct}%`;
  $("pg-suggest").innerHTML = datesHtml() + wishHtml() + suggestHtml(r);

  const row = (tab, ok, label, note, count) => `
    <li><button type="button" data-goto="${tab}" class="${ok ? "" : "is-missing"}">
      <span class="pg-mark" aria-hidden="true">${ok ? "✓" : "○"}</span>
      <span class="pg-label">${label}${note ? `<small>${note}</small>` : ""}</span>
      <span class="pg-count">${count}</span>
    </button></li>`;
  $("pg-rows").innerHTML =
    r.rows.map(x => row(x.tab, !x.gap, x.label, x.note, `${x.done} / ${x.need} ${x.unit}`)).join("") +
    row("misc", !r.oralLeft, "口試前",
      r.oral.map(o => `${o.done ? "✓ " : ""}${o.label}`).join("、"),
      r.oralLeft ? `還有 ${r.oralLeft} 項` : "已完成");
  updateCounts();
}

// ── 對話框 ────────────────────────────────────────────────────
const dialog = id => document.getElementById(id);

function initDialogs() {
  document.querySelectorAll("dialog").forEach(d => d.addEventListener("click", e => {
    if (e.target === d || e.target.closest("[data-close]")) d.close();   // 點背景或關閉鈕
  }));
  dialog("btn-track").addEventListener("click", () => dialog("track-dialog").showModal());
  dialog("btn-menu").addEventListener("click", () => dialog("menu-dialog").showModal());
  for (const id of ["btn-sync", "track-load", "menu-acct"]) {
    dialog(id).addEventListener("click", () => {
      dialog("menu-dialog").close();
      dialog("acct-card").showModal();
    });
  }
  dialog("track-options").addEventListener("click", e => {
    const btn = e.target.closest("[data-track]");
    if (!btn) return;
    state.track = btn.dataset.track;
    saveState();
    renderCourses();
    render();
    dialog("track-dialog").close();
  });
  dialog("btn-export").addEventListener("click", () => {
    dialog("menu-dialog").close();
    exportInfographic(state, analyze);
  });
  dialog("btn-reset").addEventListener("click", () => {
    if (!confirm(isSignedIn() ? "確定要清除所有進度？雲端存檔也會一起清空。" : "確定要清除所有進度？")) return;
    dialog("menu-dialog").close();
    replaceState(null);
    queueSync();
  });
}

// ── 分頁（網址 #progress / #courses / #reviews，可用返回鍵）──
const isDesktop = () => matchMedia("(min-width: 901px)").matches;

function showView() {
  const id   = location.hash.slice(1);
  const view = ["progress", "courses", "reviews"].includes(id) ? id : "progress";
  if (document.body.dataset.view !== view && !(isDesktop() && view !== "reviews" && document.body.dataset.view !== "reviews")) {
    scrollTo(0, 0);
  }
  document.body.dataset.view = view;
  document.querySelectorAll("[data-nav]").forEach(a =>
    a.dataset.nav === view ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
}

// ── 事件 ──────────────────────────────────────────────────────
function onCheck(e) {
  const { tab, key } = e.target.dataset;
  if (e.target.type !== "checkbox" || !tab) return;
  if (tab === "flag") state[key] = e.target.checked;
  else e.target.checked ? state[tab].add(key) : state[tab].delete(key);
  saveState();
  render();
  renderReviews();
}

function onClick(e) {
  const hit = sel => e.target.closest(sel);
  let el;
  if ((el = hit("[data-course]")) && el.matches(".course-open, .suggest-item, .rv-open, .wish-open")) openCourse(el.dataset.course, { write: "write" in el.dataset });
  else if ((el = hit("[data-wish]")))   toggleWish(el.dataset.wish);
  else if ((el = hit("[data-unwish]"))) toggleWish(el.dataset.unwish);
  else if ((el = hit("[data-goto]"))) goCourses(el.dataset.goto);
  else if ((el = hit("[data-more]"))) goCourses(el.dataset.more, { open: true, todo: true });
  else if (hit("[data-pick-track]"))  dialog("track-dialog").showModal();
  else if ((el = hit(".tab-btn")))    { ui.tab = el.dataset.tab; renderCourses(); }
  else if ((el = hit(".chip")))       { ui[el.dataset.filter] = !ui[el.dataset.filter]; renderCourses(); }
}

// ── Init ──────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  loadState();
  initDialogs();
  renderCourses();
  render();
  showView();

  addEventListener("hashchange", showView);
  document.addEventListener("change", onCheck);
  document.addEventListener("click", onClick);
  document.getElementById("course-search").addEventListener("input", e => {
    ui.query = e.target.value.trim();
    renderCourses();
  });
  document.getElementById("course-list").addEventListener("toggle", e => {
    const t = e.target.dataset?.track;
    if (t) e.target.open ? ui.expanded.add(t) : ui.expanded.delete(t);
  }, true);

  initReviews({
    wishState: name => {
      const c = COURSES.find(x => x.name === name);
      return canWish(c) ? isWished(name) : null;
    },
    getTaken: () => COURSES.filter(c => isDone(c) && !c.name.startsWith("碩士論文")).map(c => c.name),
  });
  initCloud({
    getData: serializeState,
    applyData: replaceState,
    clearData: () => replaceState(null),
    hasProgress,
    onSignedIn: () => {
      dialog("acct-card").close();
      if (state.track) dialog("track-dialog").close();
    },
  });
  // 第一次使用先問組別；已登入的裝置等雲端進度載入，不打斷
  if (!state.track && !isSignedIn()) dialog("track-dialog").showModal();
});
