package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

func runForward(args []string) error {
	flags := flag.NewFlagSet("forward", flag.ContinueOnError)
	endpoint := flags.String("url", "", "ScriptBoard WS/WSS forwarding URL")
	listen := flags.String("listen", "127.0.0.1:0", "local loopback address and port")
	caFile := flags.String("ca", "", "trusted PEM certificate for WSS")
	insecure := flags.Bool("skip-verify", false, "skip TLS certificate validation (man-in-the-middle risk)")
	if err := flags.Parse(args); err != nil {
		return err
	}
	u, err := url.Parse(*endpoint)
	if err != nil || u.Host == "" || (u.Scheme != "ws" && u.Scheme != "wss") || u.User != nil || u.Path != "/remote/client" {
		return errors.New("provide the WS/WSS URL shown on the forwarding rule")
	}
	h, _, err := net.SplitHostPort(*listen)
	if err != nil || !net.ParseIP(h).IsLoopback() {
		return errors.New("listen address must be loopback")
	}
	token := os.Getenv("SCRIPTBOARD_FORWARD_TICKET")
	if token == "" {
		fmt.Fprint(os.Stderr, "Ticket: ")
		line, e := bufio.NewReader(os.Stdin).ReadString('\n')
		if e != nil && e != io.EOF {
			return e
		}
		token = strings.TrimSpace(line)
	}
	if token == "" {
		return errors.New("ticket required")
	}
	dialer := *websocket.DefaultDialer
	dialer.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: *insecure}
	if *caFile != "" {
		pem, e := os.ReadFile(*caFile)
		if e != nil {
			return e
		}
		roots, e := x509.SystemCertPool()
		if e != nil {
			roots = x509.NewCertPool()
		}
		if !roots.AppendCertsFromPEM(pem) {
			return errors.New("invalid CA certificate")
		}
		dialer.TLSClientConfig.RootCAs = roots
	}
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		return err
	}
	defer listener.Close()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { listener.Close() })
	defer stop()
	fmt.Fprintln(os.Stdout, listener.Addr())
	for {
		c, e := listener.Accept()
		if ctx.Err() != nil {
			return nil
		}
		if e != nil {
			return e
		}
		go func() {
			defer c.Close()
			ws, resp, e := dialer.DialContext(ctx, u.String(), http.Header{"Authorization": []string{"Bearer " + token}})
			if e != nil {
				if resp != nil {
					resp.Body.Close()
				}
				fmt.Fprintln(os.Stderr, e)
				return
			}
			defer ws.Close()
			watch := context.AfterFunc(ctx, func() { c.Close(); ws.Close() })
			defer watch()
			go func() {
				defer ws.Close()
				buf := make([]byte, 32768)
				for {
					n, e := c.Read(buf)
					if n > 0 {
						ws.SetWriteDeadline(time.Now().Add(15 * time.Second))
						if ws.WriteMessage(websocket.BinaryMessage, buf[:n]) != nil {
							return
						}
					}
					if e != nil {
						return
					}
				}
			}()
			for {
				kind, r, e := ws.NextReader()
				if e != nil || kind != websocket.BinaryMessage {
					return
				}
				if _, e = io.Copy(c, r); e != nil {
					return
				}
			}
		}()
	}
}
