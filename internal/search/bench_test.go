package search

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func loadSources(b *testing.B) [][]byte {
	b.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		b.Fatal(err)
	}
	var files [][]byte
	for _, dir := range []string{"src", "internal"} {
		_ = filepath.WalkDir(filepath.Join(root, dir), func(path string, entry os.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return nil
			}
			if !strings.HasSuffix(path, ".ts") && !strings.HasSuffix(path, ".tsx") && !strings.HasSuffix(path, ".go") {
				return nil
			}
			if data, err := os.ReadFile(path); err == nil {
				files = append(files, data)
			}
			return nil
		})
	}
	if len(files) == 0 {
		b.Skip("no sources found")
	}
	return files
}

func benchmarkFindMatches(b *testing.B, q Query) {
	files := loadSources(b)
	re, err := compilePattern(q)
	if err != nil {
		b.Fatal(err)
	}
	mayMatch := literalPrefilter(q)
	b.ResetTimer()
	for b.Loop() {
		for _, buf := range files {
			if mayMatch != nil && !mayMatch(buf) {
				continue
			}
			findMatches(buf, re, perFileMatchCap, defaultMaxResults)
		}
	}
}

func BenchmarkFindMatchesLiteral(b *testing.B) {
	benchmarkFindMatches(b, Query{Pattern: "useSyncExternalStore", IsCaseSensitive: true})
}

func BenchmarkFindMatchesLiteralIgnoreCase(b *testing.B) {
	benchmarkFindMatches(b, Query{Pattern: "useSyncExternalStore"})
}

func BenchmarkFindMatchesRegExp(b *testing.B) {
	benchmarkFindMatches(b, Query{Pattern: `use[A-Z]\w+Store\(`, IsRegExp: true, IsCaseSensitive: true})
}

func benchmarkService(b *testing.B) *Service {
	b.Helper()
	root, err := filepath.Abs("../..")
	if err != nil {
		b.Fatal(err)
	}
	service, err := New(root)
	if err != nil {
		b.Fatal(err)
	}
	service.SetEventSink(func(string, any) error { return nil })
	return service
}

func BenchmarkTextWalk(b *testing.B) {
	service := benchmarkService(b)
	id := 0
	for b.Loop() {
		id++
		raw, _ := json.Marshal(Params{SearchID: strconv.Itoa(id), Query: Query{Pattern: "useSyncExternalStore"}})
		if _, err := service.Text(context.Background(), raw); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkFilesWalk(b *testing.B) {
	service := benchmarkService(b)
	raw, _ := json.Marshal(FilesParams{Query: "msglist"})
	for b.Loop() {
		if _, err := service.Files(context.Background(), raw); err != nil {
			b.Fatal(err)
		}
	}
}
