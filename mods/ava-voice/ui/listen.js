// The listening switch at the top of the panel: one button turns the
// computer's own speech recognizer on or off (the daemon runs it, GET/POST
// /api/listen), and one line says what it heard and where it went.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { button } from "./widgets.js";

const stop = (_e, cx) => cx.stop_propagation();

// `st`: the daemon's listen state, or null before the first answer.
export function listenBar(t, st, onToggle) {
  const on = Boolean(st?.on);
  const line = !st
    ? "Connecting…"
    : st.problem
      ? st.problem
      : on
        ? st.heard
          ? `Heard: “${st.heard}”${st.sent_to ? ` → ${st.sent_to}` : ""}`
          : "Listening. Talk to the agent you clicked, or say its name first."
        : "Off. Turn on to talk to your agents.";
  return h_flex()
    .w_full()
    .flex_none()
    .px(12)
    .py(8)
    .gap(10)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(button(t, "ava-listen", on ? "Listening: on" : "Listening: off", (_e, cx) => onToggle(cx), on).on_mouse_down("left", stop))
    .child(div().flex_1().min_w(0).text_size(11.5).text_color(st?.problem ? t.danger ?? t.foreground : t.muted).child(line));
}
