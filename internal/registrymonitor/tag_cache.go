package registrymonitor

import (
	"sync"
	"time"
)

const (
	maxCachedTags = 4096
	tagCacheTTL   = 10 * time.Minute
)

type inspectionScope struct {
	cardID   string
	revision string
}

type tagCacheKey struct {
	scope inspectionScope
	image string
	tag   string
}

type tagMetadataCache struct {
	mu      sync.Mutex
	entries map[tagCacheKey]registryManifestMetadata
	harbor  map[inspectionScope]harborCapability
}

func (cache *tagMetadataCache) get(key tagCacheKey) registryManifestMetadata {
	if key.scope.revision == "" {
		return registryManifestMetadata{}
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	metadata := cache.entries[key]
	if time.Now().Before(metadata.cacheUntil) {
		return metadata
	}
	delete(cache.entries, key)
	return registryManifestMetadata{}
}

func (cache *tagMetadataCache) put(key tagCacheKey, metadata registryManifestMetadata) {
	if key.scope.revision == "" {
		return
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if _, exists := cache.entries[key]; !exists && len(cache.entries) >= maxCachedTags {
		for oldKey := range cache.entries {
			delete(cache.entries, oldKey)
			break
		}
	}
	metadata.cacheUntil = time.Now().Add(tagCacheTTL)
	cache.entries[key] = metadata
}
