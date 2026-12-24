package web

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/kccarlos/herdr-sheepdog/internal/proc"
	"github.com/kccarlos/herdr-sheepdog/internal/state"
)

// listener is the free, built-in hearing: the computer's own offline speech
// recognizer runs as a hidden child while listening is on, and each sentence
// it hears goes to an agent as a typed line, the way a prompt typed in the
// agent's window does. No voice model and no key are involved.
type listener struct {
	s *Server

	mu      sync.Mutex
	on      bool
	pid     int
	stop    context.CancelFunc
	focus   string // the terminal herdr-app has focused, as the panel reports it
	last    string // the agent the last sentence went to
	heard   string
	sentTo  string
	problem string
	at      time.Time
}

// listenState is GET /api/listen.
type listenState struct {
	On        bool   `json:"on"`
	Supported bool   `json:"supported"`
	PID       int    `json:"pid,omitempty"`
	Focus     string `json:"focus,omitempty"`
	Heard     string `json:"heard,omitempty"`
	SentTo    string `json:"sent_to,omitempty"`
	Problem   string `json:"problem,omitempty"`
	At        string `json:"at,omitempty"`
}

func (l *listener) snapshot() listenState {
	l.mu.Lock()
	defer l.mu.Unlock()
	st := listenState{On: l.on, Supported: recognizerSupported, PID: l.pid, Focus: l.focus, Heard: l.heard, SentTo: l.sentTo, Problem: l.problem}
	if !l.at.IsZero() {
		st.At = l.at.Format(time.RFC3339)
	}
	return st
}

func (s *Server) handleListenGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.listen.snapshot())
}

// handleListenSet is POST /api/listen {on?, focus?}: listening on or off, and
// which terminal herdr-app has focused.
func (s *Server) handleListenSet(w http.ResponseWriter, r *http.Request) {
	var req struct {
		On    *bool   `json:"on"`
		Focus *string `json:"focus"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "bad body: "+err.Error())
		return
	}
	l := s.listen
	if req.Focus != nil {
		l.mu.Lock()
		l.focus = strings.TrimSpace(*req.Focus)
		l.mu.Unlock()
	}
	if req.On != nil {
		if *req.On {
			l.start()
		} else {
			l.halt()
		}
		s.log.Log(logSource, "web.listen", "", map[string]any{"on": *req.On})
	}
	writeJSON(w, http.StatusOK, l.snapshot())
}

func (l *listener) start() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.on {
		return
	}
	if !recognizerSupported {
		l.problem = "Listening needs Windows' speech recognizer; this computer has none."
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	pid, out, err := startRecognizer(ctx, l.s.deps.DataDir)
	if err != nil {
		cancel()
		l.problem = "Could not start the speech recognizer: " + err.Error()
		return
	}
	l.on, l.pid, l.stop, l.problem = true, pid, cancel, ""
	go l.read(ctx, pid, out)
}

func (l *listener) halt() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.on {
		return
	}
	l.stop()
	_ = proc.KillGroup(l.pid)
	l.on, l.pid, l.stop = false, 0, nil
}

// read takes the recognizer's lines: "ready", "heard <text>" or "error <why>".
func (l *listener) read(ctx context.Context, pid int, out io.ReadCloser) {
	defer func() { _ = out.Close() }()
	sc := bufio.NewScanner(out)
	for sc.Scan() {
		kind, text, _ := strings.Cut(strings.TrimSpace(sc.Text()), " ")
		switch kind {
		case "heard":
			if sayQueueBusy() {
				continue // a spoken reply is queued or playing: not Mike
			}
			l.deliver(strings.TrimSpace(text))
		case "error":
			l.mu.Lock()
			l.problem = text
			l.mu.Unlock()
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.pid == pid && l.on && ctx.Err() == nil {
		// It ended without being stopped.
		l.on, l.pid, l.stop = false, 0, nil
		if l.problem == "" {
			l.problem = "The speech recognizer stopped."
		}
	}
}

var nonWord = regexp.MustCompile(`[^a-z0-9 ]+`)

func words(s string) string {
	return strings.Join(strings.Fields(nonWord.ReplaceAllString(strings.ToLower(s), " ")), " ")
}

// namesOf is what an agent answers to: its kind, its alias and the alias's
// parts, its space.
func namesOf(a state.Agent) []string {
	var out []string
	add := func(s string) {
		if w := words(s); len(w) >= 2 {
			out = append(out, w)
		}
	}
	add(a.Kind)
	add(a.Alias)
	for _, part := range strings.Split(a.Alias, "-") {
		add(part)
	}
	add(a.WorkspaceLabel)
	return out
}

var lead = regexp.MustCompile(`(?i)^\s*(hey|ok|okay|tell|ask)\b[\s,]*`)

// route picks the agent for a sentence: the one named first, then the one
// herdr-app has focused, then the last one. rest is the sentence without the
// name.
func (l *listener) route(text string, agents []state.Agent, focus, last string) (pane, rest string) {
	plain := lead.ReplaceAllString(text, "")
	said := words(plain)
	best := ""
	for _, a := range agents {
		if a.Computer != "" {
			continue
		}
		for _, n := range namesOf(a) {
			if (said == n || strings.HasPrefix(said, n+" ")) && len(n) > len(best) {
				best, pane = n, a.PaneID
			}
		}
	}
	if pane != "" {
		fields := strings.Fields(plain)
		drop := len(strings.Fields(best))
		if drop > len(fields) {
			drop = len(fields)
		}
		return pane, strings.TrimLeft(strings.Join(fields[drop:], " "), ",:. ")
	}
	local := func(id string) string {
		for _, a := range agents {
			if a.Computer == "" && id != "" && (a.PaneID == id || strings.HasSuffix(id, "/"+a.PaneID)) {
				return a.PaneID
			}
		}
		return ""
	}
	if p := local(focus); p != "" {
		return p, text
	}
	return local(last), text
}

func (l *listener) deliver(text string) {
	if text == "" {
		return
	}
	l.mu.Lock()
	focus, last := l.focus, l.last
	l.mu.Unlock()
	pane, rest := l.route(text, l.s.deps.Store.List(), focus, last)
	l.mu.Lock()
	l.heard, l.at = text, time.Now()
	l.mu.Unlock()
	if pane == "" {
		l.note("", "No agent to send it to: click an agent, or say its name first.")
		return
	}
	if rest == "" { // just a name: the next sentences go there
		l.mu.Lock()
		l.last = pane
		l.mu.Unlock()
		l.note(pane, "")
		return
	}
	ctx, cancel := l.s.toolCtx()
	defer cancel()
	if _, err := l.s.deps.Supervisor.WindowPrompt(ctx, pane, rest); err != nil {
		l.note(pane, "Not sent: "+err.Error())
		return
	}
	l.s.log.Log(logSource, "web.listen_sent", pane, map[string]any{"len": len(rest)})
	l.mu.Lock()
	l.last = pane
	l.mu.Unlock()
	l.note(pane, "")
}

func (l *listener) note(pane, problem string) {
	l.mu.Lock()
	l.sentTo, l.problem = pane, problem
	l.mu.Unlock()
}
