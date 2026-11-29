//go:build !windows

package envmap

func SameKey(a, b string) bool {
	return a == b
}
