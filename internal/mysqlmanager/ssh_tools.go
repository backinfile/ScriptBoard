package mysqlmanager

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"strconv"
	"time"

	"scriptboard/internal/remoteworkspace"
)

// A job gets its own loopback listener. Verified connections negotiate MySQL
// TLS on the remote leg using the database hostname from the saved instance.
func (m *Manager) toolEndpoint(ctx context.Context, i Instance, flavor string) (Instance, func(), error) {
	noop := func() {}
	var host string
	if m.workspace != nil {
		var err error
		host, err = m.workspace.DatabaseHost(ctx, "mysql", i.ID)
		if err != nil {
			return i, noop, err
		}
	}
	// Older MariaDB clients may fall back to plaintext with --ssl. Negotiate
	// required TLS before forwarding credentials, including for direct connections.
	requireTLS := flavor == "mariadb" && i.TLSMode == TLSRequired
	if host == "" && !requireTLS {
		return i, noop, nil
	}
	target := net.JoinHostPort(i.Host, strconv.Itoa(i.Port))
	var cfg *tls.Config
	if requireTLS {
		cfg = &tls.Config{ServerName: i.Host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: true} // User explicitly selected encryption without certificate verification.
	} else if i.TLSMode == TLSVerifyIdentity {
		pem, e := os.ReadFile(i.CAPath)
		if e != nil {
			return i, noop, e
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(pem) {
			return i, noop, errors.New("invalid MySQL CA")
		}
		cfg = &tls.Config{ServerName: i.Host, RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	l, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		return i, noop, e
	}
	life, cancel := context.WithCancel(ctx)
	cleanup := func() { cancel(); l.Close() }
	go func() {
		for {
			local, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer local.Close()
				var upstream net.Conn
				var e error
				if host != "" {
					upstream, e = m.workspace.DialHost(life, host, target)
				} else {
					upstream, e = (&net.Dialer{}).DialContext(life, "tcp", target)
				}
				if e != nil {
					return
				}
				remote := upstream
				defer upstream.Close()
				stop := context.AfterFunc(life, func() { local.Close(); upstream.Close() })
				defer stop()
				if cfg != nil {
					_ = local.SetDeadline(time.Now().Add(12 * time.Second))
					_ = remote.SetDeadline(time.Now().Add(12 * time.Second))
					remote, e = verifiedMySQLRelay(life, local, remote, cfg)
					if e != nil {
						return
					}
					_ = local.SetDeadline(time.Time{})
					_ = remote.SetDeadline(time.Time{})
				}
				remoteworkspace.Relay(local, remote)
			}()
		}
	}()
	i.Host = "127.0.0.1"
	i.Port = l.Addr().(*net.TCPAddr).Port
	if cfg != nil {
		i.TLSMode = TLSDisabled
		i.CAPath = ""
	}
	return i, cleanup, nil
}
func mysqlPacket(c net.Conn) ([]byte, error) {
	h := make([]byte, 4)
	if _, e := io.ReadFull(c, h); e != nil {
		return nil, e
	}
	n := int(h[0]) | int(h[1])<<8 | int(h[2])<<16
	if n > 1<<20 {
		return nil, errors.New("oversized MySQL greeting")
	}
	p := make([]byte, 4+n)
	copy(p, h)
	_, e := io.ReadFull(c, p[4:])
	return p, e
}
func verifiedMySQLRelay(ctx context.Context, local, remote net.Conn, cfg *tls.Config) (net.Conn, error) {
	greeting, e := mysqlPacket(remote)
	if e != nil {
		return nil, e
	}
	if _, e = local.Write(greeting); e != nil {
		return nil, e
	}
	login, e := mysqlPacket(local)
	if e != nil {
		return nil, e
	}
	if len(login) < 36 {
		return nil, errors.New("short MySQL handshake")
	}
	flags := binary.LittleEndian.Uint32(login[4:]) | 0x800
	binary.LittleEndian.PutUint32(login[4:], flags)
	request := append([]byte(nil), login[:36]...)
	request[0], request[1], request[2] = 32, 0, 0
	if _, e = remote.Write(request); e != nil {
		return nil, e
	}
	secure := tls.Client(remote, cfg)
	if e = secure.HandshakeContext(ctx); e != nil {
		return nil, e
	}
	login[3]++
	if _, e = secure.Write(login); e != nil {
		return nil, e
	}
	// Authentication responses include the additional SSLRequest on the remote
	// side. Relay each packet with the proper sequence until authentication ends.
	for {
		p, e := mysqlPacket(secure)
		if e != nil {
			return nil, e
		}
		if len(p) < 5 {
			return nil, errors.New("short authentication response")
		}
		p[3]--
		if _, e = local.Write(p); e != nil {
			return nil, e
		}
		if p[4] == 0 || p[4] == 0xff {
			break
		}
		if len(p) == 6 && p[4] == 1 && p[5] == 3 {
			continue
		}
		p, e = mysqlPacket(local)
		if e != nil {
			return nil, e
		}
		p[3]++
		if _, e = secure.Write(p); e != nil {
			return nil, e
		}
	}
	return secure, nil
}
