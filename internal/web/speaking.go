package web

import "net/http"

// handleSpeaking tells the free listen loop on the voice page whether a
// spoken reply is queued or playing (Mike's say.ps1 holds the named lock
// Global\MikeSayQueue while it waits for the mic and plays). The page lets go
// of the microphone while it is, so the reply can play and is not heard back.
func (s *Server) handleSpeaking(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"speaking": sayQueueBusy()})
}
