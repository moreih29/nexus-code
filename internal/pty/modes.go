package pty

import (
	"bytes"
	"maps"
	"slices"
	"strconv"
	"strings"
)

const maxControlSequence = 128

var modesOnByDefault = map[int]bool{7: true, 25: true}

var modesNotKept = map[int]bool{3: true, 2026: true}

type modeTracker struct {
	changed map[int]bool
	keypad  bool
	partial []byte
}

func (m *modeTracker) clone() modeTracker {
	return modeTracker{changed: maps.Clone(m.changed), keypad: m.keypad, partial: bytes.Clone(m.partial)}
}

func (m *modeTracker) feed(data []byte) {
	if len(m.partial) > 0 {
		data = append(m.partial, data...)
		m.partial = nil
	}
	for {
		at := bytes.IndexByte(data, 0x1b)
		if at < 0 {
			return
		}
		data = data[at:]
		length := controlLength(data)
		if length == 0 {
			if len(data) <= maxControlSequence {
				m.partial = bytes.Clone(data)
				return
			}
			length = 1
		}
		m.apply(string(data[1:length]))
		data = data[length:]
	}
}

func controlLength(data []byte) int {
	if len(data) < 2 {
		return 0
	}
	if data[1] == 0x1b {
		return 1
	}
	if data[1] != '[' {
		return 2
	}
	for i := 2; i < len(data); i++ {
		switch c := data[i]; {
		case c == 0x1b:
			return i
		case c >= 0x40 && c <= 0x7e:
			return i + 1
		}
	}
	return 0
}

func (m *modeTracker) apply(sequence string) {
	switch sequence {
	case "c":
		m.changed, m.keypad = nil, false
		return
	case "[!p":
		for _, mode := range []int{1, 6, 7, 25, 1004, 2004} {
			delete(m.changed, mode)
		}
		m.keypad = false
		return
	case "=", ">":
		m.keypad = sequence == "="
		return
	}
	params, private := strings.CutPrefix(sequence, "[?")
	if !private || params == "" {
		return
	}
	last := len(params) - 1
	on := params[last] == 'h'
	if !on && params[last] != 'l' {
		return
	}
	for _, param := range strings.Split(params[:last], ";") {
		mode, err := strconv.Atoi(param)
		if err != nil || modesNotKept[mode] {
			continue
		}
		if on == modesOnByDefault[mode] {
			delete(m.changed, mode)
			continue
		}
		if m.changed == nil {
			m.changed = map[int]bool{}
		}
		m.changed[mode] = on
	}
}

func (m *modeTracker) sequences() []byte {
	var out []byte
	for _, mode := range slices.Sorted(maps.Keys(m.changed)) {
		out = append(out, "\x1b[?"...)
		out = strconv.AppendInt(out, int64(mode), 10)
		if m.changed[mode] {
			out = append(out, 'h')
		} else {
			out = append(out, 'l')
		}
	}
	if m.keypad {
		out = append(out, "\x1b="...)
	}
	return out
}
