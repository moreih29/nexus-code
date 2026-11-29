package envmap

import (
	"os"
	"reflect"
	"testing"
)

func TestPrependPathPutsTheDirFirstOnce(t *testing.T) {
	sep := string(os.PathListSeparator)
	env := map[string]string{"PATH": "base"}

	PrependPath(env, "wrap")
	PrependPath(env, "wrap")

	if got, want := env["PATH"], "wrap"+sep+"base"; got != want {
		t.Fatalf("PATH = %q, want %q", got, want)
	}
}

func TestPrependPathSetsAMissingPath(t *testing.T) {
	env := map[string]string{}

	PrependPath(env, "wrap")

	if env["PATH"] != "wrap" {
		t.Fatalf("PATH = %q, want %q", env["PATH"], "wrap")
	}
}

func TestSetReplacesTheSameKey(t *testing.T) {
	env := map[string]string{"A": "1", "B": "2"}

	Set(env, "A", "3")

	if !reflect.DeepEqual(env, map[string]string{"A": "3", "B": "2"}) {
		t.Fatalf("env = %v", env)
	}
	if !HasKey(env, "B") || HasKey(env, "C") {
		t.Fatalf("HasKey disagrees with %v", env)
	}
}

func TestListSortsByKey(t *testing.T) {
	got := List(map[string]string{"B": "2", "A": "1"})

	if !reflect.DeepEqual(got, []string{"A=1", "B=2"}) {
		t.Fatalf("List = %v", got)
	}
}

func TestHasLocaleNeedsAValue(t *testing.T) {
	if HasLocale(map[string]string{"LANG": ""}) {
		t.Fatal("an empty LANG counted as a locale")
	}
	if !HasLocale(map[string]string{"LC_CTYPE": "en_US.UTF-8"}) {
		t.Fatal("LC_CTYPE did not count as a locale")
	}
}
