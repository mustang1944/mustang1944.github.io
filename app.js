/* Russian Cases — exercise app
 * - Reads an Anki .apkg export (legacy format, with scheduling) and finds words due in the next 7 days.
 * - Asks Claude to write each set following prompt.md, with ~80% of content words from those due words.
 * - Keeps sets ready on the phone so practice works offline, and prepares the next set as soon as
 *   one is finished. Once every due word has been practised, new sets draw on the words due next.
 */
'use strict';

/* ---------------- constants ---------------- */
const CASES = ['Nominative', 'Prepositional', 'Accusative', 'Genitive', 'Dative', 'Instrumental'];
const CASE_SHORT = { Nominative: 'Nom', Prepositional: 'Prep', Accusative: 'Acc', Genitive: 'Gen', Dative: 'Dat', Instrumental: 'Instr' };
const SCHEDULE = [
  null,
  ['Nominative', 'Gender, plurals'],
  ['Nominative', 'Adjective/possessive agreement, этот/тот, pronouns'],
  ['Prepositional', 'Singular nouns (-е; -и for -ия/-ие/-ь)'],
  ['Prepositional', 'Adjectives, possessives, pronouns'],
  ['Prepositional', 'Plural (-ах/-ях, -ых/-их), -у forms (в лесу)'],
  ['Prepositional', 'Uses: в/на + place, о + topic, на + transport'],
  [null, 'Bridge: Nom + Prep'],
  ['Accusative', 'Inanimate, feminine -у/-ю, adjectives -ую/-юю'],
  ['Accusative', 'Animate masculine sg (-а/-я, -ого/-его), pronouns'],
  ['Accusative', 'Uses: object, в/на + direction (куда), time (в субботу), через, про'],
  [null, 'Bridge: Nom + Prep + Acc, focus on где/куда pairs'],
  ['Genitive', 'Singular nouns and adjectives'],
  ['Genitive', 'Pronouns, у меня, possession, нет/не было/не будет'],
  ['Genitive', 'Prepositions (из, от, до, без, для, около, после, у, с = from), numbers 2–4'],
  ['Genitive', 'Plural nouns (-ов/-ев, zero ending, -ей, fleeting vowels)'],
  ['Genitive', 'Plural adjectives, 5+/много/мало/сколько, animate acc plural'],
  [null, 'Bridge: 4 cases, focus on numbers and нет'],
  ['Dative', 'Singular nouns and adjectives'],
  ['Dative', 'Pronouns, indirect object, нравится, нужно/надо/можно, age, мне холодно'],
  ['Dative', 'Plural (-ам/-ям, -ым/-им), к, по'],
  [null, 'Bridge: 5 cases, focus on Dat vs Acc (give someone something)'],
  ['Instrumental', 'Singular nouns (-ом/-ем, -ой/-ей, -ью), adjectives'],
  ['Instrumental', 'Pronouns, с + Instr, plural (-ами/-ями, -ыми/-ими)'],
  ['Instrumental', 'Uses: tool, быть/стать/работать + role, заниматься/интересоваться, над/под/перед/за/между'],
  [null, 'Bridge: all 6 cases'],
  [null, 'Review — contrasts: в/на (Prep vs Acc), за/под (Instr vs Acc), с (Gen vs Instr)'],
  [null, 'Review — numbers + cases, dates, ages'],
  [null, 'Review — full pronoun table; его/её/их never change'],
  [null, 'Review — drill the 3 most frequent error types'],
  [null, 'Final test: 50 mixed sentences, all cases, target 80%+']
];
const GATE_DAYS = { 2: 'Nominative', 6: 'Prepositional', 10: 'Accusative', 16: 'Genitive', 20: 'Dative', 24: 'Instrumental' };
const BRIDGE_DAYS = [7, 11, 17, 21, 25];
const MODELS = [
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (recommended)'],
  ['claude-opus-5-5', 'Claude Opus 5.5 (best, slower, costs more)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (fastest, cheapest)']
];
const COVER_DAYS = 5;          // a practised word counts as covered for this many days
const READY_FOR_TODAY = 2;     // sets kept ready for the current roadmap day
const READY_FOR_NEXT = 1;      // sets kept ready for the next roadmap day
const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/';
const DAY_MS = 864e5;

function dayInfo(d) {
  const [cs, focus] = SCHEDULE[d];
  let type = 'isolation';
  if (GATE_DAYS[d]) type = 'gate';
  else if (BRIDGE_DAYS.includes(d)) type = 'bridge';
  else if (d >= 26 && d <= 29) type = 'review';
  else if (d === 30) type = 'final';
  return { day: d, case: cs, focus, type };
}
const TYPE_LABEL = { isolation: 'Isolation', gate: 'Gate day', bridge: 'Bridge', review: 'Review', final: 'Final test' };
function defaultPassed(day) { return CASES.filter(c => +Object.keys(GATE_DAYS).find(k => GATE_DAYS[k] === c) < day); }
function targetCount(type) { return { isolation: 24, gate: 26, bridge: 30, review: 24, final: 45 }[type]; }

/* ---------------- state ---------------- */
const KEY = 'russian-cases.v1';
const blank = () => ({
  settings: { apiKey: '', model: MODELS[0][0] },
  progress: { day: 1, passed: [] },
  vocab: null,        // { importedAt, source, lastReview, notes: [{id, ru, en, pos, gender, dueTs}] }
  coverage: {},       // noteId -> timestamp practised
  queue: [],          // prepared / active sets
  history: [],        // finished sets (summary; the last few keep full data)
  errors: [],         // error log
  onboarded: false
});
let S = load();
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return Object.assign(blank(), s); } catch (e) {}
  return blank();
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('Storage is full — clearing old finished sets'); S.history.forEach(h => delete h.data); localStorage.setItem(KEY, JSON.stringify(S)); }
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------------- helpers ---------------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const hasCyr = s => /[а-яё]/i.test(s);
function stripHtml(s) {
  const d = document.createElement('div');
  d.innerHTML = String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/\[sound:[^\]]*\]/g, '');
  return d.textContent.replace(/\s+/g, ' ').trim();
}
function norm(s) {
  return String(s || '').toLowerCase().replace(/́/g, '').replace(/ё/g, 'е')
    .replace(/[.,!?;:«»"“”„'’()\[\]…]/g, ' ').replace(/[—–-]/g, ' ').replace(/\s+/g, ' ').trim();
}
const plainRu = s => norm(s);
function todayStart() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
function fmtDate(ts) { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
function daysAgo(ts) { return Math.floor((todayStart() - new Date(ts).setHours(0, 0, 0, 0)) / DAY_MS); }
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
}
function sameCases(a, b) { return [...a].sort().join() === [...b].sort().join(); }

/* ---------------- Anki import ---------------- */
async function importApkg(file) {
  if (!window.JSZip) await loadScript(CDN + 'jszip/3.10.1/jszip.min.js');
  if (!window.initSqlJs) await loadScript(CDN + 'sql.js/1.10.3/sql-wasm.js');
  const SQL = await initSqlJs({ locateFile: f => CDN + 'sql.js/1.10.3/' + f });
  const zip = await JSZip.loadAsync(file);
  const entry = zip.file('collection.anki21') || zip.file('collection.anki2');
  if (!entry || (zip.file('collection.anki21b') && !zip.file('collection.anki21')))
    throw new Error('This export uses the new compressed format. In Anki, export again with "Support older Anki versions" ticked.');
  const db = new SQL.Database(new Uint8Array(await entry.async('uint8array')));
  const q = (sql) => { const r = db.exec(sql); return r.length ? r[0].values : []; };
  const [[crt, modelsJson]] = q('select crt, models from col');
  const models = JSON.parse(modelsJson || '{}');
  const fieldIdx = {};
  for (const [mid, m] of Object.entries(models)) {
    const names = m.flds.map(f => f.name.toLowerCase());
    const find = (...ks) => names.findIndex(n => ks.some(k => n === k || n.includes(k)));
    fieldIdx[mid] = { ru: find('russian', 'русск'), en: find('english', 'meaning', 'англ'), pos: find('meta', 'part of speech', 'pos'), gender: find('gender') };
  }
  const notes = new Map();
  for (const [nid, mid, flds, queue, type, due] of q('select n.id, n.mid, n.flds, c.queue, c.type, c.due from cards c join notes n on n.id = c.nid')) {
    if (queue === -1 || queue === 0 || type === 0) continue;     // suspended or never studied
    const dueTs = due > 1e8 ? due * 1000 : (crt + due * 86400) * 1000;
    let n = notes.get(nid);
    if (!n) {
      const f = flds.split('\x1f').map(stripHtml);
      const ix = fieldIdx[mid] || {};
      let ru = ix.ru >= 0 ? f[ix.ru] : '', en = ix.en >= 0 ? f[ix.en] : '';
      if (!hasCyr(ru)) ru = f.find(hasCyr) || '';
      if (!en || hasCyr(en)) en = f.find(x => x && !hasCyr(x)) || '';
      if (!ru) continue;                                         // not a Russian card
      n = { id: String(nid), ru, en, pos: ix.pos >= 0 ? f[ix.pos] : '', gender: ix.gender >= 0 ? f[ix.gender] : '', dueTs };
      notes.set(nid, n);
    }
    n.dueTs = Math.min(n.dueTs, dueTs);
  }
  let lastReview = null;
  try { const r = q('select max(id) from revlog'); lastReview = r[0] && r[0][0]; } catch (e) {}
  db.close();
  if (!notes.size) throw new Error('No studied Russian cards found in this file.');
  return { notes: [...notes.values()], lastReview: lastReview || file.lastModified || Date.now() };
}

function importPasted(text) {
  const notes = [];
  text.split(/\n/).map(l => l.trim()).filter(Boolean).forEach((l, i) => {
    const m = l.split(/\s+[—–-]\s+|\t|\s*=\s*|\s*;\s*/);
    const ru = (m[0] || '').trim(), en = (m.slice(1).join(' ; ') || '').trim();
    if (hasCyr(ru)) notes.push({ id: 'p' + i + '_' + plainRu(ru), ru, en, pos: '', gender: '', dueTs: todayStart() });
  });
  if (!notes.length) throw new Error('No Russian words found. Use one word per line, like: книга — book');
  return { notes, lastReview: Date.now() };
}

function setVocab(res, source) {
  S.vocab = { importedAt: Date.now(), source, lastReview: res.lastReview, notes: res.notes };
  // Prepared sets keep their words; nothing else to reset.
  save();
}

/* ---------------- word pool & coverage ---------------- */
function isCovered(id) { const t = S.coverage[id]; return t && Date.now() - t < COVER_DAYS * DAY_MS; }
function dueWeek() {
  if (!S.vocab) return [];
  const limit = todayStart() + 7 * DAY_MS;
  return S.vocab.notes.filter(n => n.dueTs < limit).sort((a, b) => a.dueTs - b.dueTs);
}
function reservedIds(exceptId) {
  const r = new Set();
  S.queue.filter(s => s.id !== exceptId && s.status !== 'done').forEach(s => s.targets.forEach(t => r.add(t)));
  return r;
}
function coverageStats() {
  const due = dueWeek();
  const covered = due.filter(n => isCovered(n.id)).length;
  return { due: due.length, covered, left: due.length - covered };
}
function pickTargets(n) {
  const reserved = reservedIds();
  const ok = x => !isCovered(x.id) && !reserved.has(x.id);
  const week = dueWeek();
  const weekIds = new Set(week.map(x => x.id));
  const A = week.filter(ok);
  const B = S.vocab.notes.filter(x => !weekIds.has(x.id) && ok(x)).sort((a, b) => a.dueTs - b.dueTs);
  const C = S.vocab.notes.filter(x => !reserved.has(x.id) && isCovered(x.id)).sort((a, b) => S.coverage[a.id] - S.coverage[b.id]);
  const picked = [...A, ...B, ...C].slice(0, n);
  return { picked, fromDue: Math.min(A.length, n), extended: A.length < n };
}

/* ---------------- generation ---------------- */
let PROMPT_MD = null;
async function promptMd() {
  if (!PROMPT_MD) PROMPT_MD = await (await fetch('prompt.md')).text();
  return PROMPT_MD;
}
const APP_RULES = `
## App output rules (these replace the "Output format" section above)
You are writing for an interactive phone app, not a document. Return everything through the save_exercises tool.
- There is no separate answer key: put each item's answer, case and reason in that item's own fields.
- Every item has one intended answer. Put other fully correct answers in "alternatives" (other natural word orders, ты/вы variants, likely synonyms).
- Item types:
  - "fill": the prompt contains ___ for exactly one gap, with the base form in brackets after it, e.g. "Я живу в ___ (Москва)." "answer" is only what goes in the gap.
  - "transform": the prompt gives a phrase and a target frame, e.g. "новая книга → о ___". "answer" is the full transformed phrase as it fills the frame, e.g. "новой книге".
  - "choice": 2–4 "options"; "answer" is one of the options, copied exactly.
  - "translate": an English prompt; "answer" is one natural Russian sentence. Clear up ambiguity in brackets inside the prompt: (ты)/(вы), (female speaker), [use на].
- No stress marks anywhere except the word bank. Write ё where it belongs.
- "case" is Nom, Prep, Acc, Gen, Dat or Instr, or several joined with "+" (e.g. "Acc+Prep"). "reason" is 3–8 words, like "Gen — after нет".
- Section kinds: "warmup", "drill", "mixed" (the 10-sentence mixed block), "gate" (the gate quiz), "bridge", "review", "final".
- Gate quiz items each carry gate_part: endings (8), pronouns (4), use (4), translation (4).
- The explanation is only for isolation and gate days; leave it out on other days.
- Section instructions: one short line.
- anki_words_used: every ANKI_WORDS entry you used, copied exactly as given (the Russian part only).`;

const TOOL = {
  name: 'save_exercises',
  description: "Save the day's exercise set for the app.",
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short title, e.g. "Prepositional — singular nouns"' },
      word_bank: { type: 'array', description: 'New words only (not from ANKI_WORDS). Stress-mark multi-syllable words.',
        items: { type: 'object', properties: { ru: { type: 'string' }, en: { type: 'string' }, gender: { type: 'string', description: 'm, f, n or pl for nouns; empty otherwise' } }, required: ['ru', 'en'] } },
      explanation: { type: 'object', properties: {
        title: { type: 'string' }, intro: { type: 'string', description: '1–3 sentences' },
        table: { type: 'object', properties: { headers: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } } },
        examples: { type: 'array', items: { type: 'object', properties: { ru: { type: 'string' }, en: { type: 'string' } }, required: ['ru', 'en'] } } } },
      sections: { type: 'array', items: { type: 'object', properties: {
        kind: { type: 'string', enum: ['warmup', 'drill', 'mixed', 'gate', 'bridge', 'review', 'final'] },
        title: { type: 'string' }, instructions: { type: 'string' },
        items: { type: 'array', items: { type: 'object', properties: {
          type: { type: 'string', enum: ['fill', 'transform', 'choice', 'translate'] },
          prompt: { type: 'string' }, options: { type: 'array', items: { type: 'string' } },
          answer: { type: 'string' }, alternatives: { type: 'array', items: { type: 'string' } },
          case: { type: 'string' }, reason: { type: 'string' },
          gate_part: { type: 'string', enum: ['endings', 'pronouns', 'use', 'translation'] } },
          required: ['type', 'prompt', 'answer', 'case', 'reason'] } } },
        required: ['kind', 'title', 'items'] } },
      anki_words_used: { type: 'array', items: { type: 'string' } }
    },
    required: ['title', 'word_bank', 'sections', 'anki_words_used']
  }
};

function errorLogText() {
  const e = S.errors.slice(-15);
  if (!e.length) return 'none';
  const kind = { case: 'wrong case', ending: 'right case, wrong ending', other: 'other mistake' };
  return '\n' + e.map(x => `  - ${kind[x.kind]}: "${x.prompt}" → expected "${x.expected}" (${x.case}), learner wrote "${x.given || '—'}"`).join('\n');
}
function topErrorTypes() {
  const c = {};
  S.errors.forEach(x => { if (x.kind !== 'other') { const k = `${x.case} — ${x.kind === 'case' ? 'wrong case' : 'right case, wrong ending'}`; c[k] = (c[k] || 0) + 1; } });
  return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 3);
}

function buildUserMessage(spec, targets, setNo, extended) {
  const info = dayInfo(spec.day);
  const words = targets.map(n => `  - ${n.ru} — ${n.en}${n.pos || n.gender ? ` [${[n.pos, n.gender].filter(Boolean).join('; ')}]` : ''}`).join('\n');
  let extra = '';
  if (spec.day === 29) {
    const top = topErrorTypes();
    extra += `\n- TOP ERROR TYPES (from the whole log): ${top.length ? top.map(([k, n]) => `${k} (${n}×)`).join('; ') : 'not enough data — use the most common learner errors for these cases'}`;
  }
  if (setNo > 1) extra += `\n- This is extra practice set #${setNo} for this day: use fresh sentences, not ones from earlier sets.`;
  if (extended) extra += `\n- Note: the learner has already practised all words due this week, so this list continues with words due soon after.`;
  return `## Today's input
- DAY: ${spec.day} — ${TYPE_LABEL[info.type]}${info.case ? ', ' + info.case : ''}. Focus: ${info.focus}
- ANKI_WORDS (about 80% of content words must come from this list):
${words}
- PASSED_CASES: ${spec.passed.length ? spec.passed.join(', ') : 'none yet'}
- ERROR_LOG: ${errorLogText()}${extra}

Write the full day's content now and return it with save_exercises.`;
}

async function callClaude(system, user, onProgress) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-api-key': S.settings.apiKey,
      'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: S.settings.model, max_tokens: 20000, stream: true, system,
      tools: [TOOL], tool_choice: { type: 'tool', name: 'save_exercises' },
      messages: [{ role: 'user', content: user }]
    })
  });
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) {}
    if (res.status === 401) msg = 'The API key was rejected. Check it in Settings.';
    throw new Error(msg);
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', json = '', stop = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      let ev; try { ev = JSON.parse(line.slice(5)); } catch (e) { continue; }
      if (ev.type === 'content_block_delta' && ev.delta.type === 'input_json_delta') { json += ev.delta.partial_json; onProgress && onProgress(json); }
      else if (ev.type === 'message_delta' && ev.delta) stop = ev.delta.stop_reason || stop;
      else if (ev.type === 'error') throw new Error(ev.error && ev.error.message || 'API error');
    }
  }
  if (stop === 'max_tokens') throw new Error('The set came out too long and was cut off. It will be retried.');
  return JSON.parse(json);
}

function validateSet(d) {
  if (!d || !Array.isArray(d.sections)) throw new Error('Malformed set');
  d.sections = d.sections.filter(s => s && Array.isArray(s.items) && s.items.length);
  d.sections.forEach(s => s.items = s.items.filter(it => it && it.prompt && it.answer).map(it => {
    if (it.type === 'choice' && (!Array.isArray(it.options) || it.options.length < 2)) it.type = 'transform';
    if (it.type === 'choice' && !it.options.includes(it.answer)) it.options.push(it.answer);
    return it;
  }));
  if (!d.sections.reduce((a, s) => a + s.items.length, 0)) throw new Error('The set had no items');
  d.word_bank = d.word_bank || []; d.anki_words_used = d.anki_words_used || [];
  return d;
}

const gen = { busy: false, label: '', items: 0, error: null, retryAt: 0 };
function specsWanted() {
  const out = [];
  const { day, passed } = S.progress;
  const live = s => s.status !== 'done';
  const count = (d, p) => S.queue.filter(s => live(s) && s.day === d && sameCases(s.passed, p)).length;
  for (let k = count(day, passed); k < READY_FOR_TODAY; k++) out.push({ day, passed: [...passed] });
  if (day < 30) {
    const info = dayInfo(day);
    const nextPassed = info.type === 'gate' && !passed.includes(info.case) ? [...passed, info.case] : [...passed];
    for (let k = count(day + 1, nextPassed); k < READY_FOR_NEXT; k++) out.push({ day: day + 1, passed: nextPassed });
  }
  return out;
}
function pruneQueue() {
  const { day, passed } = S.progress;
  const info = dayInfo(day);
  const nextPassed = info.type === 'gate' && !passed.includes(info.case) ? [...passed, info.case] : passed;
  S.queue = S.queue.filter(s => s.status === 'active' ||
    (s.day === day && sameCases(s.passed, passed)) || (s.day === day + 1 && sameCases(s.passed, nextPassed)));
  save();
}
async function ensureQueue(force) {
  if (gen.busy || !S.settings.apiKey || !S.vocab || !navigator.onLine) return;
  if (!force && Date.now() < gen.retryAt) return;
  const specs = specsWanted();
  if (!specs.length) return;
  const spec = specs[0];
  const info = dayInfo(spec.day);
  const setNo = S.history.filter(h => h.day === spec.day).length + S.queue.filter(s => s.day === spec.day).length + 1;
  const { picked, extended } = pickTargets(targetCount(info.type));
  if (!picked.length) return;
  gen.busy = true; gen.error = null; gen.items = 0;
  gen.label = `Day ${spec.day}${spec.day === S.progress.day ? '' : ' (next day)'}`;
  refreshStatus();
  try {
    const system = (await promptMd()) + '\n' + APP_RULES;
    const data = validateSet(await callClaude(system, buildUserMessage(spec, picked, setNo, extended), j => {
      const n = (j.match(/"prompt"/g) || []).length; if (n !== gen.items) { gen.items = n; refreshStatus(); }
    }));
    S.queue.push({ id: uid(), day: spec.day, passed: spec.passed, setNo, extended, createdAt: Date.now(),
      targets: picked.map(n => n.id), data, status: 'ready', pos: 0, answers: {} });
    save();
    gen.busy = false;
    refreshStatus();
    ensureQueue();                       // keep going until the queue is full
  } catch (e) {
    gen.busy = false; gen.error = e.message || String(e); gen.retryAt = Date.now() + 60e3;
    refreshStatus();
  }
}
window.addEventListener('online', () => ensureQueue(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden) ensureQueue(); });

/* ---------------- session logic ---------------- */
function currentSet() {
  const { day, passed } = S.progress;
  return S.queue.find(s => s.status === 'active') ||
    S.queue.find(s => s.status === 'ready' && s.day === day && sameCases(s.passed, passed));
}
function steps(set) {
  const d = set.data, out = [];
  if (d.word_bank.length || (d.explanation && (d.explanation.table || d.explanation.examples))) out.push({ kind: 'intro' });
  let n = 0;
  d.sections.forEach((sec, si) => sec.items.forEach((it, ii) => out.push({ kind: 'item', sec, si, ii, it, n: n++ })));
  return out;
}
function itemTotal(set) { return set.data.sections.reduce((a, s) => a + s.items.length, 0); }
function checkAnswer(it, given) {
  const g = norm(given);
  if (!g) return false;
  return [it.answer, ...(it.alternatives || [])].some(a => norm(a) === g);
}
function gateResult(set) {
  const parts = { endings: [0, 0], pronouns: [0, 0], use: [0, 0], translation: [0, 0] };
  let score = 0, total = 0;
  steps(set).filter(s => s.kind === 'item' && s.sec.kind === 'gate').forEach(s => {
    const a = set.answers[s.n]; const ok = a && a.correct;
    total++; if (ok) score++;
    const p = parts[s.it.gate_part] ? s.it.gate_part : null;
    if (p) { parts[p][1]++; if (ok) parts[p][0]++; }
  });
  const zero = Object.entries(parts).filter(([, v]) => v[1] > 0 && v[0] === 0).map(([k]) => k);
  const need = Math.ceil(total * 13 / 20);
  return { score, total, parts, zero, need, passed: total > 0 && score >= need && !zero.length };
}
function finishSet(set) {
  set.status = 'done';
  const total = itemTotal(set);
  const correct = Object.values(set.answers).filter(a => a.correct).length;
  // mark the Anki words this set used as practised
  const byRu = new Map(S.vocab ? S.vocab.notes.map(n => [plainRu(n.ru), n.id]) : []);
  const now = Date.now();
  (set.data.anki_words_used || []).forEach(w => { const id = byRu.get(plainRu(w)); if (id) S.coverage[id] = now; });
  set.targets.forEach(id => {
    if (S.coverage[id] === now) return;
    const n = S.vocab && S.vocab.notes.find(x => x.id === id);
    if (n && setMentions(set, n.ru)) S.coverage[id] = now;
  });
  const info = dayInfo(set.day);
  const entry = { id: set.id, day: set.day, type: info.type, date: now, correct, total, data: set.data, answers: set.answers };
  if (info.type === 'gate') entry.gate = gateResult(set);
  S.history.push(entry);
  S.history.slice(0, -8).forEach(h => { delete h.data; delete h.answers; });   // keep full data for the last 8 sets
  S.queue = S.queue.filter(s => s.id !== set.id);
  save();
  return entry;
}
function setMentions(set, ru) {
  // fallback coverage check: the word's stem appears in an answer
  const w = plainRu(ru).split(' ')[0];
  if (w.length < 3) return false;
  const stem = w.slice(0, Math.max(3, w.length - 2));
  return set.data.sections.some(s => s.items.some(it => norm(it.answer).includes(stem)));
}
function advanceDay(to) {
  S.progress.day = Math.min(30, to);
  pruneQueue(); save();
}

/* ---------------- views ---------------- */
let view = 'home';
function go(v) { view = v; render(); window.scrollTo(0, 0); }
function render() {
  const app = $('#app');
  if (!S.onboarded) { app.innerHTML = vWelcome(); return; }
  app.innerHTML = { home: vHome, session: vSession, settings: vSettings, import: vImport, errors: vErrors, summary: vSummary, history: vHistory }[view]();
  afterRender();
}
function afterRender() {
  const inp = $('#answer'); if (inp) setTimeout(() => inp.focus({ preventScroll: true }), 50);
}
function refreshStatus() { const el = $('#genstatus'); if (el) el.innerHTML = genStatusHtml(); const st = $('#startbox'); if (st) st.innerHTML = startHtml(); }

function vWelcome() {
  return `
  <div class="card hero"><h1>Падежи</h1><p class="muted">Daily Russian case exercises built from your Anki words.</p></div>
  <div class="card">
    <h2>Set up</h2>
    <p class="small muted">Three things, once. You can change them later in Settings.</p>
    <label class="field">1 · Your Anthropic API key</label>
    <input type="password" id="w-key" placeholder="sk-ant-…" autocomplete="off" value="${esc(S.settings.apiKey)}">
    <p class="small muted">Stored only on this phone. Sets are written by Claude through your key.</p>
    <label class="field">2 · Where are you in the 30-day roadmap?</label>
    <select id="w-day">${dayOptions(S.progress.day)}</select>
    <p class="small muted">Passed cases are set from the day you pick; adjust them in Settings.</p>
    <label class="field">3 · Your Anki words</label>
    <p class="small muted">Import comes next.</p>
    <button class="btn primary wide" onclick="App.finishWelcome()">Continue</button>
  </div>`;
}
function dayOptions(sel) {
  let o = '';
  for (let d = 1; d <= 30; d++) { const i = dayInfo(d); o += `<option value="${d}" ${d === sel ? 'selected' : ''}>Day ${d} — ${i.case || TYPE_LABEL[i.type]}${i.type === 'gate' ? ' (gate)' : ''}</option>`; }
  return o;
}

function genStatusHtml() {
  if (!S.settings.apiKey) return `<span class="chip amber">No API key</span> <a href="#" onclick="App.go('settings');return false">Add it in Settings</a>`;
  if (!S.vocab) return `<span class="chip amber">No Anki words yet</span>`;
  if (gen.busy) return `<span class="spinner"></span> Writing a set for ${esc(gen.label)}… ${gen.items ? gen.items + ' items so far' : ''}`;
  if (gen.error) return `<span class="chip red">Couldn't write a set</span> <span class="small">${esc(gen.error)}</span> <button class="btn small" onclick="App.retry()">Retry</button>`;
  if (!navigator.onLine) return `<span class="chip">Offline</span> <span class="small muted">Using sets already on the phone.</span>`;
  const { day } = S.progress;
  const ready = S.queue.filter(s => s.status === 'ready' && s.day === day).length;
  return `<span class="chip green">${ready} set${ready === 1 ? '' : 's'} ready</span> <span class="small muted">The next one is prepared as soon as you finish.</span>`;
}
function startHtml() {
  const set = currentSet();
  if (set) {
    const total = itemTotal(set);
    const done = Object.keys(set.answers).length;
    return `<button class="btn primary wide" onclick="App.start()">${set.status === 'active' ? `Continue (${done}/${total})` : `Start set · ${total} items`}</button>`;
  }
  if (gen.busy) return `<button class="btn wide" disabled><span class="spinner"></span>&nbsp; Preparing your set…</button>`;
  if (!S.vocab) return `<button class="btn primary wide" onclick="App.go('import')">Import Anki words</button>`;
  if (!navigator.onLine) return `<button class="btn wide" disabled>No set on the phone — connect to prepare one</button>`;
  return `<button class="btn primary wide" onclick="App.retry()">Prepare a set</button>`;
}

function vHome() {
  const { day, passed } = S.progress;
  const info = dayInfo(day);
  const cov = coverageStats();
  const pct = cov.due ? Math.round(cov.covered / cov.due * 100) : 0;
  const stale = S.vocab && S.vocab.lastReview && daysAgo(S.vocab.lastReview) >= 2;
  const errs = S.errors.length;
  return `
  <div class="card hero">
    <div class="row spread"><span class="chip">${TYPE_LABEL[info.type]}</span><a href="#" onclick="App.go('settings');return false" style="color:#fff;text-decoration:none;font-size:20px">⚙︎</a></div>
    <h1 style="margin-top:8px">Day ${day}${info.case ? ' · ' + info.case : ''}</h1>
    <p class="muted">${esc(info.focus)}</p>
    <div class="casechips" style="margin-top:8px">${CASES.map(c => `<span class="chip" style="${passed.includes(c) ? '' : 'opacity:.35'}">${CASE_SHORT[c]}${passed.includes(c) ? ' ✓' : ''}</span>`).join('')}</div>
  </div>
  <div id="startbox">${startHtml()}</div>
  <div class="card">
    <div class="row spread"><h3>Due words this week</h3><span class="small muted">${S.vocab ? 'Anki data from ' + fmtDate(S.vocab.lastReview) : ''}</span></div>
    ${S.vocab ? `
      <div class="row spread" style="margin:6px 0"><span><span class="stat">${cov.covered}</span><span class="muted"> / ${cov.due} practised</span></span><span class="small muted">${cov.left ? cov.left + ' left' : 'all covered'}</span></div>
      <div class="bar green"><i style="width:${pct}%"></i></div>
      <p class="small muted" style="margin-top:8px">${cov.left ? 'Each set uses about 80% words from this list, the ones due soonest first.' : 'Every due word is practised, so new sets now use the words due next.'}</p>
      ${stale ? `<p class="small" style="color:var(--amber)">This Anki data is ${daysAgo(S.vocab.lastReview)} days old. Import a fresh export for accurate due words.</p>` : ''}
    ` : `<p class="muted small">Import your Anki export to begin.</p>`}
    <button class="btn wide small" style="margin-top:10px" onclick="App.go('import')">${S.vocab ? 'Import a newer export' : 'Import Anki words'}</button>
  </div>
  <div class="card small" id="genstatus">${genStatusHtml()}</div>
  <div class="grid2">
    <button class="btn" onclick="App.go('errors')">Error log${errs ? ` · ${errs}` : ''}</button>
    <button class="btn" onclick="App.go('history')">History</button>
  </div>`;
}

function vImport() {
  return `
  <div class="top"><button class="btn ghost small" onclick="App.go('home')">‹ Back</button><h2 class="grow">Import Anki words</h2></div>
  <div class="card">
    <h3>From your Anki export (.apkg)</h3>
    <p class="small muted">Use the export your add-on writes each night (anki-latest.apkg). Save it somewhere your iPhone can reach, such as iCloud Drive or OneDrive, then pick it here.</p>
    <input type="file" id="apkg" style="margin:10px 0">
    <button class="btn primary wide" onclick="App.doImportFile()">Import file</button>
    <p class="small muted" id="import-msg"></p>
  </div>
  <div class="card">
    <h3>Or paste words</h3>
    <p class="small muted">One per line, like <span class="ru">книга — book</span>. Pasted words all count as due now.</p>
    <textarea id="paste" lang="ru" placeholder="книга — book&#10;стол — table"></textarea>
    <button class="btn wide" style="margin-top:10px" onclick="App.doImportPaste()">Use these words</button>
  </div>`;
}

function vSettings() {
  const { day, passed } = S.progress;
  return `
  <div class="top"><button class="btn ghost small" onclick="App.go('home')">‹ Back</button><h2 class="grow">Settings</h2></div>
  <div class="card">
    <label class="field">Anthropic API key</label>
    <input type="password" id="s-key" value="${esc(S.settings.apiKey)}" placeholder="sk-ant-…" autocomplete="off">
    <label class="field">Model</label>
    <select id="s-model">${MODELS.map(([v, l]) => `<option value="${v}" ${v === S.settings.model ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <button class="btn primary wide" style="margin-top:12px" onclick="App.saveSettings()">Save</button>
  </div>
  <div class="card">
    <h3>Roadmap position</h3>
    <label class="field">Day</label>
    <select id="s-day" onchange="App.dayChanged()">${dayOptions(day)}</select>
    <label class="field">Passed cases</label>
    <div id="s-passed">${passedChecks(passed)}</div>
    <button class="btn wide" style="margin-top:8px" onclick="App.saveProgress()">Apply</button>
    <p class="small muted">Changing these replaces the sets prepared for the old position.</p>
  </div>
  <div class="card">
    <h3>Prepared sets</h3>
    <p class="small muted">${S.queue.filter(s => s.status === 'ready').length} on the phone.</p>
    <button class="btn wide" onclick="App.rebuild()">Discard and prepare fresh sets</button>
  </div>
  <div class="card">
    <h3>Backup</h3>
    <p class="small muted">Saves progress, error log and words (not your API key) to a file.</p>
    <div class="grid2"><button class="btn" onclick="App.exportBackup()">Save backup</button><button class="btn" onclick="$('#restore').click()">Restore</button></div>
    <input type="file" id="restore" class="hidden" accept=".json,application/json" onchange="App.restoreBackup(this.files[0])">
    <div class="sep"></div>
    <button class="btn danger wide" onclick="App.resetAll()">Erase everything</button>
  </div>`;
}
function passedChecks(passed) {
  return CASES.map(c => `<label class="check"><input type="checkbox" value="${c}" ${passed.includes(c) ? 'checked' : ''}> ${c}</label>`).join('');
}

function vErrors() {
  const kind = { case: 'Wrong case', ending: 'Wrong ending', other: 'Other' };
  const top = topErrorTypes();
  return `
  <div class="top"><button class="btn ghost small" onclick="App.go('home')">‹ Back</button><h2 class="grow">Error log</h2></div>
  ${top.length ? `<div class="card"><h3>Most frequent</h3>${top.map(([k, n]) => `<div class="row spread list-item"><span>${esc(k)}</span><span class="chip red">${n}</span></div>`).join('')}<p class="small muted">The 15 most recent mistakes are sent with each new set as a warm-up.</p></div>` : ''}
  <div class="card">${S.errors.length ? S.errors.slice().reverse().slice(0, 80).map(e => `
    <div class="list-item"><div class="row spread"><span class="chip ${e.kind === 'case' ? 'red' : 'amber'}">${kind[e.kind]} · ${esc(e.case)}</span><span class="small muted">${fmtDate(e.t)}</span></div>
    <p class="small" style="margin-top:6px">${esc(e.prompt)}</p>
    <p class="ru"><b>${esc(e.expected)}</b> <span class="muted small">— you wrote ${esc(e.given || '—')}</span></p></div>`).join('') : '<p class="muted">No mistakes logged yet.</p>'}
  </div>
  ${S.errors.length ? `<button class="btn danger wide" onclick="App.clearErrors()">Clear error log</button>` : ''}`;
}

function vHistory() {
  return `
  <div class="top"><button class="btn ghost small" onclick="App.go('home')">‹ Back</button><h2 class="grow">History</h2></div>
  <div class="card">${S.history.length ? S.history.slice().reverse().map((h, i) => `
    <div class="list-item row spread"><div><b>Day ${h.day}</b> <span class="muted small">${TYPE_LABEL[h.type]} · ${fmtDate(h.date)}</span>
    ${h.gate ? `<br><span class="chip ${h.gate.passed ? 'green' : 'red'}">Gate ${h.gate.score}/${h.gate.total} ${h.gate.passed ? 'passed' : 'not passed'}</span>` : ''}</div>
    <div class="row"><span class="stat" style="font-size:20px">${Math.round(h.correct / h.total * 100)}%</span>${h.data ? `<button class="btn small" onclick="App.showKey('${h.id}')">Key</button>` : ''}</div></div>`).join('') : '<p class="muted">No finished sets yet.</p>'}
  </div>`;
}

/* --- session view --- */
let checked = null;   // {given, correct} for the current item before it is classified
function vSession() {
  const set = currentSet();
  if (!set) return vHome();
  const st = steps(set);
  if (set.pos >= st.length) return vSummary();
  const step = st[set.pos];
  const total = itemTotal(set);
  const done = Object.keys(set.answers).length;
  const head = `
  <div class="top">
    <button class="btn ghost small" onclick="App.go('home')">✕</button>
    <div class="grow"><div class="bar"><i style="width:${Math.round(done / total * 100)}%"></i></div><div class="small muted" style="margin-top:4px">${done}/${total} · Day ${set.day}${set.extended ? ' · includes words due next' : ''}</div></div>
    <button class="btn ghost small" onclick="App.showRef()">Notes</button>
  </div>`;
  if (step.kind === 'intro') return head + introHtml(set.data, true);
  const { sec, it, n } = step;
  const prevSec = set.pos > 0 && st[set.pos - 1].kind === 'item' ? st[set.pos - 1].sec : null;
  const secLabel = { warmup: 'Warm-up', drill: 'Drills', mixed: 'Mixed review', gate: 'Gate quiz', bridge: 'Bridge', review: 'Review', final: 'Final test' }[sec.kind] || '';
  const ans = set.answers[n];
  const showing = ans || checked;
  let body = `<div class="card">
    <div class="row spread"><span class="chip ${sec.kind === 'gate' ? 'red' : ''}">${secLabel}</span><span class="small muted">#${n + 1}</span></div>
    <h3 style="margin-top:8px">${esc(sec.title)}</h3>
    ${(sec !== prevSec && sec.instructions) || it.type === 'translate' ? `<p class="small muted">${esc(sec.instructions || 'Translate into Russian.')}</p>` : ''}
    <div class="prompt ${it.type === 'translate' ? '' : 'ru'}">${promptHtml(it)}</div>`;
  if (it.type === 'choice') {
    body += `<div class="options">${it.options.map((o, k) => {
      let cls = '';
      if (showing) { if (norm(o) === norm(it.answer)) cls = 'right'; else if (norm(o) === norm(showing.given)) cls = 'wrong'; }
      return `<button class="btn opt ${cls}" ${showing ? 'disabled' : ''} onclick="App.choose(${k})">${esc(o)}</button>`;
    }).join('')}</div>`;
  } else if (!showing) {
    body += `<input type="text" class="answer" id="answer" lang="ru" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="${it.type === 'translate' ? 'Russian sentence' : 'Your answer'}" enterkeyhint="done" onkeydown="if(event.key==='Enter'){App.check()}">
      <div class="grid2" style="margin-top:10px"><button class="btn" onclick="App.check(true)">Show answer</button><button class="btn primary" onclick="App.check()">Check</button></div>`;
  } else {
    body += `<p class="ru"><span class="muted small">You wrote:</span> ${esc(showing.given || '—')}</p>`;
  }
  if (showing) {
    const ok = showing.correct;
    body += `<div class="feedback ${ok ? 'ok' : 'no'}">
      <div class="small"><b>${ok ? 'Correct' : 'Answer'}</b></div>
      <div class="ans ru">${esc(it.answer)}</div>
      ${(it.alternatives || []).length ? `<div class="small muted">Also: ${esc(it.alternatives.join(' · '))}</div>` : ''}
      <div class="why">${whyHtml(it)}</div></div>`;
    if (ans) body += `<button class="btn primary wide" onclick="App.next()">Next</button>`;
    else body += `<p class="small muted" style="margin:4px 0 8px">What went wrong? This goes into your error log.</p>
      <div class="grid2"><button class="btn" onclick="App.classify('case')">Wrong case</button><button class="btn" onclick="App.classify('ending')">Right case, wrong ending</button>
      <button class="btn" onclick="App.classify('other')">Other mistake</button><button class="btn" onclick="App.classify('right')">I was right</button></div>`;
  }
  body += `</div>`;
  return head + body;
}
function whyHtml(it) {
  const r = String(it.reason || ''), c = String(it.case || '');
  return c && norm(r).startsWith(norm(c)) ? esc(r) : `<b>${esc(c)}</b> — ${esc(r)}`;
}
function promptHtml(it) {
  const p = esc(it.prompt);
  return it.type === 'fill' ? p.replace(/_{2,}/g, '<span class="blank"></span>') : p;
}
function introHtml(d, withButton) {
  let h = '';
  if (d.explanation && (d.explanation.table || (d.explanation.examples || []).length)) {
    const e = d.explanation;
    h += `<div class="card"><h2>${esc(e.title || d.title)}</h2>${e.intro ? `<p>${esc(e.intro)}</p>` : ''}
    ${e.table && e.table.rows ? `<div style="overflow-x:auto"><table class="endings"><tr>${(e.table.headers || []).map(x => `<th>${esc(x)}</th>`).join('')}</tr>${e.table.rows.map(r => `<tr>${r.map(c => `<td class="ru">${esc(c)}</td>`).join('')}</tr>`).join('')}</table></div>` : ''}
    ${(e.examples || []).map(x => `<p><span class="ru"><b>${esc(x.ru)}</b></span><br><span class="small muted">${esc(x.en)}</span></p>`).join('')}</div>`;
  }
  if (d.word_bank.length) {
    h += `<div class="card"><h3>Word bank</h3><p class="small muted">New words in this set (not from your Anki deck).</p>
      <div class="wb">${d.word_bank.map(w => `<span class="ru"><b>${esc(w.ru)}</b></span><span>${esc(w.en)}</span><span class="g">${esc(w.gender || '')}</span>`).join('')}</div></div>`;
  }
  if (withButton) h += `<button class="btn primary wide" onclick="App.next()">Start exercises</button>`;
  return h;
}

/* --- summary --- */
let lastEntry = null;
function vSummary() {
  const h = lastEntry;
  if (!h) return vHome();
  const info = dayInfo(h.day);
  const pct = Math.round(h.correct / h.total * 100);
  let verdict = '', buttons = '';
  if (h.gate) {
    const g = h.gate;
    verdict = `<div class="card"><h3>Gate quiz</h3>
      <div class="row spread"><span class="stat">${g.score}/${g.total}</span><span class="chip ${g.passed ? 'green' : 'red'}">${g.passed ? 'Passed' : 'Not passed'}</span></div>
      <p class="small muted">Pass mark ${g.need}/${g.total}, and no part may score zero.</p>
      ${Object.entries(g.parts).filter(([, v]) => v[1]).map(([k, v]) => `<div class="row spread list-item"><span>${k[0].toUpperCase() + k.slice(1)}</span><span class="${v[0] ? '' : 'chip red'}">${v[0]}/${v[1]}</span></div>`).join('')}</div>`;
    buttons = g.passed
      ? `<button class="btn primary wide" onclick="App.passGate()">On to Day ${h.day + 1}</button>`
      : `<button class="btn primary wide" onclick="App.go('home')">Repeat Day ${h.day} with a new set</button><p class="small muted" style="text-align:center">The schedule shifts forward until the gate is passed.</p>`;
  } else if (info.type === 'final') {
    verdict = `<div class="card"><h3>Final test</h3><p>${pct >= 80 ? 'You reached the 80% target. Отлично!' : 'Target is 80%. Another final set is ready whenever you want it.'}</p></div>`;
    buttons = `<button class="btn primary wide" onclick="App.go('home')">Done</button>`;
  } else {
    buttons = `<div class="grid2"><button class="btn" onclick="App.go('home')">Another set (Day ${h.day})</button>${h.day < 30 ? `<button class="btn primary" onclick="App.nextDay()">Next day →</button>` : ''}</div>
      ${info.type === 'isolation' ? `<p class="small muted" style="text-align:center">Each case gets 3–5 isolation days. Move on when this feels solid.</p>` : ''}`;
  }
  const mistakes = (h.data ? stepsFromData(h.data) : []).filter(s => h.answers[s.n] && !h.answers[s.n].correct);
  return `
  <div class="card hero"><span class="chip">Day ${h.day} · ${TYPE_LABEL[info.type]}</span><h1 style="margin-top:8px">${h.correct}/${h.total} correct</h1><p class="muted">${pct}% · words in this set are now marked practised</p></div>
  ${verdict}
  ${buttons}
  ${mistakes.length ? `<div class="card"><h3>To review</h3>${mistakes.map(s => `<div class="list-item"><p class="small">${esc(s.it.prompt)}</p><p class="ru"><b>${esc(s.it.answer)}</b></p><p class="why">${whyHtml(s.it)}</p></div>`).join('')}</div>` : ''}
  <button class="btn wide" onclick="App.showKey('${h.id}')">Full answer key</button>`;
}
function stepsFromData(d) { return steps({ data: d }).filter(s => s.kind === 'item'); }

/* ---------------- actions ---------------- */
const App = {
  go,
  finishWelcome() {
    S.settings.apiKey = $('#w-key').value.trim();
    const d = +$('#w-day').value; S.progress = { day: d, passed: defaultPassed(d) };
    S.onboarded = true; save(); go(S.vocab ? 'home' : 'import'); ensureQueue(true);
  },
  async doImportFile() {
    const f = $('#apkg').files[0], msg = $('#import-msg');
    if (!f) { toast('Pick your .apkg file first'); return; }
    msg.innerHTML = '<span class="spinner"></span> Reading the export…';
    try {
      const res = await importApkg(f);
      setVocab(res, f.name);
      const c = coverageStats();
      toast(`${res.notes.length} words imported · ${c.due} due this week`, 3500);
      go('home'); ensureQueue(true);
    } catch (e) { msg.textContent = (e && e.message) || 'Import failed'; }
  },
  doImportPaste() {
    try { const res = importPasted($('#paste').value); setVocab(res, 'pasted'); toast(`${res.notes.length} words added`); go('home'); ensureQueue(true); }
    catch (e) { toast(e.message, 4000); }
  },
  saveSettings() {
    S.settings.apiKey = $('#s-key').value.trim(); S.settings.model = $('#s-model').value;
    save(); toast('Saved'); gen.error = null; ensureQueue(true);
  },
  dayChanged() { $('#s-passed').innerHTML = passedChecks(defaultPassed(+$('#s-day').value)); },
  saveProgress() {
    const passed = [...document.querySelectorAll('#s-passed input:checked')].map(i => i.value);
    S.queue.forEach(s => { if (s.status === 'active') s.status = 'ready'; });
    S.progress = { day: +$('#s-day').value, passed };
    pruneQueue(); toast('Roadmap updated'); go('home'); ensureQueue(true);
  },
  rebuild() { S.queue = S.queue.filter(s => s.status === 'active'); save(); toast('Preparing fresh sets'); go('home'); ensureQueue(true); },
  retry() { gen.error = null; ensureQueue(true); refreshStatus(); },
  start() {
    const set = currentSet(); if (!set) return;
    set.status = 'active'; set.startedAt = set.startedAt || Date.now(); save();
    checked = null; go('session');
    ensureQueue();
  },
  check(reveal) {
    const set = currentSet(); const step = steps(set)[set.pos];
    const given = reveal ? '' : ($('#answer') ? $('#answer').value.trim() : '');
    if (!reveal && !given) { toast('Type an answer, or tap Show answer'); return; }
    const correct = checkAnswer(step.it, given);
    if (correct) { set.answers[step.n] = { given, correct: true }; save(); checked = null; }
    else checked = { given, correct: false };
    render();
  },
  choose(k) {
    const set = currentSet(); const step = steps(set)[set.pos];
    const given = step.it.options[k];
    const correct = norm(given) === norm(step.it.answer);
    if (correct) { set.answers[step.n] = { given, correct: true }; save(); checked = null; }
    else checked = { given, correct: false };
    render();
  },
  classify(kind) {
    const set = currentSet(); const step = steps(set)[set.pos];
    if (kind === 'right') set.answers[step.n] = { given: checked.given, correct: true, overridden: true };
    else {
      set.answers[step.n] = { given: checked.given, correct: false, kind };
      S.errors.push({ t: Date.now(), kind, prompt: step.it.prompt, expected: step.it.answer, given: checked.given, case: step.it.case });
      if (S.errors.length > 300) S.errors = S.errors.slice(-300);
    }
    checked = null; save(); App.next();
  },
  next() {
    const set = currentSet(); if (!set) return go('home');
    checked = null;
    set.pos++;
    if (set.pos >= steps(set).length) { lastEntry = finishSet(set); go('summary'); ensureQueue(true); return; }
    save(); render(); window.scrollTo(0, 0);
  },
  passGate() {
    const h = lastEntry; const c = dayInfo(h.day).case;
    if (c && !S.progress.passed.includes(c)) S.progress.passed.push(c);
    advanceDay(h.day + 1); go('home'); ensureQueue(true);
  },
  nextDay() { advanceDay(S.progress.day + 1); go('home'); ensureQueue(true); },
  showRef() { const set = currentSet(); if (!set) return; openSheet(introHtml(set.data, false) || '<p class="muted">No notes for this set.</p>'); },
  showKey(id) {
    const h = S.history.find(x => x.id === id); if (!h || !h.data) return;
    let html = `<h2>Answer key — Day ${h.day}</h2>`;
    h.data.sections.forEach(sec => {
      html += `<h3 style="margin-top:14px">${esc(sec.title)}</h3>`;
      sec.items.forEach(it => html += `<div class="list-item"><p class="small">${esc(it.prompt)}</p><p class="ru"><b>${esc(it.answer)}</b></p><p class="why">${whyHtml(it)}</p></div>`);
    });
    openSheet(html);
  },
  clearErrors() { if (confirmBox('Clear the whole error log?')) { S.errors = []; save(); render(); } },
  exportBackup() {
    const data = JSON.stringify(Object.assign({}, S, { settings: { model: S.settings.model } }));
    const blob = new Blob([data], { type: 'application/json' });
    const name = `russian-cases-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file] }).catch(() => {});
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); }
  },
  async restoreBackup(f) {
    if (!f) return;
    try { const d = JSON.parse(await f.text()); const key = S.settings.apiKey; S = Object.assign(blank(), d); S.settings.apiKey = key; S.onboarded = true; save(); toast('Backup restored'); go('home'); ensureQueue(true); }
    catch (e) { toast('That file is not a backup from this app'); }
  },
  resetAll() { if (confirmBox('Erase all progress, words and your API key from this phone?')) { localStorage.removeItem(KEY); S = blank(); go('home'); } }
};
window.App = App;
function confirmBox(msg) { return window.confirm(msg); }
function openSheet(html) { $('#sheet-body').innerHTML = html; $('#sheet').classList.remove('hidden'); }
$('#sheet-close').onclick = () => $('#sheet').classList.add('hidden');
$('#sheet').onclick = e => { if (e.target.id === 'sheet') $('#sheet').classList.add('hidden'); };

/* ---------------- boot ---------------- */
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
pruneQueue();
render();
ensureQueue();
