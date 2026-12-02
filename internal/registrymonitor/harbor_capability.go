package registrymonitor

import (
	"context"
	"io"
	"net/http"
	"strings"
	"time"
)

type harborCapability struct {
	supported bool
	expires   time.Time
}

func (client *Client) harborTimeSupported(ctx context.Context, config Config, scope inspectionScope, image, tag string) bool {
	cache := client.tagCache
	cache.mu.Lock()
	known := cache.harbor[scope]
	cache.mu.Unlock()
	if time.Now().Before(known.expires) {
		return known.supported
	}
	timeout := time.Second
	if scopedKey(ctx, image, tag).scope.revision != "" {
		// An ambiguous probe still permits artifact reads. Share that decision
		// briefly so a protected ping cannot cause a probe per historical tag.
		cache.rememberHarbor(scope, true, time.Minute)
		timeout = 4 * time.Second
	}
	probe, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(probe, http.MethodGet, config.Endpoint+"/api/v2.0/ping", nil)
	if err != nil {
		return true
	}
	if config.AuthMode == "basic" || config.Username != "" {
		request.SetBasicAuth(config.Username, config.Password)
	}
	response, err := client.doRegistryRequest(request)
	if err != nil {
		return true
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 64))
	response.Body.Close()
	if err != nil {
		return true
	}
	value := strings.TrimSpace(string(body))
	// The standard Distribution fallback is a plain-text 404. Keep querying
	// artifact times when a proxy, permission error, or timeout makes the result ambiguous.
	supported := response.StatusCode == http.StatusOK && strings.EqualFold(value, "pong")
	unsupported := missingHarborRoute(response, value)
	if !supported && !unsupported {
		return true
	}
	if unsupported {
		// Some proxies only forward Harbor's artifact routes. Verify the artifact
		// route before treating a missing ping as a standard Registry.
		artifact, err := client.harborArtifactRequest(probe, config, image, tag)
		if err != nil {
			return true
		}
		body, err := io.ReadAll(io.LimitReader(artifact.Body, 64))
		artifact.Body.Close()
		if err != nil || !missingHarborRoute(artifact, strings.TrimSpace(string(body))) {
			return true
		}
	}
	cache.rememberHarbor(scope, supported, harborCapabilityTTL)
	return supported
}

func (cache *tagMetadataCache) rememberHarbor(scope inspectionScope, supported bool, ttl time.Duration) {
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if _, exists := cache.harbor[scope]; !exists && len(cache.harbor) >= maxCachedTags {
		for old := range cache.harbor {
			delete(cache.harbor, old)
			break
		}
	}
	cache.harbor[scope] = harborCapability{supported: supported, expires: time.Now().Add(ttl)}
}

func missingHarborRoute(response *http.Response, body string) bool {
	return response.StatusCode == http.StatusNotFound && body == "404 page not found" &&
		strings.HasPrefix(response.Header.Get("Content-Type"), "text/plain")
}
