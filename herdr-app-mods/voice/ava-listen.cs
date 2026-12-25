// Ava Voice listener: hears the default microphone (or a WAV file, for tests) with Windows'
// own offline speech engine (System.Speech, free, nothing leaves the computer) and writes
// what it hears for the Voice mod to read. A windowless program (built /target:winexe), so
// it never opens a console window.
//
// Build (Windows' own C# compiler, nothing to install):
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /optimize /out:ava-listen.exe
//     /r:C:\Windows\Microsoft.NET\assembly\GAC_MSIL\System.Speech\v4.0_4.0.0.0__31bf3856ad364e35\System.Speech.dll ava-listen.cs
//
//   ava-listen.exe --dir <folder> [--wav <file>] [--pause 1.5] [--conf 0.2]
//                  [--playing <file>] [--hearing <file>] [--id <word>]
//
// --id: this run's name. Every event carries it, and the run ends when control.txt stops naming
//   it (a newer run took over), so an old run's last words never reach a new one.
//
// --playing: the shared player (say.ps1) writes "playing ..." there while a message plays and
//   "idle" after; what the mic hears then (the message itself) is left out, so Ava never types
//   her own voice back. --hearing: touched while someone is talking, so say.ps1 waits for the
//   end of the sentence before it plays (it ignores this program's hold on the mic).
//
// In <folder>:
//   live.json      the words heard so far in this phrase, rewritten as they come:
//                  {"text":"...","level":0-100,"loud":0-100} (level now, loudest in the last 3 s)
//                  "unclear" events: speech it heard but couldn't make out (low confidence).
//   events.jsonl   one line per event: {"t":"ready"} {"t":"say","text":"..."} {"t":"end","why":"..."}
//                  "say" is everything said up to a pause of --pause seconds.
//   control.txt    "stop" ends it (the Listen switch turned off). The mod rewrites "go" here
//                  every few seconds; when that stops for 20 s (Herdr closed) it ends on its own.
// One copy at a time (named mutex): a second start exits right away.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Speech.Recognition;
using System.Text;
using System.Threading;

static class AvaListen
{
    static string dir;
    static readonly object gate = new object();
    static readonly List<string> parts = new List<string>();
    static DateTime lastSound = DateTime.MinValue;
    static bool inPhrase;
    static volatile bool streamEnded;
    static string playingFile, hearingFile, runId = "";
    static volatile bool playing;
    static DateTime playedUntil = DateTime.MinValue; // a moment after a message ends counts too
    static DateTime lastHearing = DateTime.MinValue;
    static volatile int level, loud;
    static DateTime loudAt = DateTime.MinValue, liveAt = DateTime.MinValue;
    static string liveText = "";

    static bool Deaf() { return playing || DateTime.UtcNow < playedUntil; }

    static void Hearing()
    {
        if (hearingFile == null || (DateTime.UtcNow - lastHearing).TotalMilliseconds < 500) return;
        lastHearing = DateTime.UtcNow;
        try { File.WriteAllText(hearingFile, lastHearing.ToString("o")); } catch { }
    }

    static string Json(string s)
    {
        var b = new StringBuilder("\"");
        foreach (var c in s ?? "")
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < ' ') b.AppendFormat("\\u{0:x4}", (int)c);
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    static void Event(string line)
    {
        line = "{\"id\":" + Json(runId) + "," + line.Substring(1);
        for (int i = 0; i < 20; i++)
        {
            try
            {
                using (var f = new FileStream(Path.Combine(dir, "events.jsonl"), FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
                using (var w = new StreamWriter(f, new UTF8Encoding(false))) w.WriteLine(line);
                return;
            }
            catch (IOException) { Thread.Sleep(25); }
        }
    }

    static void Live(string text)
    {
        liveText = text; liveAt = DateTime.UtcNow;
        try { File.WriteAllText(Path.Combine(dir, "live.json"), "{\"text\":" + Json(text) + ",\"level\":" + level + ",\"loud\":" + loud + "}", new UTF8Encoding(false)); } catch { }
    }

    static string Arg(string[] a, string name, string dflt)
    {
        for (int i = 0; i + 1 < a.Length; i++) if (a[i] == name) return a[i + 1];
        return dflt;
    }

    static int Main(string[] args)
    {
        dir = Arg(args, "--dir", null);
        if (dir == null) return 2;
        string wav = Arg(args, "--wav", null);
        double pause = double.Parse(Arg(args, "--pause", "1.5"), CultureInfo.InvariantCulture);
        double minConf = double.Parse(Arg(args, "--conf", "0.2"), CultureInfo.InvariantCulture);
        playingFile = Arg(args, "--playing", null);
        hearingFile = Arg(args, "--hearing", null);
        runId = Arg(args, "--id", "");
        Directory.CreateDirectory(dir);
        // Only the microphone is one at a time; a WAV test runs beside it.
        bool mine = true;
        using (var one = wav == null ? new Mutex(true, "Local\\AvaVoiceListen", out mine) : null)
        {
            // An older run still stopping: wait for it a moment.
            if (!mine) { try { mine = one.WaitOne(6000); } catch (AbandonedMutexException) { mine = true; } }
            if (!mine) { Event("{\"t\":\"end\",\"why\":\"error: another listener is running\"}"); return 3; }
            string why = "stopped";
            try { why = Run(wav, pause, minConf); }
            catch (Exception e) { why = "error: " + e.Message; }
            Live("");
            Event("{\"t\":\"end\",\"why\":" + Json(why) + "}");
            return 0;
        }
    }

    static string Joined()
    {
        lock (gate) return string.Join(" ", parts).Trim();
    }

    static string Run(string wav, double pause, double minConf)
    {
        string control = Path.Combine(dir, "control.txt");
        using (var eng = new SpeechRecognitionEngine(new CultureInfo("en-US")))
        {
            eng.LoadGrammar(new DictationGrammar());
            if (wav != null) eng.SetInputToWaveFile(wav); else eng.SetInputToDefaultAudioDevice();
            eng.EndSilenceTimeout = TimeSpan.FromSeconds(0.6);
            eng.SpeechDetected += (s, e) => { if (Deaf()) return; lock (gate) { inPhrase = true; lastSound = DateTime.UtcNow; } Hearing(); };
            eng.SpeechHypothesized += (s, e) =>
            {
                if (Deaf()) return;
                lock (gate) lastSound = DateTime.UtcNow;
                Hearing();
                Live((Joined() + " " + e.Result.Text).Trim());
            };
            eng.SpeechRecognized += (s, e) =>
            {
                lock (gate)
                {
                    inPhrase = false;
                    if (Deaf()) return;
                    lastSound = DateTime.UtcNow;
                    // Room noise comes back as low-confidence word salad: leave it out.
                    if (e.Result.Confidence >= minConf && !string.IsNullOrWhiteSpace(e.Result.Text)) parts.Add(e.Result.Text);
                    else Event("{\"t\":\"unclear\",\"text\":" + Json(e.Result.Text) + "}");
                }
                Live(Joined());
            };
            eng.SpeechRecognitionRejected += (s, e) =>
            {
                lock (gate) { inPhrase = false; lastSound = DateTime.UtcNow; }
                if (!Deaf()) Event("{\"t\":\"unclear\",\"text\":" + Json(e.Result != null ? e.Result.Text : "") + "}");
                Live(Joined());
            };
            eng.AudioLevelUpdated += (s, e) =>
            {
                level = e.AudioLevel;
                var n = DateTime.UtcNow;
                if (level >= loud || (n - loudAt).TotalSeconds > 3) { loud = level; loudAt = n; }
            };
            eng.RecognizeCompleted += (s, e) => { streamEnded = true; };
            eng.RecognizeAsync(RecognizeMode.Multiple);
            Live("");
            Event("{\"t\":\"ready\",\"input\":" + Json(wav ?? "microphone") + "}");
            DateTime lastGo = DateTime.UtcNow;
            DateTime lastCheck = DateTime.MinValue;
            for (;;)
            {
                Thread.Sleep(100);
                var now = DateTime.UtcNow;
                if ((now - liveAt).TotalMilliseconds >= 300) Live(liveText);
                if (playingFile != null)
                {
                    bool p = false;
                    try { p = File.Exists(playingFile) && File.ReadAllText(playingFile).StartsWith("playing"); } catch (IOException) { p = playing; }
                    if (playing && !p) playedUntil = now.AddSeconds(1.5);
                    if (p && !playing) { lock (gate) inPhrase = false; Flush(); }
                    playing = p;
                }
                if ((now - lastCheck).TotalMilliseconds >= 500)
                {
                    lastCheck = now;
                    try
                    {
                        var c = File.Exists(control) ? File.ReadAllText(control) : "";
                        if (c.Contains("stop")) { Flush(); eng.RecognizeAsyncCancel(); return "stopped"; }
                        if (runId.Length > 0 && c.Length > 0 && !c.Contains(runId)) { eng.RecognizeAsyncCancel(); return "replaced"; }
                        var at = File.Exists(control) ? File.GetLastWriteTimeUtc(control) : DateTime.MinValue;
                        if (at > lastGo) lastGo = at;
                    }
                    catch (IOException) { }
                    if (wav == null && (now - lastGo).TotalSeconds > 20) { Flush(); eng.RecognizeAsyncCancel(); return "herdr gone"; }
                }
                bool due;
                lock (gate) due = parts.Count > 0 && !inPhrase && (now - lastSound).TotalSeconds >= pause;
                if (due) Flush();
                if (streamEnded) { Flush(); return "input ended"; }
            }
        }
    }

    static void Flush()
    {
        string text;
        lock (gate) { text = string.Join(" ", parts).Trim(); parts.Clear(); }
        if (text.Length == 0) return;
        Event("{\"t\":\"say\",\"text\":" + Json(text) + "}");
        Live("");
    }
}
