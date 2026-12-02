package bootstrap

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"scriptboard/internal/config"
	"scriptboard/internal/installation"
	"scriptboard/internal/privilegebroker"
)

func TestApplicationInstallRootRejectsExecutableOutsideManagedRelease(t *testing.T) {
	root := t.TempDir()
	// GitHub-hosted Windows runners may expose Temp through a directory link.
	// Canonicalize the fixture root so only the executable-location check fails.
	var err error
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	stateRoot := filepath.Join(root, "state")
	installRoot := filepath.Join(root, "install")
	if err := os.MkdirAll(filepath.Join(stateRoot, "updates"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(installRoot, "versions", "1.0.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	metadata := installation.Metadata{
		Schema: installation.MetadataSchema, InstallID: "test-install", InstallRoot: installRoot,
		StateRoot: stateRoot, ServiceName: "ScriptBoard", ConfigPath: filepath.Join(root, "config.yaml"),
		OS: runtime.GOOS, Arch: runtime.GOARCH, ManagedLayout: true, Current: "1.0.0",
	}
	write := func(path string, value any) {
		t.Helper()
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(installRoot, "install.json"), metadata)
	write(filepath.Join(stateRoot, "updates", "install-ref.json"), map[string]any{
		"schema": installation.MetadataSchema, "install_id": metadata.InstallID, "install_root": installRoot,
	})

	if _, err := installation.OptionalRoot(stateRoot); err == nil || !strings.Contains(err.Error(), "outside the active Installed Release") {
		t.Fatalf("managed executable mismatch did not fail closed: %v", err)
	}
}

func TestRuntimeDependenciesFollowDeploymentMode(t *testing.T) {
	portable, err := webDependencies(config.Config{}, "")
	if err != nil {
		t.Fatal(err)
	}
	if portable.applicationProbe != nil || portable.kubernetesFactory != nil || portable.brokerEndpoint != "" {
		t.Fatalf("portable dependencies unexpectedly use Broker runtime: %#v", portable)
	}
	managed, err := webDependenciesWithIdentity(config.Config{StateRoot: t.TempDir()}, t.TempDir(), func() error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if managed.brokerEndpoint == "" {
		t.Fatal("managed dependencies have no Broker endpoint")
	}
	if _, ok := managed.applicationProbe.(*privilegebroker.ApplicationProbe); !ok {
		t.Fatalf("managed application probe type = %T", managed.applicationProbe)
	}
	if _, ok := managed.kubernetesFactory.(privilegebroker.KubernetesFactory); !ok {
		t.Fatalf("managed Kubernetes factory type = %T", managed.kubernetesFactory)
	}
	if _, ok := managed.kubeconfigManager.(*privilegebroker.RemoteKubeconfigManager); !ok {
		t.Fatalf("managed kubeconfig manager type = %T", managed.kubeconfigManager)
	}
}

func TestConnectOnDemandHostRetriesUntilEndpointIsReady(t *testing.T) {
	starts, attempts := 0, 0
	peerClosed := make(chan struct{})
	connection, err := connectOnDemandHost(context.Background(), func(context.Context) error {
		starts++
		return nil
	}, func(context.Context) (net.Conn, error) {
		attempts++
		if attempts < 3 {
			return nil, errors.New("endpoint is not ready")
		}
		client, peer := net.Pipe()
		go func() {
			_ = peer.Close()
			close(peerClosed)
		}()
		return client, nil
	}, "test host")
	if err != nil {
		t.Fatal(err)
	}
	_ = connection.Close()
	<-peerClosed
	if starts != 3 || attempts != 3 {
		t.Fatalf("starts=%d attempts=%d", starts, attempts)
	}
}

func TestReadSecurityEventTokenIsBoundedAndTrimmed(t *testing.T) {
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, []byte("  fixture-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	value, err := readSecurityEventToken(path)
	if err != nil || value != "fixture-token" {
		t.Fatalf("token=%q err=%v", value, err)
	}
	if err := os.WriteFile(path, []byte(strings.Repeat("x", 4097)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readSecurityEventToken(path); err == nil {
		t.Fatal("oversized security event token accepted")
	}
}

func TestValidateNetworkConfigurationRequiresCompleteTLSAndHostPort(t *testing.T) {
	for _, input := range [][3]string{{"127.0.0.1", "", ""}, {"127.0.0.1:8787", "cert.pem", ""}} {
		if err := validateNetworkConfiguration(input[0], input[1], input[2]); err == nil {
			t.Fatalf("invalid network configuration accepted: %v", input)
		}
	}
	if err := validateNetworkConfiguration("127.0.0.1:8787", "", ""); err != nil {
		t.Fatal(err)
	}
}
