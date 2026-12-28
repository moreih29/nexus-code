package pty

import (
	"bytes"
	"regexp"
	"sync"
)

const cursorQuery = "\x1b[6n"

var cursorAnswer = regexp.MustCompile(`\x1b\[\d+;\d+R`)

type cursorAnswers struct {
	mu      sync.Mutex
	pending bool
	stale   int
}

func (c *cursorAnswers) noteOutput(chunk []byte) {
	asked := bytes.Count(chunk, []byte(cursorQuery))
	if asked == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.pending {
		c.pending = true
		asked--
	}
	c.stale += asked
}

func (c *cursorAnswers) dropStale(input []byte) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.pending {
		return input
	}
	return cursorAnswer.ReplaceAllFunc(input, func(answer []byte) []byte {
		if c.stale > 0 {
			c.stale--
			return nil
		}
		c.pending = false
		return answer
	})
}

func (c *cursorAnswers) forget() {
	c.mu.Lock()
	c.pending, c.stale = false, 0
	c.mu.Unlock()
}
