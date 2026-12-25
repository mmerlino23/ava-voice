// Ava Voice: talk to your agents and hear them answer, free and on this computer.
//
// Two copies of this mod run from the layout:
//   { "mod": "voice" }                               a 0 px block that does the work, all the time
//   { "mod": "voice", "props": { "view": "panel" } }  the panel on the right (toolbar button)
//
// Listen (shared "voice.listen"): ava-listen.exe (built from ava-listen.cs, Windows' own offline
// speech engine, no window) hears the mic. What Mike says up to a pause of 1.5 s is pasted into
// the agent he's looking at, with Enter; "omp, ..." or "codex, ..." (an agent's program, space
// or tab name first) sends it to that one instead.
// Talk back (shared "voice.on", default on): when an agent Mike sent words to here finishes its
// turn, the first sentences of its reply are said in Mike's Fish voice through say.sh (made into
// audio/<name>.mp3 and queued by say.ps1: one message at a time, never over Mike talking).
// Only those agents: the rest of the fleet stays quiet.
// Replay plays the newest message in audio/ again; the panel lists the last five.
//
// Commands (palette, keys.json, `herdr-app do voice.<command>`):
//   listen   Listen on or off        toggle   talk back on or off
//   replay   play the newest again   test     say a fixed line
//   say      say the text in <audio>/voice/say.txt
//   open     show the panel             settings   show the panel with its Settings open
//   wav      test: hear <listen>/test-request.json's {"wav","target"} as if from the mic
// Settings (in the panel, shared "voice.settings"): { pause: seconds of quiet before sending,
// sentences: how many of the answer are said }.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, shared, setShared, exec, hc, notify, appHome, readTextFile, writeTextFile, nextCommand, checking, props, theme, run } from "herdr";

const WAIT = "F:/Projects/omp-ledger/.scr/waiting";
const AUDIO = `${WAIT}/audio`;
const OUT = `${AUDIO}/voice`;
const LISTEN = `${OUT}/listen`;
const BASH = "C:/Program Files/Git/bin/bash.exe";
const DIR = () => `${appHome()}/mods/voice`;
const BLUE = "#2563EB";
// A turn has ended when the agent stays out of "working" this long (tool calls can flicker).
const SETTLE_MS = 2500;
// An agent Mike spoke to is waited on this long for its answer.
const AWAIT_MS = 30 * 60 * 1000;

export const isOn = () => shared("voice.on") !== false;
export const isListening = () => shared("voice.listen") === true;
const PAUSES = [1, 1.5, 2.5], SENTENCES = [1, 2, 3];
const opts = () => { const o = shared("voice.settings") ?? {}; return { pause: PAUSES.includes(o.pause) ? o.pause : 1.5, sentences: SENTENCES.includes(o.sentences) ? o.sentences : 2 }; };
const setOpt = (k, v) => setShared("voice.settings", { ...opts(), [k]: v });

// What both copies see: the panel draws it, the working copy changes it.
const S = {
  ver: 0,
  mic: "off",        // off | starting | on | error
  micNote: "",
  live: "",          // words heard so far in this phrase
  level: 0,          // microphone loudness now, 0 to 100
  loud: 0,           // loudest in the last 3 s
  readyAt: 0,        // when the microphone opened
  soundAt: 0,        // when it last heard real sound
  unclearAt: 0,      // when it last heard speech it couldn't make out
  heard: null,       // { text, at } the last thing sent
  sent: null,        // { who, text, at }
  waiting: new Map(), // address -> { who, at, seen, endedAt }
  speaking: "",      // what talk back is saying now
  recent: [],        // [{ path, name, at }] newest first
  note: "",
};
const bump = () => { S.ver++; };

let engine = null; // the copy that works

async function put(path, text) {
  const old = await readTextFile(path).catch(() => null);
  await writeTextFile(path, text, old);
}

const clean = (s) => String(s ?? "").replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/g, " ").trim();
const ago = (at) => { const s = Math.max(0, Math.round((Date.now() - at) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
const machineOf = (addr) => (addr.includes("/") ? addr.split("/")[0] : null);
// An agent by address: from the layout's agents, else any terminal whose program reports a status.
const agentAt = (addr) => agents().find((x) => x.address === addr) ?? terminals().find((x) => x.address === addr && x.status) ?? null;
const firstSentences = (s, n = 2) => {
  const parts = String(s ?? "").match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [];
  return parts.slice(0, n).join(" ").replace(/\s+/g, " ").trim();
};

// Who an agent is, said aloud and shown: its space, and its tab when the space has more than one.
function who(a) {
  const space = clean(a.space_name) || "An agent";
  const same = agents().filter((x) => x.space === a.space);
  if (same.length < 2) return space;
  const name = (clean(a.tab_name) || clean(a.pane_name)).replace(/^[\w.-]+\s+·\s+/, "");
  return name && name !== space ? `${space}, ${name}` : space;
}

// The terminal Mike is looking at, and the agent in it if there is one.
function target() {
  const f = focused();
  const addr = f?.agent ?? f?.shown ?? f?.terminal ?? null;
  if (!addr) return null;
  const a = agents().find((x) => x.address === addr);
  return { address: addr, agent: a ?? null, who: a ? who(a) : "this terminal" };
}

// "omp, do this": an agent named first (its program, space or tab), else null.
function named(text) {
  const m = text.match(/^\s*([A-Za-z][\w .'-]{0,30}?)[,:]\s*(.+)$/s) ?? text.match(/^\s*(omp|claude|codex|grok|kimi|hermes)\s+(.+)$/is);
  if (!m) return null;
  const word = m[1].trim().toLowerCase();
  const all = agents();
  const here = focused()?.space;
  const score = (a) => {
    const prog = String(a.app ?? a.program?.key ?? "").toLowerCase();
    const names = [prog, prog.replace(/-code$/, ""), clean(a.space_name).toLowerCase(), clean(a.tab_name).toLowerCase(), clean(a.pane_name).toLowerCase()];
    if (!names.some((n) => n && (n === word || n.split(/[\s·/,-]+/).includes(word)))) return -1;
    return (a.space === here ? 2 : 0) + (a.focused ? 1 : 0);
  };
  let best = null, bestScore = -1;
  for (const a of all) { const s = score(a); if (s > bestScore) { best = a; bestScore = s; } }
  return best ? { agent: best, text: m[2].trim() } : null;
}

export default class Voice extends View {
  init(_p, cx) {
    // props() may answer for another copy after an await: keep what it says now.
    this.panel = props()?.view === "panel";
    if (this.panel) {
      this.seenVer = -1;
      if (checking()) return;
      // Also once a second while listening: "no sound yet" depends on the clock.
      cx.timer.every(300, (cx) => {
        if (this.seenVer === S.ver && !(isListening() && Date.now() - (this.paintAt ?? 0) > 1000)) return;
        this.seenVer = S.ver; this.paintAt = Date.now(); cx.notify();
      });
      engine?.refreshRecent();
      return;
    }
    this.statusOf = new Map(); // address -> last status
    this.offset = 0;           // characters of events.jsonl read
    this.restartAt = 0;
    this.failures = 0;
    this.lastGo = 0;
    this.log = null;
    if (checking()) return;
    if (engine) return;
    engine = this;
    this.note("Ava Voice started");
    this.rename();
    this.refreshRecent();
    cx.timer.every(250, (cx) => this.poll(cx));
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.timer.every(15000, () => this.refreshRecent());
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (engine !== this) continue;
        if (c === "toggle") {
          setShared("voice.on", !isOn());
          notify({ title: isOn() ? "Ava Voice: talk back on" : "Ava Voice: talk back off", body: isOn() ? "Agents you talk to here answer out loud." : "Agents stay quiet.", timeout: 2500 });
          this.note(`talk back ${isOn() ? "on" : "off"}`);
        } else if (c === "listen") setShared("voice.listen", !isListening());
        else if (c === "replay") this.replay();
        else if (c === "test") this.say("Ava Voice is working.");
        else if (c === "say") {
          const text = await readTextFile(`${OUT}/say.txt`).catch(() => null);
          if (text?.trim()) this.say(text.trim());
        } else if (c === "wav") this.testWav();
        else if (c === "open" || c === "settings") {
          if (c === "settings") S.settingsOpen = true;
          run("layout.select", { stack: "panel-body", child: "voice-panel" });
          run("layout.show", { id: "panel" });
        }
        bump();
        cx.notify();
      }
    });
  }

  // The old name stays out of sight: the code folder (still under its old folder name) shows
  // as "ava-voice" in Projects, and an old ask's agent name says Ava Voice.
  rename() {
    const old = /sheep\s*dog/i;
    const names = { ...(shared("projects.names") ?? {}) };
    let changed = false;
    for (const key of ["projects.listed", "projects.pinned", "projects.auto", "projects.unpinned"])
      for (const p of shared(key) ?? []) if (old.test(p) && !names[p]) { names[p] = "ava-voice"; changed = true; }
    if (changed) setShared("projects.names", names);
    const asks = shared("asks.state");
    if (asks && old.test(JSON.stringify(asks))) setShared("asks.state", JSON.parse(JSON.stringify(asks).replace(/Sheep\s*dog/g, "Ava Voice").replace(/sheep\s*dog/g, "ava-voice")));
  }

  async close() {
    if (engine === this) {
      engine = null;
      if (S.mic !== "off") await put(`${LISTEN}/control.txt`, "stop").catch(() => {});
    }
  }

  // One line in log.txt (the last 400 kept).
  note(line) {
    const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
    this.logLines = [...(this.logLines ?? []), `${stamp} ${line}`].slice(-400);
    if (this.logBusy) return;
    this.logBusy = true;
    (async () => {
      try {
        const path = `${OUT}/log.txt`;
        if (this.log === null) {
          const had = await readTextFile(path).catch(() => null);
          this.logLines = [...(had ?? "").split("\n").filter(Boolean), ...this.logLines].slice(-400);
          this.log = had;
        }
        const text = `${this.logLines.join("\n")}\n`;
        try { await writeTextFile(path, text, this.log); } catch { await put(path, text); }
        this.log = text;
      } catch {} finally { this.logBusy = false; }
    })();
  }

  // ---- Listening ----------------------------------------------------------------------------

  async startMic() {
    S.mic = "starting"; S.micNote = ""; S.live = ""; bump();
    this.runId = `r${Date.now()}`;
    this.startedAt = Date.now();
    await put(`${LISTEN}/control.txt`, `go ${this.runId}`);
    await put(`${LISTEN}/events.jsonl`, "");
    this.offset = 0;
    this.lastGo = Date.now();
    const exe = `${DIR()}/ava-listen.exe`;
    this.micPause = opts().pause;
    const args = ["--dir", LISTEN, "--id", this.runId, "--pause", String(this.micPause), "--playing", `${AUDIO}/say-playing.txt`, "--hearing", `${AUDIO}/ava-hearing.txt`];
    const cmd = `Start-Process -WindowStyle Hidden -FilePath '${exe}' -ArgumentList ${args.map((a) => `'${a}'`).join(",")}`;
    const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", cmd], { timeout: 30000 }).catch((e) => ({ code: -1, stderr: String(e) }));
    if (r.code !== 0) { S.mic = "error"; S.micNote = "The listener didn't start."; this.note(`listener start failed: ${(r.stderr || "").slice(0, 200)}`); bump(); return; }
    this.note("listening");
  }

  async stopMic() {
    S.mic = "off"; S.live = ""; this.startedAt = 0; bump();
    await put(`${LISTEN}/control.txt`, "stop").catch(() => {});
    this.note("listen off");
  }

  poll(cx) {
    if (this.polling) return;
    if (S.mic === "off" || S.mic === "error") return;
    this.polling = true;
    cx.spawn(async () => {
      try {
        // The listener ends itself when this stops (Herdr closed).
        if (Date.now() - this.lastGo > 4000 && isListening()) { this.lastGo = Date.now(); await put(`${LISTEN}/control.txt`, `go ${this.runId}`).catch(() => {}); }
        const live = await readTextFile(`${LISTEN}/live.json`).catch(() => null);
        if (live) {
          try {
            const j = JSON.parse(live), t = j.text ?? "";
            if (t !== S.live || j.level !== S.level || j.loud !== S.loud) { S.live = t; S.level = j.level ?? 0; S.loud = j.loud ?? 0; bump(); }
            if ((j.loud ?? 0) >= 8) S.soundAt = Date.now();
          } catch {}
        }
        const all = await readTextFile(`${LISTEN}/events.jsonl`).catch(() => null);
        if (all == null || all.length <= this.offset) return;
        const fresh = all.slice(this.offset);
        const end = fresh.lastIndexOf("\n");
        if (end < 0) return;
        this.offset += end + 1;
        for (const line of fresh.slice(0, end).split("\n")) {
          let e; try { e = JSON.parse(line); } catch { continue; }
          if (e.id !== this.runId) continue; // an older run's
          if (e.t === "ready") { S.mic = "on"; S.readyAt = Date.now(); S.soundAt = 0; this.failures = 0; this.note("microphone open"); bump(); }
          else if (e.t === "say") { S.unclearAt = 0; await this.heard(e.text); }
          else if (e.t === "unclear") { S.unclearAt = Date.now(); bump(); }
          else if (e.t === "end") {
            this.note(`listener ended: ${e.why}`);
            if (S.mic !== "off") {
              S.mic = "off"; S.live = "";
              if (String(e.why).startsWith("error")) { this.failures++; S.micNote = `The microphone didn't open (${String(e.why).slice(7, 80)}).`; }
              this.restartAt = Date.now() + Math.min(30000, 1000 * 2 ** this.failures);
            }
            bump();
          }
        }
      } finally { this.polling = false; }
    });
  }

  // Words heard, up to a pause: to the agent named first, else the one Mike is looking at.
  async heard(text, forced = null) {
    text = clean(text);
    if (!text) return;
    let to = forced, words = text;
    const n = forced ? null : named(text);
    if (n) { to = { address: n.agent.address, agent: n.agent, who: who(n.agent) }; words = n.text; }
    if (!to) to = target();
    S.heard = { text, at: Date.now() };
    if (!to) { S.note = "Click into an agent tab first, then talk."; this.note(`heard "${text}" but no tab to send to`); bump(); return; }
    const r = await hc(["send", to.address, words]).catch((e) => ({ code: -1, stderr: String(e) }));
    if (r.code !== 0) { S.note = `Couldn't type into ${to.who}.`; this.note(`send to ${to.address} failed: ${(r.stderr || r.stdout || "").slice(0, 200)}`); bump(); return; }
    S.sent = { who: to.who, text: words, at: Date.now() };
    S.note = "";
    this.note(`sent to ${to.address} (${to.who}): "${words.slice(0, 160)}"`);
    if (to.agent || agentAt(to.address)) S.waiting.set(to.address, { who: to.who, at: Date.now(), seen: false, endedAt: 0 });
    bump();
  }

  // A recorded WAV heard exactly like the mic (the same listener), sent to a given terminal.
  async testWav() {
    const req = JSON.parse((await readTextFile(`${LISTEN}/test-request.json`).catch(() => null)) ?? "null");
    if (!req?.wav || !req?.target) return this.note("wav test: no test-request.json");
    const dir = `${LISTEN}/wav-test`;
    await put(`${dir}/events.jsonl`, "").catch(() => {});
    const r = await exec(`${DIR()}/ava-listen.exe`, ["--dir", dir, "--wav", req.wav, "--pause", "1.5"], { timeout: 60000 }).catch((e) => ({ code: -1, stderr: String(e) }));
    const lines = ((await readTextFile(`${dir}/events.jsonl`).catch(() => "")) ?? "").split("\n").filter(Boolean);
    this.note(`wav test: listener exit ${r.code}, ${lines.length} events`);
    const a = agents().find((x) => x.address === req.target);
    for (const line of lines) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.t === "say") await this.heard(e.text, { address: req.target, agent: a ?? null, who: a ? who(a) : "test terminal" });
    }
  }

  // ---- Talk back ----------------------------------------------------------------------------

  tick(cx) {
    // Listen switch.
    const want = isListening();
    if (want && S.mic === "starting" && this.startedAt && Date.now() - this.startedAt > 12000) {
      S.mic = "off"; S.micNote = "The microphone didn't open."; this.failures++;
      this.restartAt = Date.now() + Math.min(30000, 1000 * 2 ** this.failures);
      this.note("listener never said ready"); bump();
    }
    // A new pause setting: start the listener again with it.
    if (want && S.mic === "on" && this.micPause !== opts().pause) { this.restartAt = 0; cx.spawn(() => this.stopMic()); }
    else if (want && S.mic === "off" && Date.now() >= this.restartAt) cx.spawn(() => this.startMic());
    else if (!want && (S.mic === "on" || S.mic === "starting" || S.mic === "error")) cx.spawn(() => this.stopMic());
    // Agents Mike spoke to: when one ends its turn, say what it said.
    const now = Date.now();
    for (const [addr, w] of S.waiting) {
      const a = agentAt(addr);
      if (!a || now - w.at > AWAIT_MS) { S.waiting.delete(addr); bump(); continue; }
      if (a.status === "working") { w.seen = true; w.endedAt = 0; continue; }
      if (!w.seen) continue;
      if (!w.endedAt) { w.endedAt = now; continue; }
      if (now - w.endedAt < SETTLE_MS) continue;
      S.waiting.delete(addr); bump();
      this.note(`turn ended ${addr} (${a.status})`);
      if (!isOn()) continue;
      cx.spawn(async () => {
        const words = firstSentences(await this.lastReply(a), opts().sentences);
        if (!words) return this.note(`nothing to say for ${addr}`);
        this.say(`${w.who} says: ${words}`);
      });
    }
  }

  // The agent's last reply as a few plain sentences, or "".
  async lastReply(a) {
    const key = a.app ?? a.program?.key ?? a.agent ?? "";
    const app = key === "claude-code" || key === "claude" ? "claude-code" : key === "omp" ? "omp" : key === "codex" ? "codex" : null;
    const machine = machineOf(a.address);
    const term = machine ? a.address.slice(machine.length + 1) : a.address;
    const cwd = panes().find((p) => p.terminal === a.address)?.cwd ?? "";
    if (app) {
      let r;
      if (!machine) r = await exec("node", [`${DIR()}/last.mjs`, app, term, cwd, `${appHome()}/mods/over9k/claude-info.py`], { timeout: 30000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
      else {
        // Another machine: the same reader, run there.
        const src = await readTextFile(`${DIR()}/last.mjs`).catch(() => null);
        r = src ? await exec("node", ["--input-type=module", "-e", src, "--", "_", app, term, cwd], { on: machine, timeout: 30000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) })) : { code: -1, stdout: "" };
      }
      try { const s = JSON.parse(r.stdout).spoken; if (s) return s; } catch { this.note(`reply reader failed for ${a.address}: ${(r.stderr || r.stdout || "").slice(0, 200)}`); }
    }
    // Else what's on its screen: the last answer block above the input box.
    const scr = await hc(["read", a.address, "--lines", "80"]).catch(() => null);
    if (!scr || scr.code !== 0) return "";
    const lines = scr.stdout.split("\n").map((l) => l.replace(/\s+$/, ""));
    let i = lines.length - 1;
    while (i >= 0 && (!/[A-Za-z]{2}/.test(lines[i]) || /^[\s│┃╭╮╰╯─━>❯$#]/.test(lines[i]))) i--;
    const block = [];
    for (; i >= 0 && block.length < 12; i--) {
      if (!lines[i].trim()) { if (block.length) break; continue; }
      block.unshift(lines[i].replace(/^\s*[●•⏺]\s*/, ""));
      if (/^\s*[●•⏺]/.test(lines[i])) break;
    }
    const file = `${OUT}/screen-reply.txt`;
    await put(file, block.join("\n")).catch(() => {});
    const r = await exec("node", [`${DIR()}/last.mjs`, "--text", file], { timeout: 15000 }).catch(() => null);
    try { return JSON.parse(r.stdout).spoken ?? ""; } catch { return ""; }
  }

  // Said in Mike's Fish voice by say.sh: audio/<name>.mp3, queued by say.ps1.
  say(line) {
    if (this.sayQueue) { this.sayQueue.push(line); return; }
    this.sayQueue = [line];
    (async () => {
      while (this.sayQueue.length) {
        const text = this.sayQueue.shift();
        S.speaking = text; bump();
        const name = `ava-voice-${Date.now()}`;
        const t0 = Date.now();
        const r = await exec(BASH, [`${WAIT}/say.sh`, name, text], { timeout: 120000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
        this.note(`talk back "${text.slice(0, 120)}" as ${name}.mp3: say.sh ${r.code} in ${Date.now() - t0} ms ${r.code ? (r.stderr || "").slice(-160) : ""}`);
        S.speaking = ""; bump();
        this.refreshRecent();
      }
      this.sayQueue = null;
    })();
  }

  // The newest messages in audio/ (any sender), newest first.
  refreshRecent() {
    if (this.recentBusy) return;
    this.recentBusy = true;
    const js = `const fs=require("fs"),p=require("path"),d=process.argv[1];const l=fs.readdirSync(d).filter(f=>f.toLowerCase().endsWith(".mp3")).map(f=>{const s=fs.statSync(p.join(d,f));return {path:p.join(d,f).replace(/\\\\/g,"/"),name:f,at:s.mtimeMs,size:s.size}}).filter(x=>x.size>0).sort((a,b)=>b.at-a.at).slice(0,5);console.log(JSON.stringify(l))`;
    exec("node", ["-e", js, AUDIO], { timeout: 15000 })
      .then((r) => { try { S.recent = JSON.parse(r.stdout); bump(); } catch {} })
      .catch(() => {})
      .finally(() => { this.recentBusy = false; });
  }

  // Plays a message again through say.ps1's queue.
  play(path) {
    const cmd = `Start-Process -WindowStyle Hidden -FilePath powershell -ArgumentList '-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File','${WAIT}/say.ps1','${path}'`;
    exec("powershell", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", cmd], { timeout: 30000 })
      .then((r) => this.note(`replay ${path}: ${r.code === 0 ? "queued" : `failed ${(r.stderr || "").slice(0, 150)}`}`))
      .catch((e) => this.note(`replay failed: ${e}`));
    S.note = "Playing it again."; bump();
  }

  replay() {
    // Fresh list first: the newest file may be seconds old.
    const js = `const fs=require("fs"),p=require("path"),d=process.argv[1];const l=fs.readdirSync(d).filter(f=>f.toLowerCase().endsWith(".mp3")).map(f=>({f,s:fs.statSync(p.join(d,f))})).filter(x=>x.s.size>0).sort((a,b)=>b.s.mtimeMs-a.s.mtimeMs);console.log(l.length?p.join(d,l[0].f).replace(/\\\\/g,"/"):"")`;
    exec("node", ["-e", js, AUDIO], { timeout: 15000 }).then((r) => {
      const path = r.stdout.trim();
      if (path) this.play(path); else { S.note = "No messages yet."; bump(); }
    }).catch((e) => this.note(`replay failed: ${e}`));
  }

  // ---- The panel ----------------------------------------------------------------------------

  render() {
    if (!this.panel) return div().id("voice").size_0();
    const t = theme();
    const listening = isListening(), talking = isOn();
    const to = target();
    const sw = (id, on, title, sub, onClick, big = false) => h_flex().id(id).flex_none().w_full().gap(12).px(14).py(big ? 14 : 10).items_center().rounded(10).cursor_pointer()
      .bg(on ? BLUE : t.raised ?? t.surface).text_color(on ? "#FFFFFF" : t.foreground).border(1).border_color(on ? BLUE : t.border)
      .hover((s) => s.opacity(0.92)).on_click((_e, cx) => { onClick(); bump(); cx.notify(); })
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(big ? 18 : 14).font_semibold().child(title))
        .child(div().text_size(11.5).text_color(on ? "#DBEAFE" : t.muted).child(sub)))
      .child(h_flex().flex_none().w(big ? 48 : 38).h(big ? 26 : 20).rounded(13).p(3).items_center().bg(on ? "#FFFFFF" : t.border)
        .when(on, (el) => el.justify_end()).when(!on, (el) => el.justify_start())
        .child(div().size(big ? 20 : 14).rounded(10).bg(on ? BLUE : t.muted)));
    // Honest about where it is: blue only once the microphone is really open.
    const now = Date.now();
    const ready = listening && S.mic === "on";
    const quiet = ready && now - S.readyAt > 6000 && now - S.soundAt > 6000;
    const micTitle = !listening ? "Listen" : ready ? (quiet ? "Listening, no sound yet" : "Listening") : "Not ready yet";
    const micText = !listening ? (S.micNote || "Off. Click to talk to your agents.")
      : S.mic === "error" || (S.mic === "off" && S.micNote) ? `Not ready yet. ${S.micNote} Trying again...`
      : !ready ? "Starting the microphone. Don't talk yet."
      : S.live ? "Hearing you..."
      : now - S.unclearAt < 4000 ? "Heard you but didn't catch the words. Try again, a little closer."
      : quiet ? "The mic isn't picking up any sound. The bar below moves when it hears you; if it stays flat, check the mic isn't muted."
      : "Ready. Talk, then pause.";
    const card = (id) => v_flex().id(id).flex_none().gap(4).px(12).py(10).rounded(10).bg(t.surface ?? t.background).border(1).border_color(t.border);
    const button = (id, label, onClick) => h_flex().id(id).flex_none().h(34).px(14).gap(8).items_center().justify_center().rounded(8).cursor_pointer()
      .bg(t.raised ?? t.surface).border(1).border_color(t.border).text_size(13).text_color(t.foreground)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { onClick(); cx.notify(); }).child(label);
    const live = S.live || (S.heard && Date.now() - S.heard.at < 60000 ? S.heard.text : "");
    return v_flex().id("ava-voice").size_full().overflow_y_scrollbar().bg(t.chrome).p(12).gap(10)
      .child(h_flex().flex_none().gap(10).items_center()
        .child(image("mods/voice/logo.svg").size(28).flex_none())
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child("Ava Voice"))
          .child(div().text_size(11.5).text_color(t.muted).truncate().child(`Sends to: ${to ? to.who : "click an agent tab"}`))))
      .child(sw("listen", ready, micTitle, micText, () => { if (!listening) S.micNote = ""; setShared("voice.listen", !listening); }, true))
      .when(ready, (el) => el.child(h_flex().flex_none().gap(8).px(2).items_center()
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Mic"))
        .child(div().flex_1().h(6).rounded(3).bg(t.border)
          .child(div().h(6).rounded(3).bg(BLUE).w(Math.max(2, Math.round(Math.min(100, S.level * 2) * 2.4)))))))
      .child(card("live")
        .child(div().text_size(11).text_color(t.dim).child(S.live ? "Hearing" : "Heard"))
        .child(div().text_size(14).text_color(live ? t.foreground : t.dim).child(live || (ready ? "Say something..." : "Nothing yet."))))
      .when(Boolean(S.sent), (el) => el.child(card("sent")
        .child(div().text_size(11).text_color(t.dim).child(`Sent to ${S.sent.who}, ${ago(S.sent.at)}`))
        .child(div().text_size(13).text_color(t.foreground).child(S.sent.text))))
      .when(S.waiting.size > 0, (el) => el.child(div().flex_none().text_size(12).text_color(t.muted)
        .child(`Waiting for ${[...S.waiting.values()].map((w) => w.who).join(", ")} to answer`)))
      .child(sw("talk", talking, "Talk back", talking ? "Reads the answer out loud when the agent finishes." : "Off. Answers stay quiet.", () => setShared("voice.on", !talking)))
      .when(Boolean(S.speaking), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(`Saying: ${S.speaking.slice(0, 140)}`)))
      .child(h_flex().flex_none().gap(8).child(button("replay", "Replay last", () => engine?.replay())))
      .child(this.settings(t))
      .when(Boolean(S.note), (el) => el.child(div().flex_none().text_size(12).text_color(t.muted).child(S.note)))
      .child(div().flex_none().pt(4).text_size(11).text_color(t.dim).child("RECENT AUDIO"))
      .children(S.recent.map((r, i) => h_flex().id(`rec-${i}`).flex_none().gap(8).px(8).py(6).items_center().rounded(8).hover((s) => s.bg(t.hover))
        .child(h_flex().id(`play-${i}`).flex_none().size(26).rounded(13).items_center().justify_center().cursor_pointer().bg(BLUE).text_color("#FFFFFF")
          .on_click((_e, cx) => { engine?.play(r.path); cx.notify(); })
          .child(svg("mods/voice/play.svg").size(12)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).text_color(t.foreground).truncate().child(r.name.replace(/\.mp3$/i, "")))
          .child(div().text_size(11).text_color(t.dim).child(ago(r.at))))))
      .when(S.recent.length === 0, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("No messages yet.")));
  }

  // Settings: what Listen and Talk back above use, all free and on this computer.
  settings(t) {
    const o = opts(), open = S.settingsOpen === true;
    const chips = (id, list, value, label, set) => h_flex().flex_none().gap(6).children(list.map((v) => h_flex().id(`${id}-${v}`).h(26).px(10).items_center().rounded(6).cursor_pointer()
      .bg(v === value ? BLUE : t.raised ?? t.surface).text_color(v === value ? "#FFFFFF" : t.foreground).border(1).border_color(v === value ? BLUE : t.border).text_size(12)
      .on_click((_e, cx) => { set(v); bump(); cx.notify(); }).child(label(v))));
    const row = (title, sub, control) => v_flex().flex_none().gap(5).py(8).border_t(1).border_color(t.border)
      .child(div().text_size(13).text_color(t.foreground).child(title))
      .child(div().text_size(11.5).text_color(t.muted).child(sub))
      .when(Boolean(control), (el) => el.child(control));
    return v_flex().id("voice-settings").flex_none().mt(8).px(12).py(8).rounded(10).bg(t.surface ?? t.background).border(1).border_color(t.border)
      .child(h_flex().id("voice-settings-head").flex_none().h(28).items_center().cursor_pointer()
        .on_click((_e, cx) => { S.settingsOpen = !open; bump(); cx.notify(); })
        .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child("Ava Voice settings"))
        .child(div().text_size(12).text_color(t.muted).child(open ? "Hide" : "Show")))
      .when(open, (el) => el
        .child(row("Hears you with", "Windows speech recognition, on this computer. Free, nothing leaves the PC.", null))
        .child(row("Sends after you pause for", "Then your words are typed into the agent and Enter is pressed.", chips("pause", PAUSES, o.pause, (v) => `${v} s`, (v) => setOpt("pause", v))))
        .child(row("Sends to", "The agent tab you're looking at. Say its name first to pick another, like: omp, check the board.", null))
        .child(row("Talks back with", "Your own voice, free. It waits while Wispr Flow or any app is using the mic.", null))
        .child(row("Says this much of the answer", "Only agents you talked to here answer out loud.", chips("sentences", SENTENCES, o.sentences, (v) => (v === 1 ? "1 sentence" : `${v} sentences`), (v) => setOpt("sentences", v)))));
  }
}
