# Ava Voice: voice & software factory

Manage your Herdr agent swarm by voice. Hear when an agent finishes or needs you, and answer out loud instead of switching terminals, from your Mac or your iPhone. Works with Claude Code, Codex and other agents in herdr. When a goal is too big for one agent, Ava Voice's software factory can plan, build, review and merge it for you. Needs the Ava Voice daemon; talking needs Ava Voice.app or the iPhone app.

![Ava Voice: voice & software factory](preview.png)

`ava-voice setup` builds this layout on your computer from herdr-app's own window, so it keeps herdr-app's current look; the file here is that layout built from herdr-app 0.1.10's main window, for adding it by hand.

## What you see

The window starts with herdr-app's own main layout from version 0.1.10: spaces
and agents in the left sidebar, tabs and agent terminals in the middle, and
the status bar below. A 340 px Ava Voice block is appended at the right edge of
the root row. It can shrink to 44 px into the panel's rail, which opens the
full panel as a window, or grow to 720 px.

The panel has two tabs. **Conversation**: the Ava Voice conversation, questions
with a button per answer, a composer, voice controls and Settings, the same
daemon and conversation as the iPhone app. **Factory**: the software factory's
projects and each one's board (see the
[Software factory mod](https://github.com/kccarlos/herdr-sheepdog/tree/main/gallery/factory)).

## How it behaves

The layout is a fixed copy, so later changes to herdr-app's main layout do not
change it. herdr-app remembers resizing in its own layout state. The panel talks
to the ava-voice daemon on the same machine at `http://127.0.0.1:7777` unless
the shared setting `ava-voice.url` names another plain HTTP address.

The panel reads and changes Ava Voice through the daemon's HTTP API and event
stream. It never opens `/ws`, because that would replace the phone or browser
that holds the voice.

## Built from

- herdr-app's main root row, sidebar, tabs, active terminal pane, hidden Files and
  Changes panel, and status bar, unchanged.
- One `ava-voice` block as the last child of the root row, sized 340 px with a
  44 px minimum and a 720 px maximum.
- The runtime files from `mods/ava-voice/`, written into `mods/ava-voice/` here
  byte for byte by `make sync-layout`.

The panel's build brief is [the panel recipe](https://github.com/kccarlos/herdr-sheepdog/blob/main/RECIPE.md).

## Watch out

- **Adding it: `ava-voice` comes first.** The panel is a view of the ava-voice
  daemon on the same computer; alone it only says "Ava Voice isn't running". Run
  `ava-voice status` before copying anything. If there is no such program, stop,
  tell the person and have them install it in their own terminal, because setup
  asks them questions:
  `curl -fsSL https://raw.githubusercontent.com/kccarlos/herdr-sheepdog/main/scripts/install.sh | sh`.
  Carry on when they say it is done.
- **Adding it: prefer `ava-voice setup` to copying.** It asks, then installs this
  panel and layout, offers to switch, and keeps them up to date. Nothing is left
  to copy. After copying by hand, have the person run `ava-voice setup` too: the
  daemon does not update a copied panel until then.
- **Adding it: a taken name here is this same panel, so do not rename it.** The
  usual rename is for a different mod. If `mods/ava-voice/` or
  `layouts/ava-voice.json` is already there, `ava-voice setup` put it there. Keep
  it, copy only what is missing, then switch:
  `herdr-app do layout.switch '{"name":"ava-voice"}'`. A renamed copy would never
  be updated.
- **What the panel reaches, to say before adding it:** see "Network and
  programs" in [the panel recipe](https://github.com/kccarlos/herdr-sheepdog/blob/main/RECIPE.md).
  In short, only the daemon's address, and a few local programs (`open`,
  `pgrep`, `test`, `ava-voice`).
- **Talking needs Ava Voice.app on a Mac:**
  `brew install --cask kccarlos/tap/sheepdog-app`. Without it, typing and
  tapping still work, and the panel says how to get it.
- The window is herdr-app's main layout as shipped with version 0.1.10. It does
  not follow later changes to that layout.
- The panel never opens `/ws`.

## Done when

1. `herdr-app check` passes on the copied `mods/ava-voice` (it takes a mod folder,
   not a layout file).
2. The Ava Voice block is docked on the right and its rail appears below 160 px.
3. With the daemon running, the panel shows the conversation, an open question
   and its options, and the current voice state.
