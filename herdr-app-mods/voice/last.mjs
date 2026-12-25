// Voice mod: an agent's last reply, as a few plain sentences to say out loud.
//   node last.mjs <app> <terminal> <cwd> [claude-info.py]   reads the agent's own transcript
//   node last.mjs --text <file>                             only turns a text file into speech
// Prints one JSON line: { file, at, text, spoken } (spoken "" when there's nothing to say).
// Claude Code: the terminal's conversation from over9k's claude-info.py, else the newest one
// for its folder. OMP: the newest session for its folder. Codex: the newest rollout.
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const TAIL = 3 * 1024 * 1024;
const MAX = 300;

function tail(file) {
  const size = statSync(file).size, n = Math.min(size, TAIL), buf = Buffer.alloc(n);
  const fd = openSync(file, "r");
  try { readSync(fd, buf, 0, n, size - n); } finally { closeSync(fd); }
  const lines = buf.toString("utf8").split("\n");
  if (size > n) lines.shift(); // cut in the middle
  return lines;
}

function newest(dir, test = (f) => f.endsWith(".jsonl")) {
  let best = null;
  try {
    for (const f of readdirSync(dir)) {
      if (!test(f)) continue;
      const p = join(dir, f), m = statSync(p).mtimeMs;
      if (!best || m > best.m) best = { p, m };
    }
  } catch {}
  return best;
}

// The last assistant text in a transcript, by the harness's shape.
function lastText(file, app) {
  const lines = tail(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l) continue;
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    let parts = null, at = o.timestamp ?? null;
    if (app === "claude-code" && o.type === "assistant" && !o.isSidechain) parts = o.message?.content;
    else if (app === "omp" && o.type === "message" && o.message?.role === "assistant") parts = o.message.content;
    else if (app === "codex") {
      const p = o.payload;
      if (o.type === "event_msg" && p?.type === "agent_message" && p.message) return { text: p.message, at };
      if (o.type === "response_item" && p?.type === "message" && p.role === "assistant") parts = p.content;
    }
    if (!Array.isArray(parts)) continue;
    const text = parts.filter((c) => c && (c.type === "text" || c.type === "output_text") && c.text).map((c) => c.text).join("\n").trim();
    if (text) return { text, at };
  }
  return null;
}

function claudeFile(terminal, cwd, script) {
  if (script && existsSync(script)) {
    try {
      const out = execFileSync("py", ["-3", "-I", script], { encoding: "utf8", timeout: 20000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      const known = JSON.parse(out || "{}")[terminal];
      // Known but not written yet (a new conversation): nothing, never another agent's.
      if (known) return known.transcript && existsSync(known.transcript) ? known.transcript : null;
    } catch {}
  }
  return cwd ? newest(join(HOME, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-")))?.p ?? null : null;
}

function ompFile(cwd) {
  if (!cwd) return null;
  return newest(join(HOME, ".omp", "agent", "sessions", `--${cwd.replace(/[\\/]+$/, "").replace(/[:\\/]/g, "-")}--`))?.p ?? null;
}

// Codex keeps one rollout per conversation under sessions/YYYY/MM/DD, per account folder.
function codexFile() {
  const homes = [join(HOME, ".codex")];
  try { for (const a of readdirSync(join(HOME, ".codex-accounts"))) homes.push(join(HOME, ".codex-accounts", a)); } catch {}
  const d = new Date(), pad = (n) => String(n).padStart(2, "0");
  const days = [0, 1].map((k) => { const x = new Date(d - k * 864e5); return [String(x.getFullYear()), pad(x.getMonth() + 1), pad(x.getDate())]; });
  let best = null;
  for (const h of homes) for (const day of days) {
    const b = newest(join(h, "sessions", ...day), (f) => f.startsWith("rollout-") && f.endsWith(".jsonl"));
    if (b && (!best || b.m > best.m)) best = b;
  }
  return best?.p ?? null;
}

// Markdown to a few sentences fit to say: no code, tables, links, paths, emojis or symbols.
export function spoken(md, max = MAX) {
  let s = String(md ?? "").replace(/\r/g, "");
  s = s.replace(/```[\s\S]*?(```|$)/g, "\n");                      // code blocks
  s = s.split("\n").filter((l) => !/^\s*([|│┃┌┐└┘├┤┬┴┼─━═╭╮╯╰]|>)/.test(l) && !/^\s*[-=_*]{3,}\s*$/.test(l)).join("\n"); // tables, rules, quotes
  const words = (x) => (x.match(/[A-Za-z]{2,}/g) ?? []).length;
  // Line by line: a line that loses much of itself to code, paths or links reads as nonsense
  // ("Edited and, see."), so it goes whole.
  s = s.split("\n").map((line) => {
    const before = words(line.replace(/[`*_#>\[\]()|-]/g, " "));
    let l = line.replace(/<[^>]+>/g, " ");                          // html
    l = l.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");                    // images
    l = l.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");                  // links keep their words
    l = l.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ");            // urls
    l = l.replace(/`([^`]*)`/g, (_m, c) => (/[\\/=(){}<>$]|\.\w{1,5}\b|^\S*[-_]\S*$/.test(c) || c.split(/\s+/).length > 4 ? " " : c));
    l = l.replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@~+-]+){2,}[\\/]?/g, " "); // paths
    l = l.replace(/\b[\w-]+\.(?:js|mjs|ts|tsx|py|ps1|sh|json|jsonl|md|txt|mp3|png|html|css|toml|yaml|yml)\b/gi, " "); // file names
    l = l.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]/gu, " ");
    l = l.replace(/^\s*#{1,6}\s*/, "").replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, "");
    l = l.replace(/(\*\*|__|\*|~~)/g, "").replace(/(^|\s)_([^_]+)_(?=\s|$)/g, "$1$2");
    l = l.replace(/[—–]/g, ", ").replace(/[→←⇒➜]/g, " to ").replace(/[#|^~<>{}\[\]\\]/g, " ");
    l = l.replace(/\s+/g, " ").trim();
    const after = words(l);
    return after >= 8 || after >= before * 0.75 ? l : "";
  }).filter((l) => /[A-Za-z]{2}/.test(l))
    // Each line its own sentence unless it already ends one.
    .map((l) => (/[.!?:;]$/.test(l) ? l : `${l}.`)).join(" ");
  s = s.replace(/\s+([,.!?;:])/g, "$1").replace(/([,.!?;:])(?=[,.!?;:])/g, "").replace(/\s{2,}/g, " ").trim();
  const sentences = s.match(/[^.!?:]+(?:[.!?]+|:(?=\s|$))(\s|$)|[^.!?]+$/g) ?? [];
  let out = "";
  for (const raw of sentences) {
    const x = raw.trim();
    if (!x || !/[A-Za-z]{2}/.test(x)) continue;
    // "It has two buttons:" leads into a list that isn't said: stop before it.
    if (/:$/.test(x) && out) break;
    if (out && (out + " " + x).length > max) break;
    out = out ? `${out} ${x}` : x;
    if (out.split(/(?<=[.!?])\s/).length >= 3) break;
  }
  if (out.length > max) out = `${out.slice(0, max).replace(/\s+\S*$/, "")}.`;
  return out.replace(/:$/, ".");
}

const argv = process.argv.slice(2);
if (argv[0] === "--text") {
  const text = readFileSync(argv[1], "utf8");
  console.log(JSON.stringify({ file: argv[1], at: null, text, spoken: spoken(text) }));
} else {
  const [app, terminal, cwd, script] = argv;
  const file = app === "claude-code" ? claudeFile(terminal, cwd, script) : app === "omp" ? ompFile(cwd) : app === "codex" ? codexFile() : null;
  const got = file ? lastText(file, app) : null;
  console.log(JSON.stringify({ file, at: got?.at ?? null, text: got?.text ?? "", spoken: got ? spoken(got.text) : "" }));
}
