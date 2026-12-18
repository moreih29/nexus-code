//go:build !linux && !darwin && !windows

package proctree

import "errors"

func Table() (map[int]Entry, error) {
	return nil, errors.New("process memory is not available on this platform")
}
