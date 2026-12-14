'use strict';
/* =====================================================================
   Study – Lernplan, Timer, Wiederholungen
   ===================================================================== */

/* ---------- Hilfsfunktionen ---------- */
const $ = (s) => document.querySelector(s);
const now = () => Date.now();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = { state: 'study.state.v1', timer: 'study.timer.v1', auth: 'study.auth.v1', local: 'study.local.v1' };
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const CFG = window.STUDY_CONFIG || {};
const COLORS = ['#3b5bdb', '#e8590c', '#2f9e44', '#ae3ec9', '#1098ad', '#d6336c', '#f59f00', '#495057'];
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const KIND = { lecture: 'Vorlesung', exercise: 'Übung', review: 'Wiederholung', exam: 'Prüfung', custom: 'Eigener Block' };
const RATING = { easy: 'leicht', medium: 'mittel', hard: 'schwer' };
const DEFAULT_CHECKLIST = [
  'Handy außer Reichweite (anderer Raum oder Tasche)',
  'Mac/iPad auf „Nicht stören“ bzw. Fokus-Modus',
  'Wasser steht bereit',
  'Unterlagen und Aufgaben liegen bereit',
  'Ich weiß, was ich in dieser Einheit schaffen will'
];

const pad = (n) => String(n).padStart(2, '0');
const dkey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
const parseD = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseD(k); d.setDate(d.getDate() + n); return dkey(d); };
const todayK = () => dkey(new Date());
const mondayK = (k) => { const d = parseD(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dkey(d); };
const weekDays = (mon) => [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(mon, i));
const daysBetween = (a, b) => Math.round((parseD(b) - parseD(a)) / 864e5);
const kw = (k) => { const t = parseD(k); t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7)); const w1 = new Date(t.getFullYear(), 0, 4); return 1 + Math.round(((t - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7); };
const fmtDate = (k, o = { weekday: 'short', day: 'numeric', month: 'numeric' }) => parseD(k).toLocaleDateString('de-DE', o);
const fmtMin = (m) => { m = Math.round(m); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`; };
const fmtClock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };

function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------- Daten ---------- */
const emptyState = () => ({
  settings: {
    focus: 45, brk: 5,
    capacity: { 0: 60, 1: 180, 2: 180, 3: 180, 4: 180, 5: 150, 6: 120 }, // Minuten pro Wochentag (0 = So)
    remindAt: '16:00', closeAt: '21:00', checklist: DEFAULT_CHECKLIST.slice(), updatedAt: 0
  },
  subjects: [], topics: [], blocks: [], sessions: [], days: {}, weeks: {}
});
let state = normalize(load(KEY.state));
function normalize(s) {
  const e = emptyState(); s = Object.assign(e, s || {});
  s.settings = Object.assign(emptyState().settings, s.settings || {});
  ['subjects', 'topics', 'blocks', 'sessions'].forEach((k) => { if (!Array.isArray(s[k])) s[k] = []; });
  ['days', 'weeks'].forEach((k) => { if (!s[k] || typeof s[k] !== 'object') s[k] = {}; });
  return s;
}
let local = Object.assign({ wake: true, sound: true, tab: 'today', rebalancedOn: '' }, load(KEY.local) || {});
const saveLocal = () => save(KEY.local, local);

function commit(opts = {}) { save(KEY.state, state); render(); if (!opts.noSync) scheduleSync(); scheduleDailyReminders(); }
const alive = (x) => x && !x.deleted;
const touch = (x) => { x.updatedAt = now(); return x; };
const subjects = () => state.subjects.filter(alive).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
const subjectById = (id) => state.subjects.find((s) => s.id === id && !s.deleted);
const topicById = (id) => state.topics.find((t) => t.id === id && !t.deleted);
const topicsOf = (sid) => state.topics.filter((t) => alive(t) && t.subjectId === sid).sort((a, b) => (a.order || 0) - (b.order || 0));
const blocksOn = (k) => state.blocks.filter((b) => alive(b) && b.date === k).sort((a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0));
const cap = (k) => Number(state.settings.capacity[parseD(k).getDay()] || 0);

/* ---------- Wiederholung (Spaced Repetition) ---------- */
// schwer → in 3 Tagen nochmal, mittel → ~1–2 Wochen, leicht → 2+ Wochen; das Intervall wächst bei guten Bewertungen
function rateTopic(t, rating, dateK) {
  const prev = t.interval || 0;
  let iv = rating === 'hard' ? 3 : rating === 'medium' ? Math.max(7, Math.round(prev * 1.5)) : Math.max(14, Math.round(prev * 2.5));
  iv = Math.min(iv, 60);
  Object.assign(t, { covered: true, rating, interval: iv, nextReview: addDays(dateK, iv), history: (t.history || []).concat({ d: dateK, r: rating }) });
  touch(t);
}

// Zeit pro Thema: eigene Angabe, sonst Standard des Fachs
const round5 = (m) => Math.max(5, Math.round(m / 5) * 5);
// Unterthemen derselben Vorlesung teilen sich die Vorlesungszeit
function lectureMinutes(t, s) {
  if (t && t.minutes) return t.minutes;
  const full = (s && s.lectureMin) || 90;
  if (!t || !t.lecture) return full;
  const n = state.topics.filter((x) => alive(x) && x.subjectId === t.subjectId && x.lecture === t.lecture).length || 1;
  return round5(full / n);
}
// Zeit für mehrere Themen: ganze Vorlesung ohne eigene Zeiten = genau die Vorlesungszeit
function topicsMinutes(tps, s) {
  if (!tps.length) return (s && s.lectureMin) || 90;
  const lec = tps[0].lecture;
  if (lec && tps.every((t) => t.lecture === lec)) {
    const all = state.topics.filter((x) => alive(x) && x.subjectId === tps[0].subjectId && x.lecture === lec);
    const custom = tps.filter((t) => t.minutes).reduce((n, t) => n + t.minutes, 0);
    const rest = tps.filter((t) => !t.minutes).length;
    return custom + (rest ? round5(((s && s.lectureMin) || 90) * rest / all.length) : 0);
  }
  return tps.reduce((n, t) => n + lectureMinutes(t, s), 0);
}
// Themen nach Vorlesung gruppieren (Themen ohne Nummer = eigene Gruppe)
function lectureGroups(topics) {
  const groups = [], byLec = new Map();
  topics.forEach((t) => {
    if (t.lecture) { if (!byLec.has(t.lecture)) { const g = { lecture: t.lecture, topics: [] }; byLec.set(t.lecture, g); groups.push(g); } byLec.get(t.lecture).topics.push(t); }
    else groups.push({ lecture: null, topics: [t] });
  });
  return groups;
}
const blockTopicIds = (b) => (b.topicIds && b.topicIds.length ? b.topicIds : b.topicId ? [b.topicId] : []);
// Wiederholung: eigene Angabe, sonst Anteil der Nacharbeitszeit je nach Schwierigkeit
function reviewMinutes(t) {
  if (t.reviewMin) return t.reviewMin;
  const base = lectureMinutes(t, subjectById(t.subjectId));
  const f = { hard: 0.5, medium: 0.33, easy: 0.25 }[t.rating] ?? 0.33;
  const min = { hard: 30, medium: 20, easy: 15 }[t.rating] ?? 20;
  return Math.min(120, Math.max(min, round5(base * f)));
}
// Geänderte Zeiten auf offene Blöcke dieses Themas übertragen
function syncTopicBlocks(t) {
  state.blocks.forEach((b) => {
    if (!alive(b) || b.done || !blockTopicIds(b).includes(t.id)) return;
    const sub = subjectById(t.subjectId);
    const m = b.kind === 'lecture' ? topicsMinutes(blockTopicIds(b).map(topicById).filter(Boolean), sub)
      : b.kind === 'review' ? reviewMinutes(t) : b.minutes;
    if (m && m !== b.minutes) { b.minutes = m; touch(b); }
  });
}

/* ---------- Wochenplan ---------- */
function newBlock(o) {
  return Object.assign({ id: uid(), done: false, spent: 0, createdAt: now(), updatedAt: now(), order: now() }, o);
}

function makePlacer(days, startK) {
  const load = {};
  days.forEach((d) => { load[d] = blocksOn(d).reduce((n, b) => n + (b.minutes || 0), 0); });
  const avail = days.filter((d) => d >= startK);
  const free = (d) => cap(d) - load[d];
  return {
    load,
    place(item) {
      const lo = item.earliest && item.earliest > startK ? item.earliest : startK;
      const hi = item.latest || days[6];
      let c = avail.filter((d) => d >= lo && d <= hi && cap(d) > 0);
      if (!c.length) c = avail.filter((d) => d <= hi && cap(d) > 0);
      if (!c.length) c = avail.filter((d) => cap(d) > 0);
      if (!c.length) c = avail.length ? avail : [days[6]];
      const most = c.reduce((a, d) => (free(d) > free(a) ? d : a), c[0]);
      const best = item.spread ? most : (c.find((d) => free(d) >= item.minutes) || most);
      load[best] += item.minutes;
      return best;
    }
  };
}

// Erstellt bzw. aktualisiert den Plan einer Woche.
// Erledigte und eigene Blöcke bleiben, offene automatische Blöcke ab heute werden neu verteilt.
function generateWeek(mon, from) {
  const days = weekDays(mon), sun = days[6], tk = todayK();
  if (sun < tk) { toast('Vergangene Wochen werden nicht neu geplant.'); return; }
  let startK = tk > mon ? tk : mon;
  if (from && from > startK) startK = from;
  if (startK > sun) return;

  state.blocks.forEach((b) => {
    if (alive(b) && b.date >= startK && b.date <= sun && !b.done && b.kind !== 'custom' && !b.movedFrom) { b.deleted = true; touch(b); }
  });

  const placer = makePlacer(days, startK);
  const weekBlocks = state.blocks.filter((b) => alive(b) && b.date >= mon && b.date <= sun);
  const busyTopics = new Set(state.blocks.filter((b) => alive(b) && !b.done).flatMap(blockTopicIds));
  const demand = [];

  // 1) Liegengebliebenes der letzten 14 Tage nachholen
  state.blocks.filter((b) => alive(b) && !b.done && b.date < tk && b.date >= addDays(tk, -14)).forEach((b) => {
    demand.push({ prio: 0, existing: b, minutes: b.minutes, spread: false });
  });

  subjects().forEach((s) => {
    const exam = s.examDate || null;
    if (exam && exam < startK) return; // Prüfung vorbei
    const lecDay = s.lectureDay ? days[s.lectureDay - 1] : mon;
    const topics = topicsOf(s.id);
    const have = (kind) => weekBlocks.filter((b) => alive(b) && b.subjectId === s.id && b.kind === kind).length;

    // 2) Vorlesung nacharbeiten + Übungsblatt
    const nLec = Math.max(0, (s.lecturesPerWeek ?? 1) - have('lecture'));
    let firstTopic = null;
    const groups = lectureGroups(topics);
    for (let i = 0; i < nLec; i++) {
      const g = groups.find((x) => x.topics.some((t) => !t.covered) && !x.topics.some((t) => busyTopics.has(t.id)));
      const tps = g ? g.topics.filter((t) => !t.covered) : [];
      tps.forEach((t) => busyTopics.add(t.id));
      if (!firstTopic && tps[0]) firstTopic = tps[0];
      const minutes = topicsMinutes(tps, s);
      const title = !tps.length ? 'Vorlesung nacharbeiten'
        : g.lecture ? `Vorlesung ${g.lecture}: ${tps[0].title}${tps.length > 1 ? ` + ${tps.length - 1} weitere` : ''}` : 'Vorlesung: ' + tps[0].title;
      demand.push({ prio: 2, minutes, earliest: lecDay,
        block: { kind: 'lecture', subjectId: s.id, topicId: tps[0] ? tps[0].id : null, topicIds: tps.map((t) => t.id), title } });
    }
    const nEx = Math.max(0, (s.exercisesPerWeek ?? 1) - have('exercise'));
    for (let i = 0; i < nEx; i++) {
      demand.push({ prio: 3, minutes: s.exerciseMin || 120, earliest: addDays(lecDay, 1) > sun ? sun : addDays(lecDay, 1),
        block: { kind: 'exercise', subjectId: s.id, topicId: firstTopic ? firstTopic.id : null, title: 'Übungsblatt bearbeiten' } });
    }

    // 3) Prüfungsvorbereitung (je näher, desto mehr)
    if (exam && exam > startK) {
      const dl = daysBetween(startK, exam);
      const want = dl <= 7 ? 5 : dl <= 14 ? 3 : dl <= 28 ? 2 : 0;
      const n = Math.max(0, want - have('exam'));
      const latest = addDays(exam, -1) < sun ? addDays(exam, -1) : sun;
      const rk = { hard: 0, medium: 1, easy: 2 };
      const pool = topics.filter((t) => t.covered && !busyTopics.has(t.id))
        .sort((a, b) => (rk[a.rating] ?? 1) - (rk[b.rating] ?? 1) || ((a.history || []).slice(-1)[0]?.d || '').localeCompare((b.history || []).slice(-1)[0]?.d || ''));
      for (let i = 0; i < n; i++) {
        const t = pool[i] || null;
        if (t) busyTopics.add(t.id);
        demand.push({ prio: 1, dl, minutes: t && t.rating === 'hard' ? 90 : 60, spread: true, latest,
          block: { kind: 'exam', subjectId: s.id, topicId: t ? t.id : null, title: t ? `Prüfung üben: ${t.title}` : `Prüfungsvorbereitung (${fmtDate(exam, { day: 'numeric', month: 'numeric' })})` } });
      }
    }
  });

  // 4) Fällige Wiederholungen
  const rank = { hard: 0, medium: 1, easy: 2 };
  state.topics.filter((t) => alive(t) && t.covered && t.nextReview && t.nextReview <= sun && !busyTopics.has(t.id) && subjectById(t.subjectId))
    .sort((a, b) => (rank[a.rating] ?? 1) - (rank[b.rating] ?? 1) || a.nextReview.localeCompare(b.nextReview))
    .slice(0, 12)
    .forEach((t) => {
      demand.push({ prio: 4, minutes: reviewMinutes(t), spread: true, earliest: t.nextReview,
        block: { kind: 'review', subjectId: t.subjectId, topicId: t.id, title: t.title } });
    });

  demand.sort((a, b) => a.prio - b.prio || (a.dl || 0) - (b.dl || 0));
  let order = 0;
  demand.forEach((d) => {
    const date = placer.place(d);
    if (d.existing) {
      if (!d.existing.movedFrom) d.existing.movedFrom = d.existing.date;
      d.existing.date = date; d.existing.order = order++; touch(d.existing);
    } else {
      state.blocks.push(newBlock(Object.assign(d.block, { date, minutes: d.minutes, order: order++ })));
    }
  });
  state.weeks[mon] = { generatedAt: now(), updatedAt: now() };
}

// Offene Blöcke aus vergangenen Tagen auf die restlichen Tage der Woche verteilen
function rebalance() {
  const tk = todayK(), mon = mondayK(tk);
  const stale = state.blocks.filter((b) => alive(b) && !b.done && b.date < tk && b.date >= addDays(tk, -14));
  if (!stale.length) return 0;
  const placer = makePlacer(weekDays(mon), tk);
  stale.forEach((b) => {
    const date = placer.place({ minutes: b.minutes, spread: b.kind === 'review' || b.kind === 'exam' });
    if (!b.movedFrom) b.movedFrom = b.date;
    b.date = date; touch(b);
  });
  return stale.length;
}

function dailyMaintenance() {
  const tk = todayK(), mon = mondayK(tk);
  if (!state.weeks[mon] && subjects().length) { generateWeek(mon); commit(); return; }
  if (local.rebalancedOn !== tk) {
    local.rebalancedOn = tk; saveLocal();
    const n = rebalance();
    if (n) { commit(); toast(`${n} offene${n === 1 ? 'r Block wurde' : ' Blöcke wurden'} auf die nächsten Tage verteilt.`); }
  }
}

/* ---------- Timer ---------- */
// phase: idle | focus | break | ready
let timer = Object.assign({ phase: 'idle', running: false, endAt: 0, remaining: 0, total: 0, blockId: null, subjectId: null, startedAt: 0, goal: '' }, load(KEY.timer) || {});
const saveTimer = () => save(KEY.timer, timer);
const RING = 2 * Math.PI * 98;
$('#ringProg').style.strokeDasharray = RING;

function startFocus(blockId, goal) {
  unlockAudio();
  const b = state.blocks.find((x) => x.id === blockId);
  const ms = state.settings.focus * 60000;
  timer = { phase: 'focus', running: true, total: ms, endAt: now() + ms, remaining: 0, blockId: b ? b.id : null, subjectId: b ? b.subjectId : null, startedAt: now(), goal: goal || '' };
  saveTimer(); updateWake(); renderTimer(); schedulePhaseReminders(); scheduleDailyReminders(true);
}
function startBreak(from) {
  const ms = state.settings.brk * 60000;
  Object.assign(timer, { phase: 'break', running: true, total: ms, endAt: from + ms, remaining: 0 });
  saveTimer(); updateWake();
}
function pauseTimer() { timer.remaining = timer.endAt - now(); timer.running = false; saveTimer(); updateWake(); renderTimer(); schedulePhaseReminders(); }
function resumeTimer() { timer.endAt = now() + timer.remaining; timer.running = true; saveTimer(); updateWake(); renderTimer(); schedulePhaseReminders(); }
function logSession(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return null;
  const s = { id: uid(), subjectId: timer.subjectId, blockId: timer.blockId, start: timer.startedAt || now() - ms, minutes, goal: timer.goal, note: '', updatedAt: now() };
  state.sessions.push(s);
  const b = state.blocks.find((x) => x.id === timer.blockId);
  if (b) { b.spent = (b.spent || 0) + minutes; touch(b); }
  commit();
  return s;
}
function stopFocus() {
  const ms = timer.total - (timer.running ? timer.endAt - now() : timer.remaining);
  const s = logSession(ms);
  Object.assign(timer, { phase: 'idle', running: false, endAt: 0, remaining: 0 });
  saveTimer(); updateWake(); renderTimer(); schedulePhaseReminders();
  if (s) openNoteDialog(s.id, true);
}
function skipBreak() { Object.assign(timer, { phase: 'ready', running: false }); saveTimer(); renderTimer(); schedulePhaseReminders(); }
function finishDay() { Object.assign(timer, { phase: 'idle', running: false }); saveTimer(); renderTimer(); schedulePhaseReminders(); }

function tick() {
  if (timer.running && now() >= timer.endAt) {
    const late = now() - timer.endAt;
    if (timer.phase === 'focus') {
      const s = logSession(timer.total);
      startBreak(timer.endAt);
      if (late < 60000) alertEnd('Lernphase geschafft! 🎉', `Jetzt ${state.settings.brk} Minuten Pause.`);
      if (s) { timer.pendingNote = s.id; saveTimer(); }
    } else if (timer.phase === 'break') {
      Object.assign(timer, { phase: 'ready', running: false }); saveTimer(); updateWake();
      if (late < 60000) alertEnd('Pause vorbei ⏰', 'Zeit für die nächste Lernphase.');
    }
  }
  if (timer.pendingNote && document.visibilityState === 'visible' && !$('#modal').open) {
    const id = timer.pendingNote; timer.pendingNote = null; saveTimer(); openNoteDialog(id, false);
  }
  renderTimer();
}

function renderTimer() {
  const p = timer.phase, brk = p === 'break', active = p === 'focus' || p === 'break';
  const total = active ? timer.total : state.settings.focus * 60000;
  const left = active ? (timer.running ? timer.endAt - now() : timer.remaining) : total;
  $('#timeText').textContent = fmtClock(left);
  $('#ringProg').style.strokeDashoffset = active ? RING * (1 - Math.max(0, Math.min(1, left / total))) : 0;
  $('#ring').classList.toggle('brk', brk);
  const lbl = $('#phaseLabel');
  lbl.className = 'phase ' + (brk ? 'brk' : p === 'focus' ? '' : 'idle');
  lbl.textContent = { idle: 'Bereit', focus: timer.running ? 'Lernphase' : 'Pausiert', break: timer.running ? 'Pause' : 'Pause angehalten', ready: 'Pause vorbei' }[p];
  const b = state.blocks.find((x) => x.id === timer.blockId);
  $('#timeSub').textContent = brk ? 'Entspannen 🌿' : p === 'ready' ? 'Weiter geht’s?' : (b && p === 'focus' ? b.title : 'Lernphase');

  let html = '';
  if (p === 'idle') html = `<button class="btn primary big" data-action="start">▶ Lernphase starten</button>`;
  else if (p === 'ready') html = `<button class="btn primary big" data-action="start">▶ Nächste Lernphase</button><button class="btn" data-action="finish">Fertig für heute</button>`;
  else if (p === 'focus') html = (timer.running ? `<button class="btn" data-action="pause">Pausieren</button>` : `<button class="btn primary" data-action="resume">Weiter</button>`) + `<button class="btn" data-action="stop">Beenden</button>`;
  else html = (timer.running ? `<button class="btn" data-action="pause">Anhalten</button>` : `<button class="btn primary brk" data-action="resume">Weiter</button>`) + `<button class="btn" data-action="skipBreak">Pause überspringen</button>`;
  const c = $('#controls'); if (c.dataset.html !== html) { c.innerHTML = html; c.dataset.html = html; }
  document.title = active ? `${fmtClock(left)} · ${brk ? 'Pause' : 'Lernen'}` : 'Study';
}

/* Ton, Bildschirm */
let audioCtx = null;
function unlockAudio() { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch {} }
function beep() {
  if (!local.sound || !audioCtx) return;
  [0, 0.28, 0.56].forEach((t, i) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = i === 2 ? 880 : 660;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime + t);
    g.gain.exponentialRampToValueAtTime(0.3, audioCtx.currentTime + t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + t + 0.25);
    o.connect(g).connect(audioCtx.destination); o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + 0.3);
  });
}
function alertEnd(title, body) { beep(); toast(`${title} ${body}`, 6000); }
let wakeLock = null;
async function updateWake() {
  const want = local.wake && timer.running && timer.phase === 'focus' && document.visibilityState === 'visible';
  try {
    if (want && !wakeLock && 'wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}

/* ---------- Server: Anmeldung, Sync, KI, Mitteilungen ---------- */
let auth = Object.assign({ url: CFG.supabaseUrl || '', key: CFG.supabaseKey || '', email: '', access: '', refresh: '', userId: '', exp: 0 }, load(KEY.auth) || {});
if (CFG.supabaseUrl) auth.url = CFG.supabaseUrl;
if (CFG.supabaseKey) auth.key = CFG.supabaseKey;
const loggedIn = () => !!(auth.url && auth.key && auth.refresh && auth.userId);
const base = () => auth.url.replace(/\/+$/, '');

async function api(path, { method = 'GET', body, headers = {}, token = true } = {}) {
  const h = Object.assign({ apikey: auth.key, 'Content-Type': 'application/json' }, headers);
  if (token && auth.access) h.Authorization = 'Bearer ' + auth.access;
  let r;
  try { r = await fetch(base() + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error('Keine Verbindung zum Server.'); }
  const txt = await r.text(); let data = null; try { data = txt ? JSON.parse(txt) : null; } catch {}
  if (!r.ok) { const e = new Error((data && (data.error || data.msg || data.message || data.error_description)) || 'Fehler ' + r.status); e.status = r.status; throw e; }
  return data;
}
function setSession(d) {
  auth.access = d.access_token; auth.refresh = d.refresh_token;
  auth.userId = (d.user && d.user.id) || auth.userId; auth.exp = now() + (d.expires_in || 3600) * 1000;
  save(KEY.auth, auth);
}
async function ensureToken() {
  if (auth.access && auth.exp - now() > 60000) return;
  try { setSession(await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: auth.refresh }, token: false })); }
  catch (e) { if (e.status === 400 || e.status === 401) { auth.access = auth.refresh = ''; save(KEY.auth, auth); e.message = 'Bitte neu anmelden.'; render(); } throw e; }
}
async function fn(path, opts = {}) { await ensureToken(); return api('/functions/v1/' + path, opts); }

/* Sync */
let sync = { status: 'off', msg: '', last: 0, busy: false, again: false, t: null };
function mergeList(a = [], b = []) {
  const m = new Map();
  for (const x of a.concat(b)) { const y = m.get(x.id); if (!y || (x.updatedAt || 0) > (y.updatedAt || 0)) m.set(x.id, x); }
  return [...m.values()];
}
function mergeMap(a = {}, b = {}) {
  const r = Object.assign({}, a);
  for (const k in b) if (!r[k] || (b[k].updatedAt || 0) > (r[k].updatedAt || 0)) r[k] = b[k];
  return r;
}
function merge(l, r) {
  r = normalize(r);
  return {
    settings: (r.settings.updatedAt || 0) > (l.settings.updatedAt || 0) ? r.settings : l.settings,
    subjects: mergeList(l.subjects, r.subjects), topics: mergeList(l.topics, r.topics),
    blocks: mergeList(l.blocks, r.blocks), sessions: mergeList(l.sessions, r.sessions),
    days: mergeMap(l.days, r.days), weeks: mergeMap(l.weeks, r.weeks)
  };
}
function scheduleSync(delay = 1500) { if (!loggedIn()) return; clearTimeout(sync.t); sync.t = setTimeout(syncNow, delay); }
async function syncNow() {
  if (!loggedIn()) return setSync('off');
  if (sync.busy) { sync.again = true; return; }
  sync.busy = true; setSync('syncing');
  try {
    await ensureToken();
    const rows = await api('/rest/v1/app_state?select=data&user_id=eq.' + encodeURIComponent(auth.userId));
    if (rows && rows[0] && rows[0].data) state = merge(state, rows[0].data);
    save(KEY.state, state);
    await api('/rest/v1/app_state?on_conflict=user_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { user_id: auth.userId, data: state, updated_at: new Date().toISOString() } });
    sync.last = now(); setSync('ok'); render();
  } catch (e) { setSync('error', e.message); }
  finally { sync.busy = false; if (sync.again) { sync.again = false; scheduleSync(300); } }
}
function setSync(status, msg = '') {
  sync.status = status; sync.msg = msg;
  const p = $('#syncPill'); p.dataset.s = status;
  $('#syncText').textContent = { off: 'Lokal', ok: 'Sync', syncing: 'Sync …', error: 'Fehler' }[status];
  p.title = msg || (status === 'off' ? 'Nicht angemeldet – nur auf diesem Gerät' : 'Synchronisiert');
}

/* KI */
async function ai(task, input) {
  if (!loggedIn()) throw new Error('Für KI-Funktionen bitte zuerst in den Einstellungen anmelden.');
  return fn('ai', { method: 'POST', body: { task, input } });
}
function parseJSON(text) { const m = String(text).match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : null; }

/* Mitteilungen */
let remQueue = Promise.resolve();
function setReminders(kinds, items) {
  if (!loggedIn()) return;
  remQueue = remQueue.then(async () => {
    try {
      await ensureToken();
      await api(`/rest/v1/reminders?sent=eq.false&kind=in.(${kinds.join(',')})`, { method: 'DELETE' });
      const rows = items.filter((i) => i.at > now() - 30000).map((i) => ({ user_id: auth.userId, kind: i.kind, send_at: new Date(i.at).toISOString(), title: i.title, body: i.body }));
      if (rows.length) await api('/rest/v1/reminders', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: rows });
    } catch {}
  });
}
function nags(at) {
  const m = 60000;
  return [
    { kind: 'nag', at, title: 'Pause vorbei ⏰', body: 'Zurück ans Lernen – starte die nächste Lernphase.' },
    { kind: 'nag', at: at + 3 * m, title: 'Du bist 3 Minuten über der Pause', body: 'Handy weg, hinsetzen, Timer starten. 💪' },
    { kind: 'nag', at: at + 8 * m, title: 'Schon 8 Minuten über der Pause', body: 'Fang einfach an – nach 5 Minuten läuft es von allein.' },
    { kind: 'nag', at: at + 15 * m, title: 'Study wartet auf dich', body: 'Nächste Lernphase starten oder „Fertig für heute“ tippen.' }
  ];
}
function schedulePhaseReminders() {
  let items = [];
  if (timer.running && timer.phase === 'focus') {
    items = [{ kind: 'phase', at: timer.endAt, title: 'Lernphase geschafft 🎉', body: `Jetzt ${state.settings.brk} Minuten Pause – danach geht's weiter.` }]
      .concat(nags(timer.endAt + state.settings.brk * 60000));
  } else if (timer.running && timer.phase === 'break') items = nags(timer.endAt);
  setReminders(['phase', 'nag'], items);
}
let lastDailySig = '';
function scheduleDailyReminders(force) {
  if (!loggedIn()) return;
  clearTimeout(scheduleDailyReminders.t);
  scheduleDailyReminders.t = setTimeout(() => {
    const items = [], tk = todayK();
    const studiedToday = state.sessions.some((s) => alive(s) && dkey(s.start) === tk);
    for (let i = 0; i < 7; i++) {
      const d = addDays(tk, i);
      const open = blocksOn(d).filter((b) => !b.done);
      if (!open.length) continue;
      const [h1, m1] = (state.settings.remindAt || '16:00').split(':').map(Number);
      const at1 = parseD(d); at1.setHours(h1, m1, 0, 0);
      if (!(i === 0 && studiedToday)) {
        const mins = open.reduce((n, b) => n + b.minutes, 0);
        items.push({ kind: 'daily', at: at1.getTime(), title: 'Zeit zum Lernen 📚', body: `Heute geplant: ${open.length} ${open.length === 1 ? 'Block' : 'Blöcke'} (${fmtMin(mins)}). Erster: ${open[0].title}` });
      }
      const [h2, m2] = (state.settings.closeAt || '21:00').split(':').map(Number);
      const at2 = parseD(d); at2.setHours(h2, m2, 0, 0);
      if (!(state.days[d] && state.days[d].closed)) items.push({ kind: 'daily', at: at2.getTime(), title: 'Lerntag abschließen ✅', body: 'Hake ab, was du geschafft hast, und bewerte, wie schwer es war.' });
    }
    const sig = JSON.stringify(items.filter((i) => i.at > now()));
    if (!force && sig === lastDailySig) return;
    lastDailySig = sig;
    setReminders(['daily'], items);
  }, 4000);
}
function b64ToU8(b64) {
  const p = '='.repeat((4 - (b64.length % 4)) % 4); const s = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function enablePush() {
  if (!loggedIn()) { toast('Bitte zuerst anmelden.'); return; }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    toast('Mitteilungen gehen nur in der installierten App. Auf dem iPad Study vom Home-Bildschirm öffnen.', 6000); return;
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Mitteilungen wurden nicht erlaubt (in den Systemeinstellungen änderbar).'); return; }
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await fn('push?action=key', { method: 'GET' });
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(publicKey) });
    const j = sub.toJSON();
    await api('/rest/v1/push_subscriptions?on_conflict=endpoint', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_id: auth.userId, device: navigator.userAgent.slice(0, 150) } });
    local.push = true; saveLocal();
    toast('Mitteilungen sind aktiv ✅'); scheduleDailyReminders(true); renderSettings();
  } catch (e) { toast('Mitteilungen konnten nicht aktiviert werden: ' + e.message, 6000); }
}

/* ---------- Rendern ---------- */
let viewMon = mondayK(todayK());
function render() {
  const fi = $('#inFocus'), bi = $('#inBreak');
  if (document.activeElement !== fi) fi.value = state.settings.focus;
  if (document.activeElement !== bi) bi.value = state.settings.brk;
  $('#streakNum').textContent = streak();
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === local.tab));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'view-' + local.tab));
  renderToday(); renderTimer();
  if (local.tab === 'week') renderWeek();
  if (local.tab === 'subjects') renderSubjects();
  if (local.tab === 'stats') renderStats();
}

function blockRow(b, opts = {}) {
  const s = subjectById(b.subjectId), t = b.topicId ? topicById(b.topicId) : null;
  const meta = [
    s ? `<span class="sw" style="background:${esc(s.color)}"></span>${esc(s.name)}` : '',
    `<span class="kind ${b.kind}">${KIND[b.kind] || ''}</span>`,
    fmtMin(b.minutes) + (b.spent ? ` · ${fmtMin(b.spent)} gelernt` : ''),
    b.movedFrom ? `<span title="ursprünglich ${fmtDate(b.movedFrom)}">↪ nachgeholt</span>` : '',
    t && t.rating && b.kind === 'review' ? `<span class="rating ${t.rating}">${RATING[t.rating]}</span>` : '',
    b.rating ? `<span class="rating ${b.rating}">${RATING[b.rating]}</span>` : ''
  ].filter(Boolean).join(' · ');
  const title = b.kind === 'lecture' && b.topicId && !(b.topicIds && b.topicIds.length) ? 'Vorlesung: ' + b.title : b.kind === 'review' ? 'Wiederholen: ' + b.title : b.title;
  if (opts.compact) {
    return `<div class="block ${b.done ? 'done' : ''}">
    <button class="cb" data-action="toggleBlock" data-id="${b.id}" aria-label="erledigt">${b.done ? '✓' : ''}</button>
    <div class="t"><div class="title">${s ? `<span class="sw" style="background:${esc(s.color)};width:8px;height:8px;margin-right:5px;vertical-align:1px"></span>` : ''}${esc(title)}</div>
      <div class="meta"><span class="kind ${b.kind}">${KIND[b.kind] || ''}</span>${fmtMin(b.minutes)}${b.movedFrom ? ' · ↪' : ''}${b.rating ? ` <span class="rating ${b.rating}">${RATING[b.rating]}</span>` : ''}
      <span style="flex:1"></span>${opts.move && !b.done ? `<button class="mini" style="font-size:13px;padding:0 4px" data-action="moveBlock" data-id="${b.id}" title="Auf morgen verschieben">↷</button>` : ''}<button class="mini" style="font-size:13px;padding:0 4px" data-action="delBlock" data-id="${b.id}" title="Löschen">×</button></div></div></div>`;
  }
  return `<div class="block ${b.done ? 'done' : ''}">
    <button class="cb" data-action="toggleBlock" data-id="${b.id}" aria-label="erledigt">${b.done ? '✓' : ''}</button>
    <div class="t"><div class="title">${esc(title)}</div><div class="meta">${meta}</div></div>
    ${opts.play && !b.done ? `<button class="mini play" data-action="startBlock" data-id="${b.id}" title="Mit diesem Block starten">▶</button>` : ''}
    ${opts.move && !b.done ? `<button class="mini" data-action="moveBlock" data-id="${b.id}" title="Auf morgen verschieben">↷</button>` : ''}
    <button class="mini" data-action="delBlock" data-id="${b.id}" title="Löschen">×</button></div>`;
}

function renderToday() {
  const tk = todayK();
  $('#loginBanner').innerHTML = loggedIn() ? '' : `<div class="banner">☁️ Melde dich an, damit Mac und iPad synchron bleiben und KI und Mitteilungen funktionieren. <button class="btn sm primary" data-action="settings">Anmelden</button></div>`;
  // Prüfungen
  const exams = subjects().filter((s) => s.examDate && s.examDate >= tk).sort((a, b) => a.examDate.localeCompare(b.examDate));
  $('#examCard').hidden = !exams.length;
  $('#examChips').innerHTML = exams.map((s) => {
    const d = daysBetween(tk, s.examDate);
    return `<span class="chip ${d <= 7 ? 'alert' : d <= 21 ? 'warn' : ''}"><span class="sw" style="background:${esc(s.color)}"></span>${esc(s.name)} · ${d === 0 ? 'heute!' : d === 1 ? 'morgen' : `in ${d} Tagen`}</span>`;
  }).join('');
  // Blöcke
  const bl = blocksOn(tk);
  const done = bl.filter((b) => b.done).length, mins = bl.reduce((n, b) => n + b.minutes, 0);
  const learned = state.sessions.filter((s) => alive(s) && dkey(s.start) === tk).reduce((n, s) => n + s.minutes, 0);
  $('#todayMeta').textContent = bl.length ? `${done}/${bl.length} erledigt · ${fmtMin(learned)} von ${fmtMin(mins)}` : (learned ? `${fmtMin(learned)} gelernt` : '');
  $('#todayList').innerHTML = bl.length ? bl.map((b) => blockRow(b, { play: true, move: true })).join('')
    : subjects().length ? `<div class="empty">Für heute ist nichts geplant. 🎉<br><span class="small">Du kannst oben trotzdem eine Lernphase starten oder einen eigenen Block hinzufügen.</span></div>`
      : `<div class="empty">Leg zuerst deine Fächer an – Study erstellt dann deinen Wochenplan.<br><br><button class="btn primary" data-action="newSubject">+ Erstes Fach anlegen</button></div>`;
  const day = state.days[tk];
  $('#closeDayBtn').textContent = day && day.closed ? 'Tagesabschluss ändern' : 'Lerntag abschließen';
  $('#summaryCard').hidden = !(day && day.summary);
  $('#summaryText').textContent = day && day.summary ? day.summary : '';
}

function renderWeek() {
  const days = weekDays(viewMon), tk = todayK();
  $('#wkTitle').textContent = `KW ${kw(viewMon)}`;
  $('#wkSub').textContent = `${fmtDate(days[0], { day: 'numeric', month: 'short' })} – ${fmtDate(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  $('#thisWeekBtn').hidden = viewMon === mondayK(tk);
  const all = days.flatMap(blocksOn), done = all.filter((b) => b.done).length;
  $('#wkBar').style.width = all.length ? (100 * done / all.length) + '%' : '0';
  $('#wkProg').textContent = all.length ? `${done}/${all.length} Blöcke` : '';
  const planned = !!state.weeks[viewMon];
  $('#days').innerHTML = (!planned && days[6] >= tk && subjects().length)
    ? `<div class="card empty" style="grid-column:1/-1">Für diese Woche gibt es noch keinen Plan.<br><br><button class="btn primary" data-action="regen">Plan erstellen</button></div>`
    : days.map((d) => {
      const bl = blocksOn(d), load = bl.reduce((n, b) => n + b.minutes, 0), c = cap(d);
      return `<div class="day ${d === tk ? 'today' : ''} ${d < tk ? 'past' : ''}">
        <h3>${fmtDate(d)} <span class="load ${load > c ? 'over' : ''}">${(load / 60).toFixed(1).replace('.', ',')} / ${(c / 60).toFixed(1).replace('.', ',')} h</span></h3>
        ${bl.length ? bl.map((b) => blockRow(b, { move: d >= tk, compact: true })).join('') : '<div class="hint">frei</div>'}</div>`;
    }).join('');
}

function renderSubjects() {
  const tk = todayK();
  const subs = subjects();
  $('#subjectCards').innerHTML = subs.length ? subs.map((s) => {
    const tps = topicsOf(s.id), cov = tps.filter((t) => t.covered).length;
    const d = s.examDate ? daysBetween(tk, s.examDate) : null;
    return `<div class="card subj">
      <h3><span class="sw" style="background:${esc(s.color)};width:12px;height:12px"></span>${esc(s.name)}<span style="flex:1"></span><button class="btn sm" data-action="editSubject" data-id="${s.id}">Bearbeiten</button></h3>
      <div class="small muted">${s.examDate ? `Klausur ${fmtDate(s.examDate, { day: 'numeric', month: 'long' })}${d >= 0 ? ` · in ${d} Tagen` : ' · vorbei'}` : 'Kein Prüfungstermin'}${s.lectureDay ? ` · Vorlesung ${WD[s.lectureDay % 7]}` : ''}</div>
      <div class="small muted" style="margin:4px 0 10px">${tps.length ? `${cov} von ${tps.length} Themen bearbeitet` : 'Noch keine Themen'}</div>
      ${lectureGroups(tps).map((g) => (g.lecture ? `<div class="small" style="display:flex;margin:12px 0 2px;font-weight:700"><span>Vorlesung ${g.lecture}</span><span style="flex:1"></span><span class="muted" style="font-weight:500">${fmtMin(topicsMinutes(g.topics, s))}</span></div>` : '') + g.topics.map((t) => `<div class="topic ${t.covered ? 'cov' : ''}" data-action="editTopic" data-id="${t.id}" style="cursor:pointer;${g.lecture ? 'padding-left:12px' : ''}" title="Tippen zum Bearbeiten">
        <span class="tt">${esc(t.title)}</span>
        <span class="small ${t.minutes ? '' : 'muted'}" title="${t.minutes ? 'Eigene Zeit' : 'Anteil an der Vorlesungszeit'}">${fmtMin(lectureMinutes(t, s))}</span>
        ${t.rating ? `<span class="rating ${t.rating}">${RATING[t.rating]}</span>` : ''}
        ${t.nextReview ? `<span class="small muted" title="Nächste Wiederholung">↻ ${fmtDate(t.nextReview, { day: 'numeric', month: 'numeric' })}</span>` : ''}
      </div>`).join('')).join('')}
      ${tps.length ? '<div class="hint">Tippe auf ein Thema, um seine Zeit oder Schwierigkeit zu ändern.</div>' : ''}
      <div class="row" style="margin-top:10px"><button class="btn sm" data-action="uploadTopics" data-id="${s.id}">✨ Unterlagen → Themen (KI)</button><button class="btn sm" data-action="addTopic" data-id="${s.id}">+ Thema</button></div>
    </div>`;
  }).join('') : `<div class="card empty" style="grid-column:1/-1">Noch keine Fächer.<br><br><button class="btn primary" data-action="newSubject">+ Fach anlegen</button></div>`;
}

function streak() {
  const set = new Set(state.sessions.filter(alive).map((s) => dkey(s.start)));
  let d = todayK(), n = 0;
  if (!set.has(d)) d = addDays(d, -1);
  while (set.has(d)) { n++; d = addDays(d, -1); }
  return n;
}
function renderStats() {
  const tk = todayK(), mon = mondayK(tk);
  const ses = state.sessions.filter(alive);
  const sum = (a) => a.reduce((n, s) => n + s.minutes, 0);
  const week = ses.filter((s) => dkey(s.start) >= mon);
  const lastWeek = ses.filter((s) => dkey(s.start) >= addDays(mon, -7) && dkey(s.start) < mon);
  const wb = weekDays(mon).flatMap(blocksOn);
  const days = [...new Set(ses.map((s) => dkey(s.start)))];
  $('#statGrid').innerHTML = [
    [fmtMin(sum(ses.filter((s) => dkey(s.start) === tk))), 'heute'],
    [fmtMin(sum(week)), 'diese Woche'],
    [fmtMin(sum(lastWeek)), 'letzte Woche'],
    [`${streak()} 🔥`, 'Tage in Folge'],
    [wb.length ? Math.round(100 * wb.filter((b) => b.done).length / wb.length) + ' %' : '–', 'Wochenplan erledigt'],
    [days.length ? fmtMin(sum(ses) / days.length) : '–', 'Ø pro Lerntag']
  ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('');

  // Balkendiagramm 14 Tage
  const d14 = Array.from({ length: 14 }, (_, i) => addDays(tk, i - 13));
  const vals = d14.map((d) => sum(ses.filter((s) => dkey(s.start) === d)));
  const max = Math.max(60, ...vals), W = 700, H = 180, bw = W / 14;
  $('#chart14').innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H + 34}">
    ${vals.map((v, i) => { const h = (v / max) * H; return `<rect x="${i * bw + 6}" y="${H - h}" width="${bw - 12}" height="${Math.max(h, v ? 2 : 0)}" rx="4" fill="${d14[i] === tk ? 'var(--focus)' : 'var(--break)'}" opacity="${v ? 1 : 0.2}"><title>${fmtMin(v)}</title></rect>
      ${v ? `<text x="${i * bw + bw / 2}" y="${H - h - 4}" text-anchor="middle">${(v / 60).toFixed(1).replace('.', ',')}</text>` : ''}
      <text x="${i * bw + bw / 2}" y="${H + 14}" text-anchor="middle">${WD[parseD(d14[i]).getDay()]}</text>
      <text x="${i * bw + bw / 2}" y="${H + 28}" text-anchor="middle">${parseD(d14[i]).getDate()}.</text>`; }).join('')}
    <line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="var(--line)"/></svg><div class="hint">Stunden pro Tag</div>`;

  // Pro Fach
  const per = {};
  week.forEach((s) => { per[s.subjectId || ''] = (per[s.subjectId || ''] || 0) + s.minutes; });
  const pmax = Math.max(1, ...Object.values(per));
  $('#perSubject').innerHTML = Object.keys(per).length ? Object.entries(per).sort((a, b) => b[1] - a[1]).map(([id, m]) => {
    const s = subjectById(id);
    return `<div class="row"><span style="width:140px" class="small"><span class="sw" style="background:${s ? esc(s.color) : '#adb5bd'}"></span> ${esc(s ? s.name : 'Ohne Fach')}</span>
      <div class="progress"><div class="bar" style="width:${100 * m / pmax}%;background:${s ? esc(s.color) : '#adb5bd'}"></div></div><span class="small" style="width:80px;text-align:right">${fmtMin(m)}</span></div>`;
  }).join('') : '<div class="hint">Diese Woche noch keine Lernzeit.</div>';

  // Schwierigkeit
  const rated = state.topics.filter((t) => alive(t) && t.rating && subjectById(t.subjectId));
  const hard = rated.filter((t) => t.rating === 'hard').sort((a, b) => (a.nextReview || '').localeCompare(b.nextReview || ''));
  $('#difficulty').innerHTML = rated.length ? `<div class="chips" style="margin-bottom:10px">
      <span class="chip"><span class="rating hard">schwer</span> ${hard.length}</span>
      <span class="chip"><span class="rating medium">mittel</span> ${rated.filter((t) => t.rating === 'medium').length}</span>
      <span class="chip"><span class="rating easy">leicht</span> ${rated.filter((t) => t.rating === 'easy').length}</span></div>
      ${hard.length ? '<div class="small muted">Schwere Themen und nächste Wiederholung:</div>' + hard.slice(0, 12).map((t) => { const s = subjectById(t.subjectId); return `<div class="topic"><span class="sw" style="background:${esc(s.color)}"></span><span class="tt">${esc(t.title)}</span><span class="small muted">↻ ${t.nextReview ? fmtDate(t.nextReview) : ''}</span></div>`; }).join('') : ''}`
    : '<div class="hint">Sobald du beim Tagesabschluss Themen bewertest, siehst du hier, was dir schwerfällt.</div>';

  // Lerntage
  const logDays = [...new Set([...Object.keys(state.days), ...days])].filter((d) => d <= tk).sort().reverse().slice(0, 21);
  $('#dayLogs').innerHTML = logDays.length ? logDays.map((d) => {
    const ss = ses.filter((s) => dkey(s.start) === d), notes = ss.filter((s) => s.note);
    const info = state.days[d];
    return `<div class="daylog"><b>${fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long' })}</b> <span class="small muted">· ${fmtMin(sum(ss))}${info && info.closed ? ' · abgeschlossen' : ''}</span>
      ${info && info.summary ? `<p>${esc(info.summary)}</p>` : ''}
      ${notes.map((s) => `<p class="small muted">📝 ${esc(s.note)}</p>`).join('')}</div>`;
  }).join('') : '<div class="hint">Noch keine Lerntage.</div>';
}

/* ---------- Dialoge ---------- */
const modal = $('#modal');
function openModal(html) { $('#modalBody').innerHTML = html; if (!modal.open) modal.showModal(); }
function closeModal() { if (modal.open) modal.close(); }
modal.addEventListener('cancel', (e) => { if (modal.dataset.lock) e.preventDefault(); });

// Checkliste vor dem Start
function openStartDialog(blockId) {
  const tk = todayK();
  const open = blocksOn(tk).filter((b) => !b.done);
  const sel = blockId || (open[0] && open[0].id) || '';
  const items = state.settings.checklist || [];
  openModal(`<h2>Bereit zum Lernen?</h2><p class="hint">Hak alles ab, dann geht's los.</p>
    <div id="checks">${items.map((c, i) => `<label class="check"><input type="checkbox" data-chk="${i}"> ${esc(c)}</label>`).join('')}</div>
    <h4>Woran arbeitest du?</h4>
    <select id="startBlock" style="width:100%"><option value="">– freie Lernphase –</option>${open.map((b) => `<option value="${b.id}" ${b.id === sel ? 'selected' : ''}>${esc((subjectById(b.subjectId) || {}).name || 'Eigener Block')} – ${esc(KIND[b.kind])}: ${esc(b.title)}</option>`).join('')}</select>
    <h4>Ziel dieser Einheit (optional)</h4>
    <input class="field" id="startGoal" style="width:100%" placeholder="z. B. Aufgabe 1–3 vom Übungsblatt">
    <div class="dlg-foot"><button class="btn" data-action="closeModal">Abbrechen</button><button class="btn primary big" id="goBtn" data-action="go" ${items.length ? 'disabled' : ''}>▶ Los geht's (${state.settings.focus} min)</button></div>`);
  const upd = () => { $('#goBtn').disabled = [...document.querySelectorAll('[data-chk]')].some((x) => !x.checked); };
  document.querySelectorAll('[data-chk]').forEach((x) => x.addEventListener('change', upd));
}

// Notiz nach einer Lernphase
function openNoteDialog(sessionId, stopped) {
  const s = state.sessions.find((x) => x.id === sessionId); if (!s) return;
  const b = state.blocks.find((x) => x.id === s.blockId);
  openModal(`<h2>${stopped ? 'Lernphase beendet' : 'Lernphase geschafft 🎉'}</h2>
    <p class="hint">${fmtMin(s.minutes)} gelernt${b ? ` · ${esc(b.title)}` : ''}${s.goal ? `<br>Ziel war: ${esc(s.goal)}` : ''}</p>
    <h4>Kurze Notiz (optional)</h4>
    <textarea id="noteText" placeholder="Wo stehst du? Was war unklar?">${esc(s.note || '')}</textarea>
    ${b && !b.done ? `<label class="check"><input type="checkbox" id="noteDone"> Block „${esc(b.title)}“ ist erledigt</label>` : ''}
    <div class="dlg-foot"><button class="btn primary" data-action="saveNote" data-id="${s.id}">Speichern${timer.phase === 'break' ? ' & Pause genießen' : ''}</button></div>`);
}

// Lerntag abschließen
function openCloseDay() {
  const tk = todayK(), bl = blocksOn(tk);
  const learned = state.sessions.filter((s) => alive(s) && dkey(s.start) === tk).reduce((n, s) => n + s.minutes, 0);
  const segT = (t) => `<span class="seg" data-tseg="${t.id}">${['easy', 'medium', 'hard'].map((r) => `<button type="button" data-r="${r}">${RATING[r]}</button>`).join('')}</span>`;
  const seg = (b) => `<span class="seg" data-seg="${b.id}">${['easy', 'medium', 'hard'].map((r) => `<button type="button" data-r="${r}" class="${b.rating === r ? 'on' : ''}">${RATING[r]}</button>`).join('')}</span>`;
  openModal(`<h2>Lerntag abschließen</h2><p class="hint">Heute ${fmtMin(learned)} gelernt. Hak ab, was du geschafft hast, und bewerte, wie schwer es war. Daraus plant Study deine Wiederholungen. Was offen bleibt, wird auf die nächsten Tage verteilt.</p>
    ${bl.length ? bl.map((b) => `<div class="review-row" data-row="${b.id}">
      <div class="top-line"><label style="display:flex;gap:10px;align-items:center;flex:1;cursor:pointer"><input type="checkbox" data-done="${b.id}" ${b.done ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--break)">
        <span><b>${esc(b.kind === 'review' ? 'Wiederholen: ' + b.title : b.title)}</b><br><span class="small muted">${esc((subjectById(b.subjectId) || {}).name || '')} · ${KIND[b.kind]}</span></span></label></div>
      ${blockTopicIds(b).length > 1
        ? `<div data-rate="${b.id}" ${b.done ? '' : 'hidden'}><div class="small muted" style="margin:8px 0 2px">Wie schwer war welches Thema?</div>${blockTopicIds(b).map(topicById).filter(Boolean).map((t) => `<div class="row" style="margin:4px 0"><span class="small" style="flex:1;min-width:140px">${esc(t.title)}</span>${segT(t)}</div>`).join('')}</div>`
        : `<div class="row" data-rate="${b.id}" ${b.done ? '' : 'hidden'}><span class="small muted">Wie war's?</span> ${seg(b)}</div>`}</div>`).join('') : '<p class="hint">Heute war nichts geplant.</p>'}
    <h4>Sonst noch etwas gemacht?</h4>
    <textarea id="dayExtra" placeholder="z. B. Altklausur 2024 angefangen, mit Lerngruppe Aufgabe 4 besprochen">${esc((state.days[tk] || {}).extra || '')}</textarea>
    <div class="dlg-foot"><button class="btn" data-action="closeModal">Abbrechen</button><button class="btn primary" data-action="submitDay">Abschließen & Zusammenfassung</button></div>`);
  document.querySelectorAll('[data-done]').forEach((x) => x.addEventListener('change', () => { document.querySelector(`[data-rate="${x.dataset.done}"]`).hidden = !x.checked; }));
  document.querySelectorAll('[data-seg],[data-tseg]').forEach((sg) => sg.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-r]'); if (!btn) return;
    sg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === btn));
  }));
}
async function submitDay() {
  const tk = todayK(), bl = blocksOn(tk);
  bl.forEach((b) => {
    const done = document.querySelector(`[data-done="${b.id}"]`).checked;
    const ids = blockTopicIds(b);
    const order = { easy: 0, medium: 1, hard: 2 };
    let rating = null;
    if (ids.length > 1) {
      ids.forEach((id) => {
        const t = topicById(id), on = document.querySelector(`[data-tseg="${id}"] button.on`);
        if (!t || !done) return;
        if (on) { rateTopic(t, on.dataset.r, tk); if (rating === null || order[on.dataset.r] > order[rating]) rating = on.dataset.r; }
        else if (!t.covered) { t.covered = true; t.nextReview = t.nextReview || addDays(tk, 7); t.interval = t.interval || 7; touch(t); }
      });
    } else {
      const on = document.querySelector(`[data-seg="${b.id}"] button.on`);
      rating = done && on ? on.dataset.r : null;
      const t = ids[0] ? topicById(ids[0]) : null;
      if (done && rating && t) rateTopic(t, rating, tk);
      else if (done && t && b.kind === 'lecture' && !t.covered) { t.covered = true; t.nextReview = t.nextReview || addDays(tk, 7); t.interval = t.interval || 7; touch(t); }
    }
    b.done = done; b.rating = rating; touch(b);
  });
  const extra = $('#dayExtra').value.trim();
  state.days[tk] = Object.assign({}, state.days[tk], { closed: true, extra, updatedAt: now() });
  const moved = rebalance();
  local.rebalancedOn = tk; saveLocal();
  const tm = addDays(tk, 1);
  if (state.weeks[mondayK(tm)] || mondayK(tm) === mondayK(tk)) generateWeek(mondayK(tm), tm);
  commit();

  openModal(`<h2>Deine Zusammenfassung</h2><div class="summary" id="sumBox"><span class="spin"></span> Wird erstellt …</div>
    <div class="dlg-foot"><button class="btn primary" data-action="closeModal">Fertig</button></div>`);
  const fallback = localSummary(tk, moved);
  let text = fallback;
  try {
    const ses = state.sessions.filter((s) => alive(s) && dkey(s.start) === tk);
    const input = {
      datum: fmtDate(tk, { weekday: 'long', day: 'numeric', month: 'long' }),
      lernminuten: ses.reduce((n, s) => n + s.minutes, 0),
      bloecke: bl.map((b) => ({ fach: (subjectById(b.subjectId) || {}).name, art: KIND[b.kind], titel: b.title, erledigt: b.done, schwierigkeit: b.rating ? RATING[b.rating] : null,
        naechsteWiederholung: b.topicId && topicById(b.topicId) && topicById(b.topicId).nextReview ? fmtDate(topicById(b.topicId).nextReview) : null })),
      notizen: ses.map((s) => s.note).filter(Boolean), sonstiges: extra,
      morgen: blocksOn(addDays(tk, 1)).map((b) => `${(subjectById(b.subjectId) || {}).name || ''}: ${b.title}`),
      pruefungen: subjects().filter((s) => s.examDate && s.examDate >= tk).map((s) => `${s.name} in ${daysBetween(tk, s.examDate)} Tagen`),
      verschobeneBloecke: moved, serieTage: streak()
    };
    const r = await ai('daySummary', input);
    if (r && r.text) text = r.text;
  } catch (e) { text = fallback + (loggedIn() ? `\n\n(KI-Zusammenfassung nicht verfügbar: ${e.message})` : ''); }
  state.days[tk] = Object.assign({}, state.days[tk], { summary: text, updatedAt: now() });
  commit();
  const box = $('#sumBox'); if (box) box.textContent = text;
}
function localSummary(tk, moved) {
  const bl = blocksOn(tk), done = bl.filter((b) => b.done);
  const mins = state.sessions.filter((s) => alive(s) && dkey(s.start) === tk).reduce((n, s) => n + s.minutes, 0);
  const lines = [`Heute: ${fmtMin(mins)} gelernt, ${done.length} von ${bl.length} Blöcken erledigt.`];
  const hard = done.filter((b) => b.rating === 'hard');
  if (hard.length) lines.push(`Schwer war: ${hard.map((b) => b.title).join(', ')}.` + (hard.some((b) => b.topicId) ? ' Diese Themen kommen in 3 Tagen nochmal dran.' : ''));
  const easy = done.filter((b) => b.rating === 'easy');
  if (easy.length) lines.push(`Leicht: ${easy.map((b) => b.title).join(', ')}.` + (easy.some((b) => b.topicId) ? ' Wiederholung frühestens in 2 Wochen.' : ''));
  if (moved) lines.push(`${moved} offene${moved === 1 ? 'r Block' : ' Blöcke'} wurde${moved === 1 ? '' : 'n'} auf die nächsten Tage verteilt.`);
  const tm = blocksOn(addDays(tk, 1));
  if (tm.length) lines.push(`Morgen: ${tm.slice(0, 3).map((b) => b.title).join(', ')}${tm.length > 3 ? ' …' : ''}`);
  return lines.join('\n');
}

// Fach anlegen / bearbeiten
function openSubjectDialog(id) {
  const s = id ? subjectById(id) : { color: COLORS[subjects().length % COLORS.length], lecturesPerWeek: 1, exercisesPerWeek: 1, lectureMin: 90, exerciseMin: 120 };
  openModal(`<h2>${id ? 'Fach bearbeiten' : 'Neues Fach'}</h2>
    <div class="row"><input class="field" id="sName" placeholder="z. B. Einführung in die Informatik" value="${esc(s.name || '')}"></div>
    <div class="colors" id="sColors">${COLORS.map((c) => `<button type="button" data-color="${c}" style="background:${c}" class="${c === s.color ? 'sel' : ''}"></button>`).join('')}</div>
    <h4>Prüfung</h4>
    <div class="row"><label class="small muted">Klausurtermin</label><input class="field" type="date" id="sExam" value="${esc(s.examDate || '')}"></div>
    <h4>Wöchentlicher Rhythmus</h4>
    <div class="row"><label class="small muted" style="width:150px">Vorlesung am</label><select id="sDay"><option value="">egal</option>${[1, 2, 3, 4, 5].map((d) => `<option value="${d}" ${s.lectureDay === d ? 'selected' : ''}>${WD[d]}</option>`).join('')}</select></div>
    <div class="row"><label class="small muted" style="width:150px">Vorlesungen / Woche</label><input class="field" type="number" min="0" max="5" id="sLec" value="${s.lecturesPerWeek ?? 1}" style="max-width:80px"><span class="small muted">à</span><input class="field" type="number" min="15" step="15" id="sLecMin" value="${s.lectureMin || 90}" style="max-width:90px"><span class="small muted">min nacharbeiten</span></div>
    <div class="row"><label class="small muted" style="width:150px">Übungsblätter / Woche</label><input class="field" type="number" min="0" max="5" id="sEx" value="${s.exercisesPerWeek ?? 1}" style="max-width:80px"><span class="small muted">à</span><input class="field" type="number" min="15" step="15" id="sExMin" value="${s.exerciseMin || 120}" style="max-width:90px"><span class="small muted">min</span></div>
    <div class="dlg-foot">${id ? `<button class="btn danger" data-action="delSubject" data-id="${id}" style="margin-right:auto">Löschen</button>` : ''}<button class="btn" data-action="closeModal">Abbrechen</button><button class="btn primary" data-action="saveSubject" data-id="${id || ''}">Speichern</button></div>`);
  $('#sColors').addEventListener('click', (e) => { const b = e.target.closest('[data-color]'); if (b) $('#sColors').querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b)); });
  setTimeout(() => $('#sName').focus(), 50);
}
function saveSubject(id) {
  const name = $('#sName').value.trim(); if (!name) { toast('Bitte einen Namen eingeben.'); return; }
  const s = id ? subjectById(id) : { id: uid(), createdAt: now() };
  Object.assign(s, {
    name, color: ($('#sColors .sel') || {}).dataset?.color || COLORS[0], examDate: $('#sExam').value || null,
    lectureDay: Number($('#sDay').value) || null, lecturesPerWeek: Math.max(0, Number($('#sLec').value) || 0), lectureMin: Math.max(15, Number($('#sLecMin').value) || 90),
    exercisesPerWeek: Math.max(0, Number($('#sEx').value) || 0), exerciseMin: Math.max(15, Number($('#sExMin').value) || 120)
  });
  touch(s);
  if (!id) state.subjects.push(s);
  generateWeek(mondayK(todayK()));
  closeModal(); commit();
  toast(id ? 'Gespeichert – Plan aktualisiert.' : 'Fach angelegt – dein Wochenplan wurde erstellt.');
}

// Thema anlegen / bearbeiten
function openTopicDialog(id, sid) {
  const t = id ? topicById(id) : { subjectId: sid };
  const s = subjectById(t.subjectId);
  const seg = ['', 'easy', 'medium', 'hard'].map((r) => `<button type="button" data-r="${r}" class="${(t.rating || '') === r ? 'on' : ''}" ${r ? '' : 'style="font-weight:500"'}>${r ? RATING[r] : 'offen'}</button>`).join('');
  openModal(`<h2>${id ? 'Thema bearbeiten' : 'Neues Thema'}</h2><p class="hint">${esc(s.name)}</p>
    <div class="row"><input class="field" id="tTitle" placeholder="z. B. Rekursion" value="${esc(t.title || '')}"><input class="field" type="number" min="1" id="tLec" placeholder="Nr." value="${t.lecture || ''}" style="max-width:80px" title="Nummer der Vorlesung"></div>
    <h4>Zeit</h4>
    <div class="row"><label class="small muted" style="width:170px">Nacharbeiten</label><input class="field" type="number" min="10" step="5" id="tMin" placeholder="${s.lectureMin || 90}" value="${t.minutes || ''}" style="max-width:100px"><span class="small muted">min</span></div>
    <div class="row"><label class="small muted" style="width:170px">Wiederholen</label><input class="field" type="number" min="10" step="5" id="tRev" placeholder="auto" value="${t.reviewMin || ''}" style="max-width:100px"><span class="small muted">min</span></div>
    <p class="hint">Leer lassen = automatisch. Nacharbeiten: ${t.lecture ? `die Vorlesungszeit (${fmtMin(s.lectureMin || 90)}) wird auf alle Themen von Vorlesung ${t.lecture} aufgeteilt` : `Standardzeit des Fachs (${fmtMin(s.lectureMin || 90)})`}. Wiederholen richtet sich nach der Schwierigkeit: schwer ≈ die Hälfte der Nacharbeitszeit (mind. 30 min), mittel ≈ ein Drittel, leicht ≈ ein Viertel.</p>
    <h4>Schwierigkeit</h4>
    <div class="row"><span class="seg" id="tSeg">${seg}</span></div>
    ${t.nextReview ? `<p class="hint">Nächste Wiederholung: ${fmtDate(t.nextReview, { weekday: 'long', day: 'numeric', month: 'long' })}</p>` : ''}
    <label class="check"><input type="checkbox" id="tCov" ${t.covered ? 'checked' : ''}> Schon nachgearbeitet</label>
    <div class="dlg-foot">${id ? `<button class="btn danger" data-action="delTopic" data-id="${id}" style="margin-right:auto">Löschen</button>` : ''}<button class="btn" data-action="closeModal">Abbrechen</button><button class="btn primary" data-action="saveTopic" data-id="${id || ''}" data-sid="${t.subjectId}">Speichern</button></div>`);
  $('#tSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) $('#tSeg').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
  setTimeout(() => $('#tTitle').focus(), 50);
}
function saveTopic(id, sid) {
  const title = $('#tTitle').value.trim(); if (!title) { toast('Bitte einen Titel eingeben.'); return; }
  let t = id ? topicById(id) : null;
  if (!t) { t = { id: uid(), subjectId: sid, order: topicsOf(sid).reduce((m, x) => Math.max(m, x.order || 0), 0) + 1 }; state.topics.push(t); }
  const rating = ($('#tSeg .on') || {}).dataset?.r || null;
  const covered = $('#tCov').checked;
  const ratingChanged = rating && rating !== t.rating;
  Object.assign(t, { title, lecture: Number($('#tLec').value) || null, minutes: Number($('#tMin').value) || null, reviewMin: Number($('#tRev').value) || null, covered });
  if (ratingChanged) rateTopic(t, rating, todayK());
  else if (!rating) { t.rating = null; }
  if (covered && !t.nextReview) { t.nextReview = addDays(todayK(), 7); t.interval = t.interval || 7; }
  if (!covered && !rating) { t.nextReview = null; t.interval = 0; }
  touch(t);
  syncTopicBlocks(t);
  if (ratingChanged && state.weeks[mondayK(todayK())]) generateWeek(mondayK(todayK()));
  closeModal(); commit();
  toast(ratingChanged ? `Gespeichert – nächste Wiederholung ${fmtDate(t.nextReview)}` : 'Gespeichert.');
}

// Unterlagen → Themen mit KI
function openUpload(sid) {
  const s = subjectById(sid);
  openModal(`<h2>Themen aus Unterlagen</h2><p class="hint">Lade Folien oder Skript als PDF hoch oder füge Text ein (z. B. das Inhaltsverzeichnis). Die KI erstellt daraus die Themenliste für <b>${esc(s.name)}</b>.</p>
    <div class="row"><input type="file" id="upFiles" accept=".pdf,.txt,.md,application/pdf,text/plain" multiple></div>
    <textarea id="upText" placeholder="… oder hier Text einfügen"></textarea>
    <div id="upStatus" class="hint"></div><div id="upResult"></div>
    <div class="dlg-foot"><button class="btn" data-action="closeModal">Abbrechen</button><button class="btn primary" data-action="runUpload" data-id="${sid}" id="upBtn">✨ Themen erstellen</button></div>`);
}
let pdfjsLoading = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  pdfjsLoading = pdfjsLoading || new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    sc.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; res(window.pdfjsLib); };
    sc.onerror = () => rej(new Error('PDF-Leser konnte nicht geladen werden (Internet?)'));
    document.head.appendChild(sc);
  });
  return pdfjsLoading;
}
async function extractText(file) {
  if (!/pdf$/i.test(file.name) && file.type !== 'application/pdf') return file.text();
  const lib = await loadPdfJs();
  const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  let out = '';
  for (let i = 1; i <= pdf.numPages && out.length < 150000; i++) {
    const c = await (await pdf.getPage(i)).getTextContent();
    out += `\n[Seite ${i}] ` + c.items.map((x) => x.str).join(' ').replace(/\s+/g, ' ');
  }
  return out;
}
let pendingTopics = [];
async function runUpload(sid) {
  const s = subjectById(sid), st = $('#upStatus'), btn = $('#upBtn');
  btn.disabled = true;
  try {
    let text = $('#upText').value;
    const files = [...$('#upFiles').files];
    for (const f of files) { st.innerHTML = `<span class="spin"></span> Lese ${esc(f.name)} …`; text += `\n\n=== ${f.name} ===\n` + await extractText(f); }
    if (text.trim().length < 30) throw new Error('Bitte eine Datei auswählen oder Text einfügen.');
    st.innerHTML = '<span class="spin"></span> KI erstellt die Themenliste …';
    const r = await ai('topics', `Fach: ${s.name}\n\n${text.slice(0, 110000)}`);
    const j = parseJSON(r.text);
    pendingTopics = (j && j.topics || []).filter((t) => t && t.title);
    if (!pendingTopics.length) throw new Error('Die KI hat keine Themen gefunden.');
    st.textContent = `${pendingTopics.length} Themen gefunden. Abwählen, was nicht passt:`;
    $('#upResult').innerHTML = pendingTopics.map((t, i) => `<label class="check" style="padding:8px 10px;font-size:14px"><input type="checkbox" checked data-pt="${i}"> ${t.lecture ? t.lecture + '. ' : ''}${esc(t.title)}</label>`).join('');
    btn.textContent = 'Übernehmen'; btn.dataset.action = 'acceptTopics'; btn.disabled = false;
  } catch (e) { st.innerHTML = `<span class="danger">${esc(e.message)}</span>`; btn.disabled = false; }
}
function acceptTopics(sid) {
  const chosen = pendingTopics.filter((_, i) => document.querySelector(`[data-pt="${i}"]`).checked);
  let order = topicsOf(sid).reduce((m, t) => Math.max(m, t.order || 0), 0);
  chosen.forEach((t) => state.topics.push({ id: uid(), subjectId: sid, title: String(t.title).slice(0, 120), lecture: Number(t.lecture) || null, order: ++order, covered: false, updatedAt: now() }));
  generateWeek(mondayK(todayK()));
  closeModal(); commit(); toast(`${chosen.length} Themen übernommen – der Plan nutzt sie ab jetzt.`);
}

// Eigener Block
function openAddBlock() {
  const tk = todayK(), days = weekDays(local.tab === 'week' ? viewMon : mondayK(tk)).filter((d) => d >= tk);
  openModal(`<h2>Eigener Block</h2>
    <div class="row"><input class="field" id="bTitle" placeholder="z. B. Altklausur 2024 rechnen"></div>
    <div class="row"><select id="bSubj">${subjects().map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}<option value="">Ohne Fach</option></select>
      <select id="bDay">${(days.length ? days : [tk]).map((d) => `<option value="${d}">${fmtDate(d)}</option>`).join('')}</select>
      <input class="field" type="number" id="bMin" value="45" min="5" step="5" style="max-width:90px"><span class="small muted">min</span></div>
    <div class="dlg-foot"><button class="btn" data-action="closeModal">Abbrechen</button><button class="btn primary" data-action="saveBlock">Hinzufügen</button></div>`);
  setTimeout(() => $('#bTitle').focus(), 50);
}

// Einstellungen
function openSettings() { openModal('<div id="settingsBody"></div>'); renderSettings(); }
function renderSettings() {
  const el = $('#settingsBody'); if (!el) return;
  const st = state.settings;
  el.innerHTML = `<h2>Einstellungen</h2>
    <h4>Konto & Synchronisierung</h4>
    ${loggedIn() ? `<p class="hint">Angemeldet als <b>${esc(auth.email)}</b>. ${sync.status === 'error' ? `<span class="danger">Fehler: ${esc(sync.msg)}</span>` : sync.last ? 'Zuletzt synchronisiert ' + new Date(sync.last).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr.' : ''}</p>
      <div class="row"><button class="btn sm" data-action="syncNow">Jetzt synchronisieren</button><button class="btn sm" data-action="logout">Abmelden</button></div>`
    : `${CFG.supabaseUrl ? '' : `<div class="row"><input class="field" id="sbUrl" placeholder="Supabase-URL (https://….supabase.co)" value="${esc(auth.url)}" autocapitalize="off" autocorrect="off"></div>
      <div class="row"><input class="field" id="sbKey" placeholder="anon / publishable Key" value="${esc(auth.key)}" autocapitalize="off" autocorrect="off"></div>`}
      <div class="row"><input class="field" id="sbEmail" type="email" placeholder="E-Mail" value="${esc(auth.email)}" autocapitalize="off"></div>
      <div class="row"><input class="field" id="sbPw" type="password" placeholder="Passwort (mind. 6 Zeichen)"></div>
      <div class="row"><button class="btn primary" data-action="login">Anmelden</button><button class="btn" data-action="signup">Konto erstellen</button></div>
      <p class="hint" id="authMsg">${esc(sync.status === 'error' ? sync.msg : '')}</p>`}

    <h4>Mitteilungen</h4>
    <p class="hint">Erinnert dich ans Lernen, meldet sich, wenn die Pause vorbei ist, und hakt nach, wenn du die Pause überziehst. Muss auf jedem Gerät einmal aktiviert werden.</p>
    <div class="row"><button class="btn sm primary" data-action="enablePush">Auf diesem Gerät aktivieren</button><button class="btn sm" data-action="testPush">Test senden</button></div>
    <div class="row"><label class="small muted" style="width:170px">Lern-Erinnerung um</label><input class="field" type="time" id="setRemind" value="${esc(st.remindAt)}" style="max-width:130px"></div>
    <div class="row"><label class="small muted" style="width:170px">„Tag abschließen“ um</label><input class="field" type="time" id="setClose" value="${esc(st.closeAt)}" style="max-width:130px"></div>

    <h4>Lernzeit pro Tag (Stunden)</h4>
    <div class="cap">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label>${WD[d]}<input class="field" type="number" min="0" max="12" step="0.5" data-cap="${d}" value="${(st.capacity[d] || 0) / 60}"></label>`).join('')}</div>
    <p class="hint">Danach verteilt Study die Blöcke. Mehr als geplant passt? Dann wird der Tag rot markiert.</p>

    <h4>Checkliste vor jeder Lernphase</h4>
    <div id="chkList">${(st.checklist || []).map((c, i) => `<div class="row"><input class="field" data-cl="${i}" value="${esc(c)}"><button class="mini" data-action="delChk" data-i="${i}">×</button></div>`).join('')}</div>
    <button class="btn sm" data-action="addChk">+ Punkt</button>

    <h4>Timer</h4>
    <label class="check"><input type="checkbox" id="setWake" ${local.wake ? 'checked' : ''}> Bildschirm während der Lernphase anlassen</label>
    <label class="check"><input type="checkbox" id="setSound" ${local.sound ? 'checked' : ''}> Ton am Ende einer Phase</label>

    <h4>KI-Kosten</h4>
    <p class="hint" id="aiUsage">${loggedIn() ? '<span class="spin"></span>' : 'Nach der Anmeldung siehst du hier deine KI-Kosten im Monat.'}</p>

    <h4>Backup</h4>
    <div class="row"><button class="btn sm" data-action="export">Daten exportieren</button><label class="btn sm">Importieren<input type="file" id="importFile" accept="application/json" hidden></label></div>
    <div class="dlg-foot"><button class="btn primary" data-action="closeModal">Fertig</button></div>`;
  if (loggedIn()) ai('usage', {}).then((u) => { const x = $('#aiUsage'); if (x) x.textContent = `Diesen Monat: ${u.spent.toFixed(2).replace('.', ',')} $ von maximal ${u.limit} $ (${u.calls} Anfragen). Bei Erreichen der Grenze pausiert die KI automatisch.`; })
    .catch((e) => { const x = $('#aiUsage'); if (x) x.textContent = 'Nicht abrufbar: ' + e.message; });
}
function saveSettingsFromForm() {
  const st = state.settings;
  const capEls = document.querySelectorAll('[data-cap]');
  if (!capEls.length) return;
  const capacity = {}; capEls.forEach((x) => { capacity[x.dataset.cap] = Math.round(Math.max(0, Number(x.value) || 0) * 60); });
  const checklist = [...document.querySelectorAll('[data-cl]')].map((x) => x.value.trim()).filter(Boolean);
  state.settings = Object.assign({}, st, { capacity, checklist, remindAt: $('#setRemind').value || '16:00', closeAt: $('#setClose').value || '21:00', updatedAt: now() });
  commit();
}
async function doAuth(kind) {
  if (!CFG.supabaseUrl) { auth.url = $('#sbUrl').value.trim(); auth.key = $('#sbKey').value.trim(); }
  auth.email = $('#sbEmail').value.trim();
  const pw = $('#sbPw').value, msg = $('#authMsg');
  if (!auth.url || !auth.key || !auth.email || !pw) { msg.textContent = 'Bitte alle Felder ausfüllen.'; return; }
  save(KEY.auth, auth);
  msg.innerHTML = '<span class="spin"></span>';
  try {
    if (kind === 'signup') {
      const d = await api('/auth/v1/signup', { method: 'POST', body: { email: auth.email, password: pw }, token: false });
      if (d && d.access_token) setSession(d);
      else { msg.textContent = 'Konto erstellt. Bestätige den Link in der E-Mail und tippe dann auf „Anmelden“.'; return; }
    } else {
      setSession(await api('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: auth.email, password: pw }, token: false }));
    }
    toast('Angemeldet ✅'); await syncNow(); renderSettings(); scheduleDailyReminders(true);
  } catch (e) { msg.innerHTML = `<span class="danger">${esc(/invalid login/i.test(e.message) ? 'E-Mail oder Passwort falsch.' : /not confirmed/i.test(e.message) ? 'Bitte zuerst den Link in der Bestätigungs-E-Mail anklicken.' : e.message)}</span>`; }
}

/* ---------- Events ---------- */
document.addEventListener('click', async (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) { local.tab = tab.dataset.tab; saveLocal(); render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('[data-action]'); if (!el || el.tagName === 'INPUT') return;
  const a = el.dataset.action, id = el.dataset.id;
  switch (a) {
    case 'start': openStartDialog(); break;
    case 'startBlock':
      if (timer.phase === 'focus' || timer.phase === 'break') { toast('Es läuft schon eine Phase.'); break; }
      openStartDialog(id); break;
    case 'go': { const bid = $('#startBlock').value, goal = $('#startGoal').value.trim(); closeModal(); startFocus(bid, goal); break; }
    case 'pause': pauseTimer(); break;
    case 'resume': resumeTimer(); break;
    case 'stop': if (confirm('Lernphase beenden? Die bisherige Zeit wird gespeichert.')) stopFocus(); break;
    case 'skipBreak': skipBreak(); break;
    case 'finish': finishDay(); break;
    case 'step': setDuration(el.dataset.k, state.settings[el.dataset.k] + Number(el.dataset.d)); break;
    case 'saveNote': {
      const s = state.sessions.find((x) => x.id === id);
      if (s) { s.note = $('#noteText').value.trim(); touch(s); const b = state.blocks.find((x) => x.id === s.blockId); const dn = $('#noteDone'); if (b && dn && dn.checked) { b.done = true; touch(b); } }
      closeModal(); commit(); break;
    }
    case 'toggleBlock': { const b = state.blocks.find((x) => x.id === id); if (b) { b.done = !b.done; touch(b); commit(); } break; }
    case 'moveBlock': { const b = state.blocks.find((x) => x.id === id); if (b) { if (!b.movedFrom) b.movedFrom = b.date; b.date = addDays(b.date < todayK() ? todayK() : b.date, 1); touch(b); commit(); toast(`Verschoben auf ${fmtDate(b.date)}.`); } break; }
    case 'delBlock': { const b = state.blocks.find((x) => x.id === id); if (b && confirm(`„${b.title}“ aus dem Plan entfernen?`)) { b.deleted = true; touch(b); commit(); } break; }
    case 'addBlock': if (!subjects().length) { openSubjectDialog(); break; } openAddBlock(); break;
    case 'saveBlock': {
      const title = $('#bTitle').value.trim(); if (!title) { toast('Bitte einen Titel eingeben.'); break; }
      state.blocks.push(newBlock({ kind: 'custom', title, subjectId: $('#bSubj').value || null, date: $('#bDay').value, minutes: Math.max(5, Number($('#bMin').value) || 45) }));
      closeModal(); commit(); break;
    }
    case 'closeDay': openCloseDay(); break;
    case 'submitDay': submitDay(); break;
    case 'prevWeek': viewMon = addDays(viewMon, -7); renderWeek(); break;
    case 'nextWeek': viewMon = addDays(viewMon, 7); renderWeek(); break;
    case 'thisWeek': viewMon = mondayK(todayK()); renderWeek(); break;
    case 'regen':
      if (!subjects().length) { openSubjectDialog(); break; }
      generateWeek(local.tab === 'week' ? viewMon : mondayK(todayK())); commit(); toast('Plan neu berechnet.'); break;
    case 'weekTips': {
      const box = $('#tipsText'); box.innerHTML = '<span class="spin"></span> KI denkt nach …';
      try {
        const plan = weekDays(viewMon).map((d) => ({ tag: fmtDate(d), stunden: cap(d) / 60, bloecke: blocksOn(d).map((b) => `${(subjectById(b.subjectId) || {}).name || ''} – ${KIND[b.kind]}: ${b.title} (${b.minutes} min)${b.done ? ' ✓' : ''}`) }));
        const r = await ai('weekTips', { plan, pruefungen: subjects().filter((s) => s.examDate).map((s) => `${s.name}: ${s.examDate}`), schwereThemen: state.topics.filter((t) => alive(t) && t.rating === 'hard').map((t) => t.title) });
        const j = parseJSON(r.text);
        box.innerHTML = j && j.tips ? '<ul style="margin:0;padding-left:18px;line-height:1.6">' + j.tips.map((t) => `<li>${esc(t)}</li>`).join('') + '</ul>' : esc(r.text);
      } catch (err) { box.innerHTML = `<span class="danger">${esc(err.message)}</span>`; }
      break;
    }
    case 'newSubject': openSubjectDialog(); break;
    case 'editSubject': openSubjectDialog(id); break;
    case 'saveSubject': saveSubject(id); break;
    case 'delSubject': {
      const s = subjectById(id);
      if (s && confirm(`Fach „${s.name}“ mit allen Themen und geplanten Blöcken löschen?`)) {
        touch(Object.assign(s, { deleted: true }));
        state.topics.forEach((t) => { if (t.subjectId === id) touch(Object.assign(t, { deleted: true })); });
        state.blocks.forEach((b) => { if (b.subjectId === id && !b.done) touch(Object.assign(b, { deleted: true })); });
        closeModal(); commit();
      }
      break;
    }
    case 'addTopic': openTopicDialog(null, id); break;
    case 'editTopic': openTopicDialog(id); break;
    case 'saveTopic': saveTopic(id, el.dataset.sid); break;
    case 'delTopic': {
      const t = topicById(id);
      if (t && confirm(`Thema „${t.title}“ löschen?`)) {
        touch(Object.assign(t, { deleted: true }));
        state.blocks.forEach((b) => { if (alive(b) && !b.done && b.topicId === id) touch(Object.assign(b, { deleted: true })); });
        closeModal(); commit();
      }
      break;
    }
    case 'uploadTopics': openUpload(id); break;
    case 'runUpload': runUpload(id); break;
    case 'acceptTopics': acceptTopics(id); break;
    case 'settings': openSettings(); break;
    case 'closeModal': saveSettingsFromForm(); closeModal(); break;
    case 'login': doAuth('login'); break;
    case 'signup': doAuth('signup'); break;
    case 'syncNow': await syncNow(); renderSettings(); break;
    case 'logout': if (confirm('Abmelden? Deine Daten bleiben auf diesem Gerät.')) { auth.access = auth.refresh = auth.userId = ''; save(KEY.auth, auth); setSync('off'); renderSettings(); render(); } break;
    case 'enablePush': enablePush(); break;
    case 'testPush': try { const r = await fn('push?action=test', { method: 'POST', body: {} }); toast(r.devices ? `Test an ${r.devices} Gerät(e) gesendet.` : 'Kein Gerät registriert – erst „Aktivieren“ tippen.'); } catch (err) { toast(err.message); } break;
    case 'addChk': saveSettingsFromForm(); state.settings.checklist.push('Neuer Punkt'); touch(state.settings); commit(); renderSettings(); break;
    case 'delChk': saveSettingsFromForm(); state.settings.checklist.splice(Number(el.dataset.i), 1); touch(state.settings); commit(); renderSettings(); break;
    case 'export': {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `study-backup-${todayK()}.json`; link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 2000); break;
    }
  }
});
modal.addEventListener('close', () => { if ($('#settingsBody')) saveSettingsFromForm(); });
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.id === 'inFocus') setDuration('focus', el.value);
  if (el.id === 'inBreak') setDuration('brk', el.value);
  if (el.id === 'setWake') { local.wake = el.checked; saveLocal(); updateWake(); }
  if (el.id === 'setSound') { local.sound = el.checked; saveLocal(); if (el.checked) { unlockAudio(); beep(); } }
  if (el.id === 'importFile') {
    const f = el.files[0]; if (!f) return;
    try { const d = JSON.parse(await f.text()); if (!d || !Array.isArray(d.blocks)) throw 0; state = merge(state, d); commit(); toast('Backup importiert.'); }
    catch { toast('Diese Datei ist kein gültiges Study-Backup.'); }
  }
});
function setDuration(k, v) {
  const [min, max] = k === 'focus' ? [5, 240] : [1, 60];
  v = Math.max(min, Math.min(max, Math.round(Number(v) || 0)));
  state.settings = Object.assign({}, state.settings, { [k]: v, updatedAt: now() });
  commit();
}

let lastDay = todayK();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    tick(); updateWake();
    if (todayK() !== lastDay) { lastDay = todayK(); viewMon = mondayK(lastDay); render(); }
    dailyMaintenance(); scheduleSync(200);
  } else updateWake();
});
window.addEventListener('online', () => scheduleSync(200));
window.addEventListener('storage', (e) => { if (e.key === KEY.state) { state = normalize(load(KEY.state)); render(); } });

/* ---------- Start ---------- */
render();
setInterval(tick, 250);
setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); if (todayK() !== lastDay) { lastDay = todayK(); dailyMaintenance(); render(); } }, 60000);
(async () => { if (loggedIn()) await syncNow(); else setSync('off'); dailyMaintenance(); scheduleDailyReminders(true); })();
updateWake();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
