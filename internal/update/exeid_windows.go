//go:build windows

package update

import "os"

// fileID has no device or inode on Windows; path, size and mtime identify
// the file.
func fileID(os.FileInfo) (dev, ino uint64) { return 0, 0 }
