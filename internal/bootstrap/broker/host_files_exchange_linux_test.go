package broker

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestHostFilesExchangeGrantsWebGroupWriteAccess(t *testing.T) {
	root, err := prepareBrokerHostFilesStagingRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := configureHostFilesExchange(root, "", true); err != nil {
		t.Fatal(err)
	}
	for path, mode := range map[string]os.FileMode{
		filepath.Dir(root): 0o750,
		root:               os.ModeSetgid | 0o770,
	} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if got := info.Mode() & (os.ModePerm | os.ModeSetgid); got != mode {
			t.Errorf("%s permissions = %v, want %v", path, got, mode)
		}
		stat := info.Sys().(*syscall.Stat_t)
		if int(stat.Uid) != os.Geteuid() || int(stat.Gid) != os.Getegid() {
			t.Errorf("%s owner = %d:%d, want %d:%d", path, stat.Uid, stat.Gid, os.Geteuid(), os.Getegid())
		}
	}
}
