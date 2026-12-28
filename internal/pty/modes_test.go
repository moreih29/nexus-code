//go:build !windows

package pty

import (
	"strings"
	"testing"
)

func replayOf(s *session) string {
	s.ringMu.Lock()
	defer s.ringMu.Unlock()
	return string(s.ringContentsLocked())
}

func TestReplayTurnsBackOnTheModesOfDroppedOutput(t *testing.T) {
	cases := []struct{ name, output, want string }{
		{"a full-screen program", "\x1b[?1049h\x1b[?1h\x1b=\x1b[?1000;1006h\x1b[?25l", "\x1b[?1h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[?1049h\x1b="},
		{"modes turned off again", "\x1b[?1049h\x1b[?2004h\x1b[?25l\x1b[?25h\x1b[?2004l\x1b[?1049l", ""},
		{"a full reset", "\x1b[?1049h\x1b[?2004h\x1bc", ""},
		{"a soft reset keeps the screen and the mouse", "\x1b[?1049h\x1b[?1000h\x1b[?2004h\x1b[!p", "\x1b[?1000h\x1b[?1049h"},
		{"a broken sequence", "\x1b[?10\x1b[?2004h\x1b\x1b[?1000h", "\x1b[?1000h\x1b[?2004h"},
		{"a held frame", "\x1b[?2026h", ""},
	}
	for _, c := range cases {
		for _, size := range []int{1, 3, 1000} {
			s := newBareSession(32)
			for rest := c.output; rest != ""; {
				n := min(size, len(rest))
				s.ringAppend([]byte(rest[:n]))
				rest = rest[n:]
			}
			s.ringAppend([]byte("\n" + strings.Repeat("x", 40) + "\nlast\n"))
			if got := replayOf(s); got != c.want+"last\n" {
				t.Errorf("%s in %d-byte writes: replay = %q, want %q", c.name, size, got, c.want+"last\n")
			}
		}
	}
}

func TestReplayTakesModesFromTheLineItCuts(t *testing.T) {
	s := newBareSession(24)
	s.ringAppend([]byte("0123456789" + "abc\x1b[?2004hdef\nnext\n"))
	if got := replayOf(s); got != "\x1b[?2004hnext\n" {
		t.Fatalf("replay = %q", got)
	}
}

func BenchmarkRingAppendWhenFull(b *testing.B) {
	s := newBareSession(RingCapBytes)
	chunk := []byte(strings.Repeat("\x1b[38;5;12mword \x1b[0m", MaxChunkSize/20))
	b.SetBytes(int64(len(chunk)))
	for b.Loop() {
		s.ringAppend(chunk)
	}
}
