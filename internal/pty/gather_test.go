package pty

import (
	"bytes"
	"testing"
)

func TestGatherReadsJoinsWhatIsWaitingUpToOneChunk(t *testing.T) {
	reads := make(chan []byte, 8)
	reads <- []byte("bb")
	reads <- []byte("cc")
	batch, held := gatherReads([]byte("aa"), reads)
	if string(batch) != "aabbcc" || held != nil {
		t.Fatalf("batch %q, held %q", batch, held)
	}

	batch, held = gatherReads([]byte("alone"), reads)
	if string(batch) != "alone" || held != nil {
		t.Fatalf("an empty queue changed the chunk: %q, held %q", batch, held)
	}
}

func TestGatherReadsHoldsBackWhatWouldPassTheChunkSize(t *testing.T) {
	reads := make(chan []byte, 8)
	big := bytes.Repeat([]byte("x"), MaxChunkSize-1)
	reads <- []byte("yy")
	reads <- []byte("zz")
	batch, held := gatherReads(big, reads)
	if len(batch) != MaxChunkSize-1 || string(held) != "yy" {
		t.Fatalf("batch of %d bytes, held %q", len(batch), held)
	}
	if left := <-reads; string(left) != "zz" {
		t.Fatalf("the read after the held one was taken: %q", left)
	}
}

func TestGatherReadsStopsAtAClosedQueue(t *testing.T) {
	reads := make(chan []byte, 2)
	reads <- []byte("b")
	close(reads)
	batch, held := gatherReads([]byte("a"), reads)
	if string(batch) != "ab" || held != nil {
		t.Fatalf("batch %q, held %q", batch, held)
	}
}
