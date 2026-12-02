package main

import (
	"context"
	"fmt"
	"os"

	"scriptboard/internal/bootstrap/broker"
	"scriptboard/internal/secretredaction"
	"scriptboard/internal/shutdownsignal"
)

func main() {
	if handled, err := runAsWindowsService(os.Args[1:]); handled {
		if err != nil {
			fmt.Fprintln(os.Stderr, secretredaction.String("privileged Broker service error: "+err.Error()))
			os.Exit(1)
		}
		return
	}
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, secretredaction.String("privileged Broker error: "+err.Error()))
		os.Exit(1)
	}
}

func run(arguments []string) error {
	ctx, stop := shutdownsignal.Context(context.Background())
	defer stop()
	return runContext(ctx, arguments)
}

func runContext(ctx context.Context, arguments []string) error {
	return broker.RunBroker(ctx, arguments, os.Getenv)
}

func readBrokerSecretFile(path string) (string, error) {
	return broker.ReadBrokerSecretFile(path)
}

func protectBrokerSecretDirectory(path string) error {
	return broker.ProtectBrokerSecretDirectory(path)
}
