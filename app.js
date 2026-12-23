import {
  TRACKS, REQUIRED_COURSES, CORE_COURSES,
  SPECIALTY_COURSES, COMMON_COURSES, REMEDIAL_COURSES, RULES,
  NEW_COURSES, SCHEDULE, TERM,
} from "./data.js?v=21";
import { exportInfographic } from "./export.js?v=21";
import { initReviews, openCourse, ratingText } from "./reviews-ui.js?v=21";
import { initCloud, queueSync, isSignedIn } from "./cloud.js?v=21";

// ── State ─────────────────────────────────────────────────────
let state = {
  track: null,
  required:  new Set(),
  core:      new Set(),
  specialty: new Set(),
  common:    new Set(),
  remedial:  new Set(),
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
    ethicsDone:    d?.ethicsDone    === true,
    seminarDone:   d?.seminarDone   === true,
    certSubmitted: d?.certSubmitted === true,
  };
}

function hasProgress() {
  return !!state.track || state.ethicsDone || state.seminarDone || state.certSubmitted ||
    ["required", "core", "specialty", "common", "remedial"].some(k => state[k].size);
}

// 以指定進度取代目前畫面（雲端載入、登出、重置）
function replaceState(d) {
  setState(d);
  saveLocal();
  buildDOM();
  render();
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
    { label: "必修",              done: reqCredits, need: RULES.requiredCredits, unit: "學分" },
    { label: "核心",              done: coreCount,  need: RULES.coreMin,         unit: "門" },
    { label: `${trackName}專業`,  done: specCount,  need: RULES.specialtyMin,    unit: "門" },
    { label: "其他選修",          done: freeCount,  need: freeNeed,              unit: "門",
      note: "共同科目、他組專業，以及超過門檻的核心和本組專業" },
  ].map(r => ({ ...r, gap: Math.max(0, r.need - r.done) }));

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
  const headline = missing.length
    ? `還差：${missing.map(r => `${r.label} ${r.gap} ${r.unit}`).join("、")}`
    : oralLeft ? `學分已修滿，口試前還有 ${oralLeft} 項` : "畢業條件全部達成";

  return { track, rows, oral, totalDone, totalNeed, pct, headline,
    creditsComplete: !missing.length, complete: !missing.length && !oralLeft };
}

// ── 課程項目：左側方框勾選已修，點課名開啟課程卡 ────────────
function courseItem({ id, name, checked, attrs, badges = "" }) {
  const rating = ratingText(name);
  return `
    <div class="course-item course-split ${checked ? "is-done" : ""}" data-id="${id}">
      <label class="course-check">
        <input type="checkbox" id="${id}" ${attrs} aria-label="已修 ${name}" ${checked ? "checked" : ""}>
        <span class="check-icon"></span>
      </label>
      <button type="button" class="course-open" data-course="${name}" aria-haspopup="dialog">
        <span class="course-name">${name}</span>
        <span class="course-rating" data-rating="${name}">${rating}</span>
        ${badges}
        ${SCHEDULE[name] ? `<span class="term-badge">${TERM}</span>` : ""}
        <span class="course-arrow" aria-hidden="true">›</span>
      </button>
    </div>`;
}

// ── Build Course Section ──────────────────────────────────────
function buildCourseSection(category, courses, stateSet, idPrefix) {
  return courses.map(name => courseItem({
    id: `${idPrefix}_${name}`,
    name,
    checked: stateSet.has(name),
    attrs: `data-cat="${category}" data-name="${name}"`,
    badges: NEW_COURSES.has(name) ? `<span class="new-badge">NEW</span>` : "",
  })).join("");
}

// 補修科目沒有評價，整列都可勾選
function buildRemedialSection() {
  return REMEDIAL_COURSES.map(name => `
    <label class="course-item ${state.remedial.has(name) ? "is-done" : ""}">
      <input type="checkbox" data-cat="remedial" data-name="${name}" ${state.remedial.has(name) ? "checked" : ""}>
      <span class="check-icon"></span>
      <span class="course-name">${name}</span>
    </label>`).join("");
}

function buildRequiredSection() {
  return REQUIRED_COURSES.map(c => courseItem({
    id: `req_${c.id}`,
    name: c.name,
    checked: state.required.has(c.id),
    attrs: `data-cat="required" data-cid="${c.id}"`,
    badges: `<span class="credit-badge">${c.credits} 學分</span>`,
  })).join("");
}

// ── Main Render ───────────────────────────────────────────────
function render() {
  const r = analyze();

  // ── Track selector
  document.querySelectorAll(".track-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.track === state.track);
    btn.setAttribute("aria-pressed", String(btn.dataset.track === state.track));
  });
  document.getElementById("track-card").classList.toggle("track-unset", !state.track);
  document.getElementById("track-hint").textContent = state.track
    ? `專業科目以${state.track}組計算，至少 ${RULES.specialtyMin} 門`
    : "請先選擇組別，才能正確計算專業科目";

  // ── 畢業進度
  document.getElementById("pg-done").textContent = r.totalDone;
  document.getElementById("pg-need").textContent = `/ ${r.totalNeed} 學分`;
  document.getElementById("pg-fill").style.width = r.pct + "%";
  document.getElementById("pg-card").classList.toggle("is-complete", r.creditsComplete);
  document.getElementById("pg-headline").textContent = r.headline;
  document.getElementById("pg-rows").innerHTML = r.rows.map(x => `
    <li class="${x.gap ? "is-missing" : ""}">
      <span class="pg-mark" aria-hidden="true">${x.gap ? "○" : "✓"}</span>
      <span class="pg-label">${x.label}${x.note ? `<small>${x.note}</small>` : ""}</span>
      <span class="pg-count">${x.done} / ${x.need} ${x.unit}</span>
    </li>`).join("");
  document.getElementById("pg-oral").innerHTML = r.oral.map(x => `
    <li class="${x.done ? "is-done" : ""}">
      <span aria-hidden="true">${x.done ? "✓" : "○"}</span> ${x.label}<span class="sr-only">${x.done ? "已完成" : "未完成"}</span>
    </li>`).join("");

  // ── Oral conditions
  document.getElementById("cb-ethics").checked  = state.ethicsDone;
  document.getElementById("cb-seminar").checked = state.seminarDone;
  document.getElementById("cb-cert").checked    = state.certSubmitted;

  // ── Course checkboxes (style only, DOM already exists)
  document.querySelectorAll(".course-item input[type=checkbox]").forEach(cb => {
    cb.closest(".course-item").classList.toggle("is-done", cb.checked);
  });

  // ── Specialty group counters（每次 render 同步更新，避免計數顯示停滯）
  Object.entries(SPECIALTY_COURSES).forEach(([t, courses]) => {
    const badge = document.querySelector(`.spec-group[data-track="${t}"] .spec-count`);
    if (!badge) return;
    const done = courses.filter(c => state.specialty.has(c)).length;
    badge.textContent = `${done} / ${courses.length}`;
    badge.classList.toggle("spec-count-has", done > 0);
  });
}

// ── Event delegation ──────────────────────────────────────────
function onCourseChange(e) {
  const cb = e.target;
  if (cb.type !== "checkbox") return;
  const cat  = cb.dataset.cat;
  const name = cb.dataset.name;
  const cid  = cb.dataset.cid;

  if (cat === "required") {
    cb.checked ? state.required.add(cid) : state.required.delete(cid);
  } else if (cat === "core") {
    cb.checked ? state.core.add(name) : state.core.delete(name);
  } else if (cat === "specialty") {
    cb.checked ? state.specialty.add(name) : state.specialty.delete(name);
  } else if (cat === "common") {
    cb.checked ? state.common.add(name) : state.common.delete(name);
  } else if (cat === "remedial") {
    cb.checked ? state.remedial.add(name) : state.remedial.delete(name);
  } else if (cat === "ethics") {
    state.ethicsDone = cb.checked;
  } else if (cat === "seminar") {
    state.seminarDone = cb.checked;
  } else if (cat === "cert") {
    state.certSubmitted = cb.checked;
  }
  saveState();
  render();
}

// ── Build static DOM ──────────────────────────────────────────
function buildDOM() {
  // Required
  document.getElementById("list-required").innerHTML = buildRequiredSection();

  // Core
  document.getElementById("list-core").innerHTML =
    buildCourseSection("core", CORE_COURSES, state.core, "core");

  // Specialty (per track, or blank)
  renderSpecialty();

  // Common
  document.getElementById("list-common").innerHTML =
    buildCourseSection("common", COMMON_COURSES, state.common, "common");

  // Remedial
  document.getElementById("list-remedial").innerHTML =
    buildRemedialSection();
}

function renderSpecialty() {
  const track = state.track;
  const list  = document.getElementById("list-specialty");
  const note  = document.getElementById("specialty-note");

  if (track) {
    note.textContent = `您的組別：${track}組（需至少 ${RULES.specialtyMin} 門）　其他組別科目亦可選修計入總學分`;
    note.className = "pane-note";
  } else {
    note.innerHTML = `⚠️ 請先在上方選擇您的<strong>組別</strong>，系統才能正確標示畢業門檻`;
    note.className = "pane-note pane-note-warn";
  }

  list.innerHTML = Object.entries(SPECIALTY_COURSES).map(([t, courses]) => {
    const isMyTrack = t === track;
    const doneCount = courses.filter(c => state.specialty.has(c)).length;
    return `
      <div class="spec-group ${isMyTrack ? "spec-my-track" : ""}" data-track="${t}">
        <div class="spec-group-header">
          <span class="spec-group-title">${t}組</span>
          ${isMyTrack ? `<span class="spec-my-badge">您的組別　需 ${RULES.specialtyMin} 門</span>` : ""}
          <span class="spec-count ${doneCount > 0 ? "spec-count-has" : ""}">${doneCount} / ${courses.length}</span>
        </div>
        <div class="course-list">
          ${buildCourseSection("specialty", courses, state.specialty, "spec")}
        </div>
      </div>`;
  }).join("");
}

// ── Track buttons ─────────────────────────────────────────────
function initTrackButtons() {
  document.getElementById("track-selector").addEventListener("click", e => {
    const btn = e.target.closest(".track-btn");
    if (!btn) return;
    state.track = btn.dataset.track;
    saveState();
    renderSpecialty();
    render();
  });
}

// ── Tabs ──────────────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById("pane-" + btn.dataset.tab).classList.add("active");
    });
  });
}

// ── Export ────────────────────────────────────────────────────
function initExport() {
  document.getElementById("btn-export").addEventListener("click", () => {
    exportInfographic(state, analyze);
  });
}

// ── Reset ─────────────────────────────────────────────────────
function initReset() {
  document.getElementById("btn-reset").addEventListener("click", () => {
    if (!confirm(isSignedIn() ? "確定要清除所有進度？雲端存檔也會一起清空。" : "確定要清除所有進度？")) return;
    replaceState(null);
    queueSync();
  });
}

// ── Init ──────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  // 把 header 高度存成 CSS 變數，供 sticky sidebar 使用
  const hdr = document.querySelector(".site-header");
  const setHeaderH = () =>
    document.documentElement.style.setProperty("--header-h", hdr.offsetHeight + "px");
  setHeaderH();
  new ResizeObserver(setHeaderH).observe(hdr);

  loadState();
  buildDOM();
  initTrackButtons();
  initTabs();
  initExport();
  initReset();

  document.addEventListener("change", onCourseChange);
  document.addEventListener("click", e => {
    const btn = e.target.closest(".course-open");
    if (btn) openCourse(btn.dataset.course);
  });
  render();
  initReviews();
  initCloud({
    getData: serializeState,
    applyData: replaceState,
    clearData: () => replaceState(null),
    hasProgress,
  });
});
