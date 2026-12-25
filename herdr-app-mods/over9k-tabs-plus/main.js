// Clone of the shipped tabs mod: the close button and right-click menu ask through
// over9k-close / over9k-menu (terminals and agents, not tabs).
import { View, div, svg, image } from "gpui-kit";
import { h_flex, Popup } from "gpui-base";
import { agents, run, openOverlay, theme, window, setShared, layout, settings, readTextFile, checking, nextCommand, focused } from "herdr";
// Mike's copy: Over9k's tab bar plus the Asks button and engine (from tabs-asks).
import { Engine } from "./engine.js";
import { readState, loadConfig } from "./state.js";
// Folders in one form on Windows (paths.js; over9k's, copied).
import { spaces, panes, shared, home, exec } from "./paths.js";
import { plan, asks } from "./close-plan.js";
import { agentTask } from "./agent-name.js";

// Closing a tab asks first only when it is its space's last (the space goes too)
// or an agent in it is still working (an idle one too, with over9k-options' "Ask
// before closing an idle agent"), in over9k-close, which says how many terminals
// and agents end.
function closeAsk(picked) {
  const p = plan(picked);
  if (!asks(p)) for (const c of p.commands) run(c.name, c.args);
  else openOverlay({ mod: "over9k-close", kind: "dialog", width: 380, height: 150, props: picked });
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// "3000" and "localhost:3000" are this computer; a bare domain is https (as
// over9k-preview's bar reads an address).
function address(text) {
  const s = (text ?? "").trim();
  if (!s) return null;
  if (/^\d{2,5}(\/.*)?$/.test(s)) return `http://localhost:${s}`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(about|data|file):/i.test(s)) return s;
  if (/^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|[^/]*\.local(host)?\b)/i.test(s) || /^[^/.]+(:\d+)?(\/|$)/.test(s)) return `http://${s}`;
  return `https://${s}`;
}

export default class Tabs extends View {
  init(_props, cx) {
    // A request from over9k-preview's preview.sh (an agent's, usually): the
    // page, or "app", for the space its folder is in, shown beside the panes or
    // in full when that space is the one on show.
    const REQUEST = `${home()}/.cache/over9k/preview-request.json`;
    if (!checking()) cx.timer.every(1000, (cx) => {
      if (this.asking) return;
      this.asking = true;
      cx.spawn(async () => {
        try {
          const text = await readTextFile(REQUEST).catch(() => null);
          if (!text) return;
          await exec("rm", ["-f", REQUEST]);
          const r = JSON.parse(text), all = spaces();
          const inside = (p) => p.folder && !p.machine && (r.folder === p.folder || String(r.folder).startsWith(`${p.folder.replace(/\/$/, "")}/`));
          const space = all.filter(inside).sort((a, b) => b.folder.length - a.folder.length)[0] ?? all.find((p) => p.active);
          if (!space) return;
          const st = shared("over9k.preview") ?? {}, view = r.view === "full" || r.view === "side" ? r.view : st.mode === "full" ? "full" : "side";
          const mine = r.target === "app" ? { source: "app" } : { source: "web", url: address(r.target) };
          setShared("over9k.preview", { ...st, mode: view, spaces: { ...(st.spaces ?? {}), [space.id]: { ...(st.spaces?.[space.id] ?? {}), ...mine } } });
          if (!space.active) return;
          const root = layout();
          if (view === "full" && find(root, "work-main")) {
            if (find(root, "panel-body")?.active === "preview") run("layout.hide", { id: "panel" });
            run("layout.select", { stack: "work-main", child: "preview-full" });
          } else {
            run("layout.select", { stack: "work-main", child: "main" });
            run("layout.select", { stack: "panel-body", child: "preview" }); run("layout.show", { id: "panel" });
          }
        } catch {} finally { this.asking = false; }
      });
    });
    // Asks: always on screen, so asks are found and toasted before the panel opens.
    this.engine = new Engine();
    const config = (cx) => cx.spawn(async (cx) => { this.engine.config = await loadConfig(); this.engine._backend = undefined; this.engine._codex = undefined; cx.notify(); });
    if (!checking()) {
      config(cx);
      cx.timer.every(30000, config);
      cx.timer.every(1000, (cx) => this.engine.tick(cx));
    }
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle" || c === "open") {
          const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
          const on = panel && !panel.hidden && body?.active === "asks";
          if (on && c === "toggle") run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: "asks" }); run("layout.show", { id: "panel" }); }
        } else if (c === "recheck") this.engine.recheck();
        cx.notify();
      }
    });
    this.pressed = null;
    this.shown = undefined; // the panel last seen showing (its id, null when closed), set on first render
    this.timelineAt = 0; // when the Timeline button was last clicked to open it
  }

  // Double-click: a tab that's one agent renames its conversation, as the
  // sidebar's rename does (over9k-rename); any other tab is renamed itself.
  rename(c, agent, term) {
    const alone = panes().filter((p) => p.tab === c.id).length === 1;
    if (!agent?.address || !alone) return run("tab.rename", { id: c.id });
    openOverlay({ mod: "over9k-rename", kind: "dialog", width: 380, height: 200,
      props: { pane: term?.pane, terminal: agent.address, tab: c.id, alone, value: (!/^(\d+|tb?[0-9a-z]+)$/.test(c.name) && c.name !== agent.program?.name ? c.name : "") || agentTask(agent, term?.cwd), title: `Rename ${agent.program?.name ?? "agent"} session` } });
  }

  // A panel button's name, at once, in a small label just below it (the button
  // keeps its size, so nothing moves under the pointer).
  hint(t, id, label, el) {
    return Popup.new(`hint-${id}`, el).anchor("top_center")
      .when(this.hoverPanel === id, (p) => p.content(h_flex().mt(6).px(8).h(22).items_center().rounded(6)
        .bg(t.popover ?? t.raised).border_1().border_color(t.border).text_size(11.5).text_color(t.foreground).child(label)));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    // A tab nobody renamed (Herdr calls it 1, 2... or, after a move, by its
    // terminal's address) goes by its agent: its session's title (Claude Code's
    // task; Codex's thread title, the first part of "<title> | <model> <effort> |
    // Context N% used", see over9k), else the agent's name (other agents
    // title their folder), else its terminal's last command (over9k
    // shares them), else "New CLI". An agent that hasn't reported yet counts
    // already. A plain terminal's icon stays the terminal's whatever it runs.
    const ps = panes(), ag = agents(), last = shared("terminals.last") ?? {};
    const item = (c, i) => {
      const term = ps.find(p => p.tab === c.id && p.terminal);
      const agent = ag.find(a => a.tab === c.id) ?? (term?.program?.agent ? term : null);
      const program = agent?.program ?? { icon: "icons/shell.svg", tint: true };
      // Its session's title, by the sidebar's rule (agent-name.js).
      const task = agent ? agentTask(agent, term?.cwd) : "";
      // The + menu names an agent's tab after it ("Codex"): that's no name either.
      const auto = /^(\d+|tb?[0-9a-z]+)$/.test(c.name) || (Boolean(agent) && c.name === agent.program?.name);
      const name = !auto ? c.name : agent ? task || agent.program?.name || "Agent" : last[term?.terminal] || "New CLI";
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) this.rename(c, agent, term); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "over9k-menu", kind: "popup", width: 200, height: 150, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); closeAsk({ tabs: [c.id] }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    // Options › To-do off: no button, and the panel closes if it's showing the list.
    const todosOn = (shared("sidebar.options") ?? {}).todos !== false;
    const tabsOn = (shared("sidebar.options") ?? {}).tabs !== false;
    if (!todosOn && panel && !panel.hidden && body?.active === "todos") run("layout.hide", { id: "panel" });
    const timelineOn = (shared("sidebar.options") ?? {}).timeline !== false;
    if (!timelineOn && panel && !panel.hidden && body?.active === "prompts") run("layout.hide", { id: "panel" });
    // Agent PRs sits under Changes, in the same panel: Options › Agent PRs shows or hides it there.
    const agentPrsOn = (shared("sidebar.options") ?? {}).agentPrs !== false, prsNode = find(body, "agent-prs");
    if (prsNode && Boolean(prsNode.hidden) === agentPrsOn) run(agentPrsOn ? "layout.show" : "layout.hide", { id: "agent-prs" });
    // Options › Extensions off: likewise for the Extensions panel.
    const extensionsOn = (shared("sidebar.options") ?? {}).extensions !== false;
    if (!extensionsOn && panel && !panel.hidden && body?.active === "extensions") run("layout.hide", { id: "panel" });
    // The Timeline opens only from its button: anything else that turns the panel
    // to it (as happened when switching agents) is undone, back to what showed.
    const showing = panel && !panel.hidden ? body?.active ?? null : null;
    if (this.shown === undefined) this.shown = showing;
    else if (showing === "prompts" && this.shown !== "prompts" && Date.now() - this.timelineAt > 2000) {
      if (this.shown) run("layout.select", { stack: "panel-body", child: this.shown });
      else run("layout.hide", { id: "panel" });
    } else this.shown = showing;
    // The Preview (over9k-preview): beside the panes, in the side panel, or in
    // full in their place (the other child of the "work-main" stack). Its button
    // opens the one used last and closes whichever shows.
    const previewOn = (shared("sidebar.options") ?? {}).preview !== false;
    const workMain = find(root, "work-main");
    const previewSide = showing === "preview", previewFull = workMain?.active === "preview-full";
    if (!previewOn && previewSide) run("layout.hide", { id: "panel" });
    if (!previewOn && previewFull) run("layout.select", { stack: "work-main", child: "main" });
    const previewButton = () => {
      const on = previewSide || previewFull;
      return this.hint(t, "preview", "Preview", h_flex().id("panel-preview").h(26).w(28).flex_none().items_center().justify_center().rounded(6)
        .on_hover((h, cx) => { if (h ? this.hoverPanel !== "preview" : this.hoverPanel === "preview") { this.hoverPanel = h ? "preview" : null; cx.notify(); } })
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (previewFull) run("layout.select", { stack: "work-main", child: "main" });
          if (previewSide) run("layout.hide", { id: "panel" });
          if (on) return;
          if (workMain && (shared("over9k.preview") ?? {}).mode === "full") return run("layout.select", { stack: "work-main", child: "preview-full" });
          run("layout.select", { stack: "panel-body", child: "preview" }); run("layout.show", { id: "panel" });
        }).child(svg("mods/over9k-preview/icons/preview.svg").size(14)));
    };
    // One side panel for the window: Files, Changes or To-do stays as you left it
    // when you switch space, tab or pane (Herdr's tabs remember it per space).
    const panelButton = (id, label, icon, badge) => {
      const on = panel && !panel.hidden && body?.active === id;
      // An icon; its name opens out beside it on hover.
      return this.hint(t, id, label, h_flex().id(`panel-${id}`).h(26).when(!badge, el => el.w(28)).when(Boolean(badge), el => el.px(6).gap(4)).flex_none().items_center().justify_center().rounded(6)
        .on_hover((h, cx) => { if (h ? this.hoverPanel !== id : this.hoverPanel === id) { this.hoverPanel = h ? id : null; cx.notify(); } })
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else {
            if (id === "prompts") this.timelineAt = Date.now();
            // A block hidden by a saved click (Machines was, 12-25) would leave the stack on Files.
            if (find(body, id)?.hidden) run("layout.show", { id });
            run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" });
          }
        }).child(svg(icon).size(14)).when(Boolean(badge), el => el.child(badge)));
    };
    // Mike's copy: Ava Voice's panel (mods/voice), one click opens or closes it; a blue dot while it listens.
    const listening = shared("voice.listen") === true;
    const voiceBadge = listening ? div().size(6).rounded(3).bg("#2563EB") : null;
    // Pending asks: a count for the shown space, and a dim one when other spaces have some too.
    const pending = readState().asks.filter(a => a.state === "pending" && !a.notice);
    const here = pending.filter(a => a.space === (space?.id ?? focused()?.space)).length, elsewhere = pending.length - here;
    const asksBadge = pending.length ? h_flex().gap(3).items_center()
      .when(here > 0, el => el.child(div().h(16).min_w(16).px(5).rounded(8).flex().items_center().justify_center().text_size(10.5).font_semibold().bg(t.blocked).text_color(t.background).child(String(here))))
      .when(elsewhere > 0, el => el.child(div().text_size(10.5).text_color(t.dim).child(`+${elsewhere}`))) : null;
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      // Options › Look › Tabs in the top bar off: the sidebar lists them instead.
      .when(tabsOn, el => el.child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().children(shown.map(item)))
        .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .when(!tabsOn, el => el.child(div().flex_1()))
      .when(Boolean(find(body, "asks")), el => el.child(panelButton("asks", this.engine.config?.label ?? "Asks", "mods/over9k-tabs-plus/asks.svg", asksBadge)))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      // To-dos per project, shared with agents (over9k-todos).
      .when(todosOn, el => el.child(panelButton("todos", "To-do", "mods/workspace-chrome/circle-check.svg")))
      // Your prompts in the agent you're in, as a timeline (over9k-prompts).
      .when(timelineOn, el => el.child(panelButton("prompts", "Timeline", "mods/over9k-prompts/timeline.svg")))
      // An agent's skills, plugins and MCP servers (over9k-extensions).
      .when(extensionsOn && Boolean(find(body, "extensions")), el => el.child(panelButton("extensions", "Extensions", "mods/over9k-extensions/extensions.svg")))
      .when(Boolean(find(body, "voice-panel")), el => el.child(panelButton("voice-panel", listening ? "Ava Voice: listening" : "Ava Voice", "mods/voice/a-mono.svg", voiceBadge)))
      // Mike's copy: every machine's CPU, RAM and disk (machine-stats), one click.
      .when(Boolean(find(body, "stats")), el => el.child(panelButton("stats", "Machines", "mods/machine-stats/stat-cpu.svg")))
      // What you're building, live: a web page or a simulator (over9k-preview).
      .when(previewOn && Boolean(find(body, "preview")), el => el.child(previewButton()))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/over9k-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/over9k-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/over9k-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
