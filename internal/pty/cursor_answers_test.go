package pty

import "testing"

func TestOnlyTheNewestCursorQueryIsAnswered(t *testing.T) {
	var answers cursorAnswers
	send := func(input, want string) {
		t.Helper()
		if got := string(answers.dropStale([]byte(input))); got != want {
			t.Errorf("sent %q for %q, want %q", got, input, want)
		}
	}
	shiftF3 := "\x1b[1;2R"
	send(shiftF3, shiftF3)
	answers.noteOutput([]byte("a\x1b[6n"))
	send("x\x1b[3;4Ry", "x\x1b[3;4Ry")

	answers.noteOutput([]byte("\x1b[6n"))
	answers.noteOutput([]byte("b\x1b[6n"))
	send("ls", "ls")
	send("\x1b[3;4R", "")
	send("\x1b[5;6R", "\x1b[5;6R")
	send(shiftF3, shiftF3)

	answers.noteOutput([]byte("\x1b[6n\x1b[6n"))
	send("\x1b[3;4R\x1b[5;6R", "\x1b[5;6R")

	answers.noteOutput([]byte("\x1b[6n\x1b[6n"))
	answers.forget()
	answers.noteOutput([]byte("\x1b[6n"))
	send("\x1b[7;8R", "\x1b[7;8R")
}
