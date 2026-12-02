package broker

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"scriptboard/internal/clusterstatus"
	"scriptboard/internal/kubeconfigmanager"
)

func TestPrepareBrokerHostFilesStagingRootRemovesOnlyRetiredUploads(t *testing.T) {
	stateRoot := t.TempDir()
	retired := filepath.Join(stateRoot, "inbox", "uploads", "legacy-payload")
	exchangeSentinel := filepath.Join(stateRoot, "inbox", "host-files-broker", "active-exchange")
	if err := os.MkdirAll(filepath.Dir(retired), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(retired, []byte("retired"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(exchangeSentinel), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exchangeSentinel, []byte("active"), 0o600); err != nil {
		t.Fatal(err)
	}

	root, err := prepareBrokerHostFilesStagingRoot(stateRoot)
	if err != nil {
		t.Fatal(err)
	}
	if root != filepath.Dir(exchangeSentinel) {
		t.Fatalf("staging root=%q, want %q", root, filepath.Dir(exchangeSentinel))
	}
	if _, err := os.Stat(retired); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("retired upload remains: %v", err)
	}
	if content, err := os.ReadFile(exchangeSentinel); err != nil || string(content) != "active" {
		t.Fatalf("Broker exchange changed content=%q error=%v", content, err)
	}
}

func TestBrokerKubernetesServiceResolvesSavedConnection(t *testing.T) {
	db, err := sql.Open("sqlite", "file:broker-kubernetes-resolver?mode=memory&cache=shared")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE kubernetes_connection (id TEXT PRIMARY KEY, name TEXT, kubeconfig_path TEXT, context_name TEXT, physical_host_label TEXT, operation_mode TEXT)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO kubernetes_connection VALUES ('k8s-local','Local','C:\\secure\\kubeconfig','production','infra.example.com/physical-host','limited')`); err != nil {
		t.Fatal(err)
	}
	connection, found, err := (brokerKubernetesService{db: db, factory: clusterstatus.HTTPFactory{}}).ResolveConnection(context.Background(), "k8s-local")
	if err != nil || !found || connection.Name != "Local" || connection.Context != "production" || connection.PhysicalHostLabel != "infra.example.com/physical-host" || connection.Mode != clusterstatus.ModeLimited {
		t.Fatalf("connection=%#v found=%v err=%v", connection, found, err)
	}
}

func TestBrokerKubeconfigManagerReadsAndExportsRegisteredExternalPath(t *testing.T) {
	db, err := sql.Open("sqlite", "file:broker-kubeconfig-manager?mode=memory&cache=shared")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE kubernetes_connection (id TEXT PRIMARY KEY, kubeconfig_path TEXT)`); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "root-only-k3s.yaml")
	fixture := `apiVersion: v1
kind: Config
clusters: []
users: []
contexts: []
current-context: ""
`
	if err := os.WriteFile(path, []byte(fixture), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO kubernetes_connection VALUES ('k3s', ?)`, path); err != nil {
		t.Fatal(err)
	}
	manager := newBrokerKubeconfigManager(db, filepath.Join(t.TempDir(), "state"), "")
	snapshot, err := manager.Inspect(context.Background(), path)
	if err != nil || !snapshot.Exists {
		t.Fatalf("snapshot=%#v err=%v", snapshot, err)
	}
	if exportable, err := manager.Exportable(context.Background(), path); err != nil || !exportable {
		t.Fatalf("external kubeconfig exportable=%v err=%v", exportable, err)
	}
	downloaded, err := manager.Download(context.Background(), path)
	if err != nil || string(downloaded) != fixture {
		t.Fatalf("downloaded=%q err=%v", downloaded, err)
	}
	if _, err := manager.Download(context.Background(), path+".unregistered"); err == nil {
		t.Fatal("Broker exported an unregistered kubeconfig")
	}
	var _ kubeconfigmanager.Manager = manager
}

func TestBrokerKubeconfigManagerExportsRegisteredCrossVolumePath(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows cross-volume path behavior")
	}
	db, err := sql.Open("sqlite", "file:broker-kubeconfig-cross-volume?mode=memory&cache=shared")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE kubernetes_connection (id TEXT PRIMARY KEY, kubeconfig_path TEXT)`); err != nil {
		t.Fatal(err)
	}
	path := `C:\Users\Administrator\.kube\config`
	if _, err := db.Exec(`INSERT INTO kubernetes_connection VALUES ('k8s', ?)`, path); err != nil {
		t.Fatal(err)
	}
	manager := newBrokerKubeconfigManager(db, `D:\app\scriptBoard\state`, "")
	if exportable, err := manager.Exportable(context.Background(), path); err != nil || !exportable {
		t.Fatalf("cross-volume kubeconfig exportable=%v err=%v", exportable, err)
	}
}
