package privilegebroker

import (
	"context"
	"crypto/rand"
	"errors"
	"path/filepath"
	"strings"

	"scriptboard/internal/hostfiles"
	"scriptboard/internal/mcpaccess"
)

type hostFilesOAuthCredential struct {
	AccessToken string `json:"access_token"`
	Resource    string `json:"resource"`
	QuickRunID  string `json:"quick_run_id,omitempty"`
}

func (credential hostFilesOAuthCredential) valid(operation string) bool {
	return validCredentialSessionToken(credential.AccessToken) && credential.Resource != "" &&
		len(credential.Resource) <= 4096 && !strings.ContainsAny(credential.Resource, "\r\n\x00") &&
		len(credential.QuickRunID) <= 160 && !strings.ContainsAny(credential.QuickRunID, "\r\n\x00") &&
		(credential.QuickRunID == "" || operation == operationHostFilesPrepare)
}

type mcpQuickRunKey struct{}

func WithMCPQuickRun(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, mcpQuickRunKey{}, id)
}

// MCP carries its OAuth credential to the fixed Host Files operations, where
// the Broker can revalidate the current grant without a browser session.
func hostFilesOAuthFromContext(ctx context.Context, operation string) *hostFilesOAuthCredential {
	credential, ok := mcpaccess.CredentialFromContext(ctx)
	if !ok {
		return nil
	}
	result := &hostFilesOAuthCredential{AccessToken: credential.Token, Resource: credential.Resource}
	if operation == operationHostFilesPrepare {
		result.QuickRunID, _ = ctx.Value(mcpQuickRunKey{}).(string)
	}
	return result
}

func newHostFilesOAuthRequestID() string { return "mcp-" + rand.Text() }

type hostFilesOAuthAuthorizer interface {
	authorizeHostFilesOAuth(context.Context, hostFilesOAuthCredential, string, hostFilesWireRequest, Action, bool) (Actor, error)
}

func (security *DatabaseSecurity) authorizeHostFilesOAuth(ctx context.Context, credential hostFilesOAuthCredential, operation string, payload hostFilesWireRequest, action Action, recent bool) (Actor, error) {
	principal, err := security.mcp.Authenticate(ctx, credential.AccessToken, credential.Resource)
	if err != nil {
		return Actor{}, err
	}
	actor := Actor{UserID: principal.UserID, Username: principal.Username, Role: principal.Role, AuthenticationAssurance: 1}

	if operation == operationHostFilesPrepare && credential.QuickRunID != "" {
		if err := security.authorizeMCPQuickRunPreparation(ctx, principal, credential.QuickRunID, payload); err != nil {
			return Actor{}, err
		}
		return actor, nil
	}
	scope := mcpaccess.ScopeHostFilesRead
	if action != ActionHostFilesRead {
		scope = mcpaccess.ScopeHostFilesWrite
	}
	if !principal.Scopes[scope] {
		return Actor{}, errors.New("Host Files OAuth scope is missing")
	}
	if recent {
		if !principal.RecentHostFilesConsent(security.now()) {
			return Actor{}, errHostFilesOAuthStepUp
		}
		actor.RecentAuthentication = true
	}
	return actor, nil
}

var errHostFilesOAuthStepUp = errors.New("reauthorize the MCP client with recent authentication to move files or change permissions")

func (security *DatabaseSecurity) authorizeMCPQuickRunPreparation(ctx context.Context, principal mcpaccess.Principal, id string, payload hostFilesWireRequest) error {
	scope := mcpaccess.ScopeObserve
	if payload.DirectoryPrepare {
		scope = mcpaccess.ScopeExecute
	}
	if !principal.Scopes[scope] {
		return errors.New("Quick Run OAuth scope is missing")
	}
	var publishedPath string
	err := security.db.QueryRowContext(ctx, "SELECT script_path FROM quick_runs WHERE id = ? AND script_sha256 <> ''", id).Scan(&publishedPath)
	if err != nil {
		return errors.New("published Quick Run is unavailable")
	}
	if payload.DirectoryPrepare {
		publishedPath = filepath.Dir(publishedPath)
	}
	if hostfiles.ComparisonKey(publishedPath) != hostfiles.ComparisonKey(payload.Path) {
		return errors.New("path does not belong to the published Quick Run")
	}
	return nil
}
