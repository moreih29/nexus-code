package chat

import (
	"io/fs"
	"os"

	"golang.org/x/sys/windows"
)

func hasOtherLinks(path string, _ fs.FileInfo) bool {
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	var info windows.ByHandleFileInformation
	err = windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &info)
	return err == nil && info.NumberOfLinks > 1
}
