// Ava Voice free listening: Chrome's own speech recognition (no voice model,
// no key). After one Start, it listens all the time and sends each finished
// sentence as a typed line to an agent: the one this page has open, or the one
// named first ("omp, run the tests"), or the last one it sent to. The agent's
// answer is spoken by herdr-app's voice mod through say.ps1; while a reply is
// queued or playing (GET /api/speaking) the microphone is let go, so the reply
// can play and is not heard back.
const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
const DEFAULT_PANE = 't12';
const KEY = 'ava.listen.last';

const box = document.createElement('div');
box.className = 'ava-listen';
box.innerHTML = '<button type="button" class="ava-listen-btn" aria-pressed="false">Start listening</button><p class="ava-listen-line" role="status"></p>';
document.body.append(box);
const btn = box.querySelector('button');
const line = box.querySelector('p');

let want = false; // Mike pressed Start
let running = false; // recognition is open
let paused = false; // a reply is queued or playing
let agents = [];
let last = sessionStorage.getItem(KEY) || '';

const say = (text) => { line.textContent = text; };

if (!Rec) {
  btn.disabled = true;
  say('This browser has no speech recognition. Use Chrome.');
}

const rec = Rec ? new Rec() : null;
if (rec) {
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = navigator.language || 'en-US';
  rec.onstart = () => { running = true; };
  rec.onend = () => { running = false; if (want && !paused) setTimeout(open, 300); };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      want = false;
      paint();
      say('The microphone is blocked for this page. Allow it in the address bar, then press Start.');
    }
  };
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) heard(r[0].transcript);
      else interim += r[0].transcript;
    }
    if (interim) say('Hearing: ' + interim);
  };
}

function open() {
  if (!rec || running || !want || paused) return;
  try { rec.start(); } catch { /* already starting */ }
}

function paint() {
  btn.textContent = want ? 'Stop listening' : 'Start listening';
  btn.setAttribute('aria-pressed', String(want));
  box.classList.toggle('on', want);
  if (!want) say('Off. Press Start listening, then just talk.');
  else if (paused) say('Quiet while the answer plays.');
  else say('Listening. Say an agent name first, or talk to ' + nameOf(target('')) + '.');
}

btn.addEventListener('click', () => {
  want = !want;
  if (want) open();
  else rec?.stop();
  paint();
});

/** The agent the page has open (#agent/<pane>), else ''. */
function openPane() {
  const m = /^#agent\/([^/?]+)/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : '';
}

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();

/** Names an agent answers to: its kind, its alias and its parts, its space, its tab. */
function namesOf(a) {
  const out = new Set();
  const add = (s) => { const w = words(s); if (w) out.add(w); };
  add(a.kind);
  add(a.alias);
  for (const part of String(a.alias || '').split('-')) add(part);
  add(a.workspace_label);
  const where = a.labels?.where || '';
  add(where.split('·').pop());
  add(where.split('/').pop());
  return [...out].filter((n) => n.length >= 2);
}

function nameOf(pane) {
  const a = agents.find((x) => x.pane_id === pane);
  return a ? (a.labels?.where || a.alias || pane) : pane;
}

/** The agent named at the start of text, and the words after the name. */
function named(text) {
  const said = words(text).replace(/^(hey|ok|okay|tell|ask)\s+/, '');
  let best = null;
  for (const a of agents) {
    if (a.computer) continue; // local agents only
    for (const n of namesOf(a)) {
      if ((said === n || said.startsWith(n + ' ')) && (!best || n.length > best.n.length)) best = { pane: a.pane_id, n };
    }
  }
  if (!best) return null;
  // Drop the same number of spoken words from the original text.
  const drop = best.n.split(' ').length + (/^(hey|ok|okay|tell|ask)\b/i.test(text.trim()) ? 1 : 0);
  const rest = text.trim().split(/\s+/).slice(drop).join(' ').replace(/^[,:.\s]+/, '');
  return { pane: best.pane, rest };
}

function target(text) {
  return named(text)?.pane || openPane() || last || DEFAULT_PANE;
}

async function heard(raw) {
  const text = raw.trim();
  if (!text) return;
  const hit = named(text);
  const pane = hit?.pane || openPane() || last || DEFAULT_PANE;
  const body = hit ? hit.rest : text;
  if (!body) { last = pane; sessionStorage.setItem(KEY, pane); say('Talking to ' + nameOf(pane) + ' now.'); return; }
  say('Sending to ' + nameOf(pane) + ': ' + body);
  try {
    const r = await fetch('/api/agents/' + encodeURIComponent(pane) + '/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ text: body }),
    });
    const got = await r.json().catch(() => ({}));
    if (!r.ok) { say('Not sent to ' + nameOf(pane) + ': ' + (got.error || r.status)); return; }
    last = pane;
    sessionStorage.setItem(KEY, pane);
    say('Sent to ' + nameOf(pane) + '. Its answer is read out when it finishes.');
  } catch {
    say('Not sent: Ava Voice does not answer.');
  }
}

let tick = 0;
async function poll() {
  if (tick++ % 3 === 0) try {
    const st = await fetch('/api/state', { cache: 'no-store' }).then((r) => r.json());
    agents = st.agents || [];
  } catch { /* the daemon restarts; try again */ }
  try {
    const { speaking } = await fetch('/api/speaking', { cache: 'no-store' }).then((r) => r.json());
    if (speaking && !paused) {
      paused = true;
      rec?.stop();
      if (want) paint();
    } else if (!speaking && paused) {
      paused = false;
      if (want) { paint(); setTimeout(open, 500); }
    }
  } catch { /* same */ }
}

paint();
poll();
setInterval(poll, 1000);
