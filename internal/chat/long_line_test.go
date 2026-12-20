package chat

import (
	"bufio"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestTooLongLineKeepsItsHeadAndTheNextLine(t *testing.T) {
	long := `{"id":42,"result":{"thread":"` + strings.Repeat("x", 4096) + `"}}`
	reader := bufio.NewReaderSize(strings.NewReader(long+"\n"+`{"ok":true}`+"\n"), 64)
	line, head, err := readLineHead(reader, 1024)
	if !errors.Is(err, errLineTooLong) || line != nil {
		t.Fatalf("long line = %q, %v", line, err)
	}
	if string(droppedReplyID(head)) != "42" {
		t.Fatalf("dropped id = %q from %q", droppedReplyID(head), head)
	}
	line, head, err = readLineHead(reader, 1024)
	if err != nil || head != nil || strings.TrimSpace(string(line)) != `{"ok":true}` {
		t.Fatalf("next line = %q, %q, %v", line, head, err)
	}
	if _, _, err = readLineHead(reader, 1024); !errors.Is(err, io.EOF) {
		t.Fatalf("end = %v", err)
	}
}

func TestDroppedReplyIDOnlyNamesReplies(t *testing.T) {
	for head, want := range map[string]string{
		`{"id":7,"result":{`:                        "7",
		`{"id":"a-1","result":[`:                    `"a-1"`,
		` { "id" : 9 , "result" : {`:                "9",
		`{"id":7,"method":"item/tool/call"`:         "",
		`{"method":"item/completed","params":{"id"`: "",
		`{"error":{"message":"x"},"id":7}`:          "",
		`{"type":"assistant","message":{`:           "",
		``:                                          "",
	} {
		if got := string(droppedReplyID([]byte(head))); got != want {
			t.Errorf("droppedReplyID(%q) = %q, want %q", head, got, want)
		}
	}
}
