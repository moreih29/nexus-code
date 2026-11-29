package envmap

import (
	"os"
	"sort"
	"strings"
)

func FromProcess(keep func(key string) bool) map[string]string {
	merged := make(map[string]string)
	for _, entry := range os.Environ() {
		key, value, ok := strings.Cut(entry, "=")
		if !ok || (keep != nil && !keep(key)) {
			continue
		}
		merged[key] = value
	}
	return merged
}

func Set(env map[string]string, key, value string) {
	for existing := range env {
		if SameKey(existing, key) {
			delete(env, existing)
		}
	}
	env[key] = value
}

func HasKey(env map[string]string, key string) bool {
	for existing := range env {
		if SameKey(existing, key) {
			return true
		}
	}
	return false
}

func PrependPath(env map[string]string, dir string) {
	sep := string(os.PathListSeparator)
	for key, value := range env {
		if SameKey(key, "PATH") {
			if value == dir || strings.HasPrefix(value, dir+sep) {
				return
			}
			if value != "" {
				dir += sep + value
			}
			env[key] = dir
			return
		}
	}
	env["PATH"] = dir
}

func HasLocale(env map[string]string) bool {
	for _, key := range []string{"LANG", "LC_ALL", "LC_CTYPE"} {
		if env[key] != "" {
			return true
		}
	}
	return false
}

func List(env map[string]string) []string {
	keys := make([]string, 0, len(env))
	for key := range env {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	list := make([]string, 0, len(keys))
	for _, key := range keys {
		list = append(list, key+"="+env[key])
	}
	return list
}
