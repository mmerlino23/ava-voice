//go:build windows

package web

import "os"

// folderOpenFlags: Windows has no O_DIRECTORY and no blocking FIFOs in the
// file system; the Stat after the open refuses a file.
const folderOpenFlags = os.O_RDONLY
