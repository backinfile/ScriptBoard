package broker

import (
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

func configureHostFilesExchange(root, allowedIdentity string, developmentCurrentUser bool) error {
	gid := os.Getegid()
	if !developmentCurrentUser {
		identity := strings.TrimSpace(allowedIdentity)
		if identity == "" {
			identity = "scriptboard-web"
		}
		account, err := user.Lookup(identity)
		if err != nil {
			return fmt.Errorf("look up Host Files exchange identity %q: %w", identity, err)
		}
		gid, err = strconv.Atoi(account.Gid)
		if err != nil || gid < 0 {
			return fmt.Errorf("invalid primary group for Host Files exchange identity %q", identity)
		}
	}

	const flags = unix.O_RDONLY | unix.O_DIRECTORY | unix.O_NOFOLLOW | unix.O_CLOEXEC
	inbox, err := unix.Open(filepath.Dir(root), flags, 0)
	if err != nil {
		return err
	}
	defer unix.Close(inbox)
	exchange, err := unix.Openat(inbox, filepath.Base(root), flags, 0)
	if err != nil {
		return err
	}
	defer unix.Close(exchange)

	// The Broker owns the exchange. Give the Web service group traversal on
	// inbox and write access on the exchange so it can stage uploads and edits.
	if err := unix.Fchown(inbox, os.Geteuid(), gid); err != nil {
		return err
	}
	if err := unix.Fchmod(inbox, 0o750); err != nil {
		return err
	}
	if err := unix.Fchown(exchange, os.Geteuid(), gid); err != nil {
		return err
	}
	// The Web service stages files under its primary group. Ordinary group
	// access works under the managed Broker's systemd RestrictSUIDSGID policy.
	return unix.Fchmod(exchange, 0o770)
}
