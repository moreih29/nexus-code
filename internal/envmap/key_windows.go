package envmap

import "strings"

func SameKey(a, b string) bool {
	return strings.EqualFold(a, b)
}
