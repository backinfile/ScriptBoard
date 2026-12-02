package mysqlmanager

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"fmt"
	"net"
	"net/http/httptest"
	"testing"
	"time"
)

// The database sees an extra SSLRequest. The CLI must receive the original
// sequence numbers and the remote certificate must match its database name.
func TestVerifiedMySQLToolHandshake(t *testing.T) {
	cert := httptest.NewTLSServer(nil)
	defer cert.Close()
	roots := x509.NewCertPool()
	roots.AddCert(cert.Certificate())
	external, local := net.Pipe()
	remote, db := net.Pipe()
	defer external.Close()
	defer local.Close()
	defer remote.Close()
	defer db.Close()
	deadline := time.Now().Add(3 * time.Second)
	for _, c := range []net.Conn{external, local, remote, db} {
		_ = c.SetDeadline(deadline)
	}
	result := make(chan error, 1)
	go func() {
		_, e := db.Write([]byte{1, 0, 0, 0, 10})
		if e != nil {
			result <- e
			return
		}
		ssl, e := mysqlPacket(db)
		if e != nil {
			result <- e
			return
		}
		if ssl[3] != 1 || binary.LittleEndian.Uint32(ssl[4:])&0x800 == 0 {
			result <- fmt.Errorf("invalid SSLRequest")
			return
		}
		socket := tls.Server(db, cert.TLS)
		login, e := mysqlPacket(socket)
		if e != nil {
			result <- e
			return
		}
		if login[3] != 2 {
			result <- fmt.Errorf("login sequence %d", login[3])
			return
		}
		_, e = socket.Write([]byte{1, 0, 0, 3, 0})
		result <- e
	}()
	peer := make(chan error, 1)
	go func() {
		_, e := mysqlPacket(external)
		if e != nil {
			peer <- e
			return
		}
		login := make([]byte, 36)
		login[0], login[3] = 32, 1
		_, e = external.Write(login)
		if e != nil {
			peer <- e
			return
		}
		p, e := mysqlPacket(external)
		if e == nil && p[3] != 2 {
			e = fmt.Errorf("client sequence %d", p[3])
		}
		peer <- e
	}()
	_, e := verifiedMySQLRelay(context.Background(), local, remote, &tls.Config{ServerName: cert.Certificate().DNSNames[0], RootCAs: roots, MinVersion: tls.VersionTLS12})
	if e != nil {
		t.Fatal(e)
	}
	if e = <-result; e != nil {
		t.Fatal(e)
	}
	if e = <-peer; e != nil {
		t.Fatal(e)
	}
}
