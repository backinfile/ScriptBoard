package runner

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"runtime"
	"strings"
	"time"

	"scriptboard/internal/config"
	"scriptboard/internal/platformservice"
	"scriptboard/internal/runmanager"
	"scriptboard/internal/runnerhost"
)

func RunRunner(ctx context.Context, arguments []string, getenv func(string) string) error {
	flags := flag.NewFlagSet("scriptboard-runner", flag.ContinueOnError)
	configPath := flags.String("config", "", "absolute ScriptBoard configuration path")
	stateRoot := flags.String("state-root", "", "absolute ScriptBoard State Root")
	endpoint := flags.String("endpoint", "", "local IPC endpoint override")
	allowedIdentity := flags.String("allowed-identity", "", "authorized Web service OS identity")
	maximum := flags.Int("maximum", 16, "maximum concurrent Runs")
	developmentCurrentUser := flags.Bool("development-current-user", false, "authorize the current OS user for local development")
	if err := flags.Parse(arguments); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected Runner Host arguments: %v", flags.Args())
	}
	absolute, err := absoluteStateRoot(*stateRoot, "Runner Host")
	if err != nil {
		return err
	}
	if *maximum < 1 || *maximum > 32 {
		return errors.New("Runner Host --maximum must be between 1 and 32")
	}
	loaded, err := config.Load(RunnerConfigArguments(*configPath, absolute), getenv)
	if err != nil {
		return err
	}
	if !*developmentCurrentUser {
		if err := platformservice.ValidateRunnerRuntimeIdentity(loaded.RunnerIdentityMode); err != nil {
			return fmt.Errorf("refuse to start managed Runner Host with unsafe OS identity: %w", err)
		}
	}
	if !*developmentCurrentUser {
		if err := runmanager.InitializeRunnerMemory(loaded.Memory); err != nil {
			return fmt.Errorf("initialize Runner memory delegation: %w", err)
		}
	}
	policyState := "configured"
	if !*developmentCurrentUser {
		policyState = "applied"
	}
	fmt.Printf("Runner memory policy %s: total=%s per-run-default=%s process=%s swap=%s\n", policyState, loaded.Total, loaded.PerRun, loaded.Process, loaded.Swap)
	transport, err := runnerhost.Listen(runnerhost.TransportOptions{StateRoot: absolute, Endpoint: *endpoint, AllowedIdentity: *allowedIdentity, DevelopmentCurrentUser: *developmentCurrentUser})
	if err != nil {
		return err
	}
	defer transport.Close()
	// Manual development listeners have no service manager to wake them.
	var idleTimeout time.Duration
	if transport.SocketActivated || (runtime.GOOS == "windows" && !*developmentCurrentUser) {
		idleTimeout = loaded.RunnerIdleTimeout
	}
	server, err := runnerhost.NewServer(runnerhost.ServerOptions{Memory: loaded.Memory, Listener: transport.Listener, VerifyPeer: transport.VerifyPeer, ExecutorChains: loaded.ExecutorChains, Maximum: *maximum, IdleTimeout: idleTimeout})
	if err != nil {
		return err
	}
	server.Start()
	select {
	case <-ctx.Done():
		return server.Close(context.Background())
	case <-server.Drained():
		return nil
	}
}

func RunnerConfigArguments(configPath, stateRoot string) []string {
	arguments := []string{"--state-root", stateRoot}
	if path := strings.TrimSpace(configPath); path != "" {
		arguments = append([]string{"--config", path}, arguments...)
	}
	return arguments
}
