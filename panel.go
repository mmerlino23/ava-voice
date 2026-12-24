// Package herdrsheepdog ships the herdr-app panel with the sheepdog binary.
package herdrsheepdog

import "embed"

// Panel is the herdr-app mod that ships with this sheepdog build. It holds
// only runtime files: README and Node tests stay out.
//
//go:embed mods/ava-voice/main.js mods/ava-voice/mod.js mods/ava-voice/mod.json mods/ava-voice/logo.svg mods/ava-voice/model/*.js mods/ava-voice/net/*.js mods/ava-voice/ui/*.js
var Panel embed.FS

// Layout is the herdr-app layout that starts from Herdr's main layout with
// the Sheepdog panel docked on the right. setup installs it alongside Panel.
//
//go:embed ava-voice-layout/layouts/ava-voice.json
var Layout []byte

// AgentGuide is docs/agent-setup.md: the guide an AI agent follows to set
// sheepdog up for the person. sheepdog agent-guide prints it, so an agent
// reads the one that matches the installed version.
//
//go:embed docs/agent-setup.md
var AgentGuide []byte
