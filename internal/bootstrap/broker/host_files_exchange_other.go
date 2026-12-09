//go:build !linux

package broker

func configureHostFilesExchange(_, _ string, _ bool) error { return nil }
