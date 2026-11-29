package search

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"
	"unicode/utf8"
)

func TestCancelBeforeSearchRegistration(t *testing.T) {
	root := t.TempDir()
	must(t, os.WriteFile(filepath.Join(root, "match.txt"), []byte("needle\n"), 0o644))
	service := mustSearch(t, root)
	service.SetEventSink(func(_ string, payload any) error {
		if progress := payload.(ProgressPayload); progress.SearchID == "closed" {
			t.Error("canceled search sent progress")
		}
		return nil
	})
	ctx := context.Background()
	_, err := service.Cancel(ctx, mustJSON(t, CancelParams{SearchID: "closed"}))
	must(t, err)
	_, err = service.Text(ctx, mustJSON(t, Params{SearchID: "closed", Query: Query{Pattern: "needle"}}))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled search returned %v", err)
	}
	result, err := service.Text(ctx, mustJSON(t, Params{SearchID: "next", Query: Query{Pattern: "needle"}}))
	must(t, err)
	if result.(Complete).MatchesFound != 1 {
		t.Fatalf("replacement search returned %+v", result)
	}
}

func TestTextSearchBoundsPreviewOnLongLines(t *testing.T) {
	root := t.TempDir()
	long := strings.Repeat("é ab ", 256<<10/6)
	must(t, os.WriteFile(filepath.Join(root, "data.json"), []byte(long), 0o644))
	must(t, os.WriteFile(filepath.Join(root, "short.ts"), []byte("const ab = 1\n"), 0o644))

	service := mustSearch(t, root)
	frameBytes := 0
	matches := map[string][]Match{}
	service.SetEventSink(func(event string, payload any) error {
		data, err := json.Marshal(payload)
		must(t, err)
		frameBytes += len(data)
		for _, fm := range payload.(ProgressPayload).Batch {
			matches[fm.RelPath] = append(matches[fm.RelPath], fm.Matches...)
		}
		return nil
	})
	_, err := service.Text(context.Background(), mustJSON(t, Params{
		SearchID: "long",
		Query:    Query{Pattern: "ab", IsCaseSensitive: true, MaxResults: 2000},
	}))
	must(t, err)

	if got := matches["short.ts"]; len(got) != 1 || got[0].Preview != "const ab = 1" || got[0].PreviewStart != 0 {
		t.Fatalf("short line preview changed: %+v", got)
	}
	got := matches["data.json"]
	if len(got) != perFileMatchCap {
		t.Fatalf("long line matches = %d, want %d", len(got), perFileMatchCap)
	}
	longUnits := utf16.Encode([]rune(long))
	for _, m := range got {
		if len(m.Preview) > previewMaxBytes || !utf8.ValidString(m.Preview) {
			t.Fatalf("preview not bounded/valid: len=%d %+v", len(m.Preview), m.Range)
		}
		previewUnits := utf16.Encode([]rune(m.Preview))
		start, end := m.Range.StartCol-m.PreviewStart, m.Range.EndCol-m.PreviewStart
		if start < 0 || end > len(previewUnits) ||
			string(utf16.Decode(previewUnits[start:end])) != "ab" ||
			string(utf16.Decode(longUnits[m.Range.StartCol:m.Range.EndCol])) != "ab" {
			t.Fatalf("range does not map into preview: start=%d %+v", m.PreviewStart, m.Range)
		}
	}
	if frameBytes > 2<<20 {
		t.Fatalf("progress frames total %d bytes for a %d byte file", frameBytes, len(long))
	}
}

func TestTextSearchColumnsCountUTF16Units(t *testing.T) {
	root := t.TempDir()
	must(t, os.WriteFile(filepath.Join(root, "a.ts"), []byte("// 한글 😀 ab\n"), 0o644))

	service := mustSearch(t, root)
	var got []Match
	service.SetEventSink(func(event string, payload any) error {
		for _, fm := range payload.(ProgressPayload).Batch {
			got = append(got, fm.Matches...)
		}
		return nil
	})
	_, err := service.Text(context.Background(), mustJSON(t, Params{
		SearchID: "utf16",
		Query:    Query{Pattern: "ab", IsCaseSensitive: true, MaxResults: 10},
	}))
	must(t, err)

	want := Range{Line: 0, StartCol: 9, EndCol: 11}
	if len(got) != 1 || got[0].Range != want || got[0].PreviewStart != 0 {
		t.Fatalf("matches = %+v, want range %+v", got, want)
	}
}

func mustSearch(t *testing.T, root string) *Service {
	t.Helper()
	service, err := New(root)
	if err != nil {
		t.Fatal(err)
	}
	return service
}

func mustJSON(t *testing.T, value any) json.RawMessage {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestCutLineSplitsOnEveryLineBreak(t *testing.T) {
	for text, want := range map[string][]string{
		"alpha\r\nbeta\ngamma\rdelta": {"alpha", "beta", "gamma", "delta"},
		"":                            {""},
		"one\n":                       {"one", ""},
		"\r\n\r\rtail":                {"", "", "", "tail"},
		"ends\r":                      {"ends", ""},
	} {
		var got []string
		for rest, more := text, true; more; {
			var line string
			line, rest, more = cutLine(rest)
			got = append(got, line)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("lines of %q = %q, want %q", text, got, want)
		}
	}
}

func TestFindMatchesNumbersLinesAcrossMixedBreaks(t *testing.T) {
	re, err := compilePattern(Query{Pattern: "hit", IsCaseSensitive: true})
	must(t, err)
	got := findMatches([]byte("\ufeffhit\r\n\rno\n  hit hit"), re, 10, 10)
	var at [][2]int
	for _, match := range got {
		at = append(at, [2]int{match.Range.Line, match.Range.StartCol})
	}
	if want := [][2]int{{0, 0}, {3, 2}, {3, 6}}; !slices.Equal(at, want) {
		t.Fatalf("matches at %v, want %v", at, want)
	}
}

func TestLiteralPrefilterNeverHidesAMatch(t *testing.T) {
	texts := []string{
		"", "needle", "a NEEDLE b", "xNeEdLex", "nnnneedl", "needl\nneedle", "NEEDL", "nneeddllee",
		"line one\r\nthe Needle\r\n", "\u212aelvin", "kelvin", "ſtore", "Store", "한글 needle 한글",
	}
	patterns := []string{"needle", "Needle", "n", "e.", "kelvin", "store", "한글", "le\n"}
	for _, pattern := range patterns {
		for _, caseSensitive := range []bool{true, false} {
			for _, word := range []bool{true, false} {
				q := Query{Pattern: pattern, IsCaseSensitive: caseSensitive, IsWordMatch: word}
				re, err := compilePattern(q)
				must(t, err)
				mayMatch := literalPrefilter(q)
				for _, text := range texts {
					found := len(findMatches([]byte(text), re, 10, 10)) > 0
					if found && mayMatch != nil && !mayMatch([]byte(text)) {
						t.Fatalf("prefilter for %+v hid a match in %q", q, text)
					}
				}
			}
		}
	}
	if literalPrefilter(Query{Pattern: "a.b", IsRegExp: true}) != nil {
		t.Fatal("a regular expression must not be prefiltered as a literal")
	}
	if mayMatch := literalPrefilter(Query{Pattern: "needle"}); mayMatch([]byte("no such word here")) {
		t.Fatal("prefilter kept a text without the word")
	}
}

func TestTextRejectsOversizedFileBudget(t *testing.T) {
	service := mustSearch(t, t.TempDir())
	_, err := service.Text(context.Background(), mustJSON(t, Params{
		SearchID: "oversized-budget",
		Query:    Query{Pattern: "needle", MaxFileSize: 16<<20 + 1},
	}))
	if err == nil || !strings.Contains(err.Error(), "16 MiB") {
		t.Fatalf("expected a file budget error, got %v", err)
	}
}

func TestTextSearchKeepsWalkOrderAndStopsAtTheLimit(t *testing.T) {
	root := t.TempDir()
	const files = 300
	for i := range files {
		dir := filepath.Join(root, fmt.Sprintf("d%02d", i%7))
		must(t, os.MkdirAll(dir, 0o755))
		body := strings.Repeat("filler line\n", (i*37)%400) + "needle one\nneedle two\n"
		must(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("f%03d.txt", i)), []byte(body), 0o644))
	}
	service := mustSearch(t, root)
	run := func(id string, maxResults int) ([]string, int, Complete) {
		var paths []string
		matches := 0
		service.SetEventSink(func(_ string, payload any) error {
			for _, fm := range payload.(ProgressPayload).Batch {
				paths = append(paths, fm.RelPath)
				matches += len(fm.Matches)
			}
			return nil
		})
		result, err := service.Text(context.Background(), mustJSON(t, Params{
			SearchID: id,
			Query:    Query{Pattern: "needle", MaxResults: maxResults},
		}))
		must(t, err)
		return paths, matches, result.(Complete)
	}

	all, matches, done := run("all", 2000)
	if len(all) != files || matches != 2*files || done.LimitHit || done.FilesScanned != files {
		t.Fatalf("full search: %d files, %d matches, %+v", len(all), matches, done)
	}
	if !slices.IsSorted(all) {
		t.Fatalf("results left walk order: %v", all[:10])
	}

	limited, matches, done := run("limited", 51)
	if matches != 51 || !done.LimitHit || done.MatchesFound != 51 {
		t.Fatalf("limited search: %d matches, %+v", matches, done)
	}
	if !slices.Equal(limited, all[:26]) {
		t.Fatalf("limited search kept %v, want the first 26 files in walk order", limited)
	}
}

func TestTextSearchStopsWhenCanceled(t *testing.T) {
	root := t.TempDir()
	for i := range 200 {
		must(t, os.WriteFile(filepath.Join(root, fmt.Sprintf("f%03d.txt", i)), []byte("needle\n"), 0o644))
	}
	service := mustSearch(t, root)
	ctx, cancel := context.WithCancel(context.Background())
	service.SetEventSink(func(string, any) error {
		cancel()
		return nil
	})
	_, err := service.Text(ctx, mustJSON(t, Params{
		SearchID: "canceled",
		Query:    Query{Pattern: "needle", MaxResults: 2000},
	}))
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled search returned %v", err)
	}
}
