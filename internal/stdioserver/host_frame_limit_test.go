package stdioserver

import (
	"bytes"
	"errors"
	"strings"
	"testing"

	"github.com/nexus-code/nexus-code/internal/proto"
)

func TestWriteFrameRefusesAFrameOverTheLineLimit(t *testing.T) {
	h := newTestHost()
	var out bytes.Buffer
	h.out = &out
	err := h.WriteFrame(proto.Event("chat.line", strings.Repeat("x", maxLineBytes)))
	if !errors.Is(err, errFrameTooLong) {
		t.Fatalf("oversized frame = %v", err)
	}
	if out.Len() != 0 {
		t.Fatalf("wrote %d bytes of an oversized frame", out.Len())
	}
	if err := h.WriteFrame(proto.Event("chat.line", "ok")); err != nil || out.Len() == 0 {
		t.Fatalf("next frame = %v, %d bytes", err, out.Len())
	}
}
