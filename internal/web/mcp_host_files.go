package web

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"

	"scriptboard/internal/hostfiles"
	"scriptboard/internal/identity"
	"scriptboard/internal/mcpaccess"
	"scriptboard/internal/mcpserver"
)

var _ mcpserver.HostFilesBackend = (*App)(nil)

func (a *App) auditMCPHostFiles(p mcpaccess.Principal, action, target, result string) {
	a.recordAuditWithActor(action, target, result, "mcp:"+p.ClientID, p.UserID, p.Username, identity.Role(p.Role))
}

func requireRecentFileConsent(p mcpaccess.Principal) error {
	if !p.RecentHostFilesConsent(time.Now()) {
		return errors.New("reauthorize the MCP client with recent authentication for this operation")
	}
	return nil
}

type mcpHostEntry struct {
	Name       string         `json:"name"`
	Path       string         `json:"path"`
	Kind       hostfiles.Kind `json:"kind"`
	Size       int64          `json:"size"`
	ModifiedAt time.Time      `json:"modified_at,omitzero"`
	Hidden     bool           `json:"hidden,omitempty"`
}

func (a *App) MCPListHostFiles(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostListInput) (any, error) {
	if input.Offset < 0 {
		return nil, errors.New("offset must be nonnegative")
	}
	var entries []hostfiles.Entry
	var err error
	if input.Path == "" {
		entries, err = a.hostRoots(ctx)
	} else {
		entries, err = a.hostList(ctx, input.Path)
	}
	if err != nil {
		return nil, err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Path < entries[j].Path })
	begin := min(input.Offset, len(entries))
	limit := input.Limit
	if limit <= 0 {
		limit = 50
	}
	end := min(begin+min(limit, 100), len(entries))
	result := make([]mcpHostEntry, 0, end-begin)
	for _, entry := range entries[begin:end] {
		result = append(result, mcpHostEntry{entry.Name, entry.Path, entry.Kind, entry.Size, entry.ModifiedAt, entry.Hidden})
	}
	response := map[string]any{"items": result}
	if end < len(entries) {
		response["next_offset"] = end
	}
	return response, nil
}

func (a *App) MCPSearchHostFiles(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostSearchInput) (any, error) {
	if strings.TrimSpace(input.Query) == "" {
		return nil, errors.New("query is required")
	}
	view := fileJumpView{CurrentPath: input.Path, Query: input.Query, All: input.Path == "", Recursive: input.Recursive, ShowHidden: input.ShowHidden}
	if err := a.searchFileJump(ctx, &view); err != nil {
		return nil, err
	}
	type match struct {
		Name string         `json:"name"`
		Path string         `json:"path"`
		Kind hostfiles.Kind `json:"kind"`
	}
	items := make([]match, 0, len(view.Entries))
	for _, entry := range view.Entries {
		items = append(items, match{entry.Name, entry.Path, entry.Kind})
	}
	return map[string]any{"items": items, "partial": view.Partial}, nil
}

func (a *App) MCPGetHostFile(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostPathInput) (any, error) {
	path, err := a.hostCanonicalExisting(ctx, input.Path)
	if err != nil {
		return nil, err
	}
	info, mutable, err := a.hostInfo(ctx, path)
	if err != nil {
		return nil, err
	}
	return map[string]any{"path": path, "name": info.Name(), "size": info.Size(), "modified_at": info.ModTime(), "is_directory": info.IsDir(), "is_regular": info.Mode().IsRegular(), "can_mutate": mutable}, nil
}

func (a *App) MCPReadHostText(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostPathInput) (any, error) {
	document, err := a.hostReadText(ctx, input.Path, 1<<20)
	if err != nil {
		return nil, err
	}
	return map[string]any{"content": document.Content, "digest": document.Digest}, nil
}

const mcpHostFileChunk = 256 << 10

func (a *App) MCPReadHostFile(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostReadInput) (any, error) {
	if input.Offset < 0 || input.Limit < 0 || input.Limit > mcpHostFileChunk {
		return nil, errors.New("offset must be nonnegative and limit must not exceed 262144")
	}
	limit := input.Limit
	if limit == 0 {
		limit = mcpHostFileChunk
	}
	file, info, err := a.hostOpenRegular(ctx, input.Path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if input.Offset > info.Size() {
		return nil, errors.New("offset exceeds file size")
	}
	if _, err := file.Seek(input.Offset, io.SeekStart); err != nil {
		return nil, err
	}
	chunk, err := io.ReadAll(io.LimitReader(file, limit))
	if err != nil {
		return nil, err
	}
	next := input.Offset + int64(len(chunk))
	return map[string]any{"name": info.Name(), "size": info.Size(), "content_base64": base64.StdEncoding.EncodeToString(chunk), "next_offset": next, "eof": next >= info.Size()}, nil
}

func (a *App) MCPReadHostArchive(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostArchiveInput) (any, error) {
	if input.Offset < 0 || input.Limit < 0 || input.Limit > hostArchiveChunk {
		return nil, errors.New("offset must be nonnegative and limit must not exceed 524288")
	}
	if input.Limit == 0 {
		input.Limit = hostArchiveChunk
	}
	if input.ArchiveID != "" {
		if len(input.Paths) != 0 {
			return nil, errors.New("provide paths or an archive_id")
		}
		return a.mcpHostTransfers.archiveChunk(p, input.ArchiveID, input.Offset, input.Limit)
	}
	items, err := a.canonicalBatchFileItems(ctx, input.Paths, false)
	if err != nil {
		return nil, err
	}
	manifest, err := a.batchArchiveManifest(ctx, items)
	if err != nil {
		return nil, err
	}
	id, err := a.mcpHostTransfers.archive(ctx, p, func(destination io.Writer) error {
		return writeBatchArchive(destination, manifest, func(path string) (io.ReadCloser, error) {
			file, _, err := a.hostOpenRegular(ctx, path)
			return file, err
		})
	})
	if err != nil {
		return nil, err
	}
	a.auditMCPHostFiles(p, "download_entries", fmt.Sprintf("%d entries", len(items)), "succeeded")
	return a.mcpHostTransfers.archiveChunk(p, id, input.Offset, input.Limit)
}

func (a *App) MCPReadHostLog(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostLogInput) (any, error) {
	if input.Before != "" && input.After != "" {
		return nil, errors.New("provide at most one log cursor")
	}
	source, err := a.hostOpenLogSource(ctx, input.Path)
	if err != nil {
		return nil, err
	}
	if input.After == "" {
		return source.History(ctx, input.Before)
	}
	// A stateless call consumes one complete follow window so the IPC deadline
	// cannot discard entries already returned by an earlier poll.
	events, err := source.Poll(ctx, input.After)
	if err != nil {
		return nil, err
	}
	after := input.After
	for _, event := range events {
		if event.Entry != nil && event.Entry.Cursor != "" {
			after = event.Entry.Cursor
		}
	}
	return map[string]any{"events": events, "after": after}, nil
}

func (a *App) MCPGetHostPermissions(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostPathInput) (any, error) {
	return a.hostPermissions(ctx, input.Path)
}

func (a *App) MCPGetHostFileOperation(ctx context.Context, _ mcpaccess.Principal, input mcpserver.HostIDInput) (any, error) {
	return a.fileOperations.Get(ctx, input.ID)
}

func (a *App) MCPCreateHostDirectory(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostDirectoryInput) (any, error) {
	target, err := a.hostDestination(ctx, input.Directory, input.Name)
	if err != nil {
		return nil, err
	}
	release, err := a.acquireFileMutationLease(target)
	if err != nil {
		return nil, err
	}
	defer release()
	if err := a.hostCreateDirectory(ctx, input.Directory, hostfiles.Base(target)); err != nil {
		return nil, err
	}
	a.auditMCPHostFiles(p, "create_directory", target, "succeeded")
	return map[string]any{"path": target}, nil
}

func (a *App) MCPStageHostUpload(_ context.Context, p mcpaccess.Principal, input mcpserver.HostUploadChunkInput) (any, error) {
	data, err := base64.StdEncoding.Strict().DecodeString(input.ContentBase64)
	if err != nil || len(data) > hostUploadChunkBytes {
		return nil, errors.New("provide up to 614400 decoded bytes of valid Base64 per chunk")
	}
	id, size, err := a.mcpHostTransfers.stage(p, input.UploadID, input.Size, input.Offset, data)
	if err != nil {
		return nil, err
	}
	return map[string]any{"upload_id": id, "next_offset": size, "complete": size == input.Size}, nil
}

func (a *App) MCPUploadHostFiles(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostUploadInput) (any, error) {
	if len(input.Files) == 0 || len(input.Files) > maxBatchFileSelections {
		return nil, fmt.Errorf("provide between 1 and %d files", maxBatchFileSelections)
	}
	directory, err := a.hostCanonicalDirectory(ctx, input.Directory)
	if err != nil {
		return nil, err
	}
	files := make([]hostfiles.UploadBatchInput, 0, len(input.Files))
	var releaseUploads []func(bool)
	committed := false
	defer func() {
		for _, release := range releaseUploads {
			release(committed)
		}
	}()
	inlineBytes := 0
	var totalBytes int64
	for _, file := range input.Files {
		if (file.ContentBase64 == nil) == (file.UploadID == "") {
			return nil, fmt.Errorf("provide content_base64 or an upload_id for %q", file.Name)
		}
		if err := hostfiles.ValidateRelativePath(file.Name); err != nil {
			return nil, err
		}
		var source io.Reader
		var size int64
		if file.UploadID != "" {
			staged, release, err := a.mcpHostTransfers.upload(p, file.UploadID)
			if err != nil {
				return nil, err
			}
			releaseUploads = append(releaseUploads, release)
			source, size = staged, staged.Size()
		} else {
			data, err := base64.StdEncoding.Strict().DecodeString(*file.ContentBase64)
			if err != nil {
				return nil, fmt.Errorf("invalid content_base64 for %q", file.Name)
			}
			inlineBytes += len(data)
			if inlineBytes > hostUploadChunkBytes {
				return nil, errors.New("inline content exceeds 600 KiB. Stage larger files with stage_host_upload.")
			}
			source, size = bytes.NewReader(data), int64(len(data))
		}
		totalBytes += size
		if totalBytes > 2*hostUploadFileBytes {
			return nil, errors.New("batch upload exceeds 2 GiB")
		}
		id, err := randomToken(18)
		if err != nil {
			return nil, err
		}
		files = append(files, hostfiles.UploadBatchInput{Name: file.Name, Source: source, MaxBytes: max(1, size), StoredName: id})
	}
	// Cover nested upload paths with the same lease and validation used by the
	// batch upload workflow. Directory creation and replacement are transactional.
	release, err := a.acquireFileMutationLease(directory)
	if err != nil {
		return nil, err
	}
	defer release()
	uploaded, err := a.hostUploadBatch(ctx, directory, files, input.Replace, input.SynchronizeQuickRuns)
	if err != nil {
		return nil, err
	}
	committed = true
	type uploadedFile struct {
		Path                  string `json:"path"`
		QuickRunsSynchronized int64  `json:"quick_runs_synchronized"`
	}
	items := make([]uploadedFile, 0, len(uploaded))
	for _, file := range uploaded {
		items = append(items, uploadedFile{file.Path, file.QuickRunsSynchronized})
		a.auditMCPHostFiles(p, "upload_file", file.Path, "succeeded")
	}
	return map[string]any{"items": items}, nil
}

func (a *App) MCPSaveHostText(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostSaveInput) (any, error) {
	path, err := a.hostCanonicalExisting(ctx, input.Path)
	if err != nil {
		return nil, err
	}
	if (input.Content == nil) == (input.UploadID == "") {
		return nil, errors.New("provide content or an upload_id")
	}
	var content string
	committed := false
	if input.UploadID != "" {
		staged, release, err := a.mcpHostTransfers.upload(p, input.UploadID)
		if err != nil {
			return nil, err
		}
		defer func() { release(committed) }()
		if staged.Size() > 1<<20 {
			return nil, errors.New("text edit exceeds 1 MiB")
		}
		data, err := io.ReadAll(staged)
		if err != nil {
			return nil, err
		}
		content = string(data)
	} else {
		content = *input.Content
	}
	id, err := a.saveHostText(ctx, path, input.Digest, content)
	if err != nil {
		return nil, err
	}
	committed = true
	a.auditMCPHostFiles(p, "edit_text", path, "succeeded")
	return map[string]any{"path": path, "trash_id": id}, nil
}

func (a *App) MCPMoveHostFile(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostMoveInput) (any, error) {
	if err := requireRecentFileConsent(p); err != nil {
		return nil, err
	}
	source, err := a.hostCanonicalExisting(ctx, input.Source)
	if err != nil {
		return nil, err
	}
	destination, err := a.hostCanonicalDestination(ctx, input.Destination)
	if err != nil {
		return nil, err
	}
	result := map[string]any{"path": destination}
	if hostfiles.ComparisonKey(source) == hostfiles.ComparisonKey(destination) {
		return result, nil
	}
	if a.runs.ConflictsPath(source) || a.runs.ConflictsPath(destination) {
		return nil, errors.New("an active run is using a move path")
	}
	_, _, err = a.hostInfo(ctx, destination)
	exists := err == nil
	if err != nil && !hostFileNotExist(err) {
		return nil, err
	}
	if exists && !input.Replace {
		return nil, fmt.Errorf("destination already exists: %s", destination)
	}
	operation, err := a.performFileMove(ctx, source, destination, exists, input.Replace, func(action, target, result string) {
		a.auditMCPHostFiles(p, action, target, result)
	})
	if err != nil {
		return nil, err
	}
	if operation != "" {
		result["operation_id"] = operation
	}
	return result, nil
}

func (a *App) MCPMoveHostFiles(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostBatchMoveInput) (any, error) {
	if err := requireRecentFileConsent(p); err != nil {
		return nil, err
	}
	items, _, err := a.performBatchFileMove(ctx, input.Paths, input.Directory)
	if err != nil {
		return nil, err
	}
	paths := make([]string, 0, len(items))
	for _, item := range items {
		a.auditMCPHostFiles(p, "move_entry", item.path+" -> "+item.destination, "succeeded")
		paths = append(paths, item.destination)
	}
	return map[string]any{"paths": paths}, nil
}

func (a *App) MCPSetHostPermissions(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostPermissionsInput) (any, error) {
	if err := requireRecentFileConsent(p); err != nil {
		return nil, err
	}
	if input.Change == (hostfiles.PermissionChange{}) {
		return nil, errors.New("provide a permission change")
	}
	path, err := a.hostCanonicalExisting(ctx, input.Path)
	if err != nil {
		return nil, err
	}
	release, err := a.acquireFileMutationLease(path)
	if err != nil {
		return nil, err
	}
	defer release()
	value, err := a.hostSetPermissions(ctx, path, input.Change)
	if err != nil {
		return nil, err
	}
	a.auditMCPHostFiles(p, "set_file_permissions", path, "succeeded")
	return value, nil
}

func (a *App) MCPTrashHostFiles(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostTrashInput) (any, error) {
	items, err := a.performBatchFileTrash(ctx, input.Paths, input.ConfirmReferences)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		a.auditMCPHostFiles(p, "trash_entry", item.OriginalPath, "succeeded")
	}
	return map[string]any{"items": items}, nil
}

func (a *App) MCPListHostTrash(ctx context.Context, _ mcpaccess.Principal, input mcpserver.PageInput) (any, error) {
	type trashItem struct {
		trackedTrash
		DeletedAt time.Time `json:"deleted_at"`
		Size      int64     `json:"size"`
		Directory bool      `json:"is_directory"`
	}
	limit := input.Limit
	if limit <= 0 {
		limit = 50
	}
	limit = min(limit, 100)
	rows, err := a.db.QueryContext(ctx, "SELECT id, original_path, deleted_at, size, is_directory FROM trash_entries WHERE id > ? ORDER BY id LIMIT ?", input.Cursor, limit+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]trashItem, 0, limit)
	result := map[string]any{}
	for rows.Next() {
		var item trashItem
		var deleted int64
		if err := rows.Scan(&item.ID, &item.OriginalPath, &deleted, &item.Size, &item.Directory); err != nil {
			return nil, err
		}
		if len(items) == limit {
			result["next_cursor"] = items[limit-1].ID
			break
		}
		item.DeletedAt = time.Unix(deleted, 0).UTC()
		items = append(items, item)
	}
	result["items"] = items
	return result, rows.Err()
}

func (a *App) MCPRestoreHostFile(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostRestoreInput) (any, error) {
	original, stored, err := a.hostTrashEntry(ctx, input.ID)
	if err != nil {
		return nil, err
	}
	destination := original
	if input.NewName != "" {
		parent, _ := hostPathParent(original)
		destination, err = a.hostDestination(ctx, parent, input.NewName)
		if err != nil {
			return nil, err
		}
	}
	release, err := a.acquireFileMutationLease(destination, stored)
	if err != nil {
		return nil, err
	}
	defer release()
	_, _, err = a.hostInfo(ctx, destination)
	if err == nil && !input.Replace {
		return nil, fmt.Errorf("restore destination already exists: %s", destination)
	}
	if err != nil && !hostFileNotExist(err) {
		return nil, err
	}
	if err := a.commitTrashRestore(ctx, input.ID, stored, destination, err == nil); err != nil {
		return nil, err
	}
	a.auditMCPHostFiles(p, "restore_trash", destination, "succeeded")
	return map[string]any{"path": destination}, nil
}

func (a *App) MCPPurgeHostFile(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostPurgeInput) (any, error) {
	if !input.Confirm {
		return nil, errors.New("permanent deletion requires confirm: true")
	}
	original, err := a.purgeTrackedHostTrash(ctx, input.ID)
	if err != nil {
		return nil, err
	}
	a.auditMCPHostFiles(p, "purge_trash", original, "succeeded")
	return map[string]any{"id": input.ID, "purged": true}, nil
}

func (a *App) MCPCleanupHostTrash(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostCleanupInput) (any, error) {
	if !input.Confirm {
		return nil, errors.New("permanent cleanup requires confirm: true")
	}
	if err := requireRecentFileConsent(p); err != nil {
		return nil, err
	}
	cutoff, err := trashRetentionCutoff(input.Retention)
	if err != nil {
		return nil, err
	}
	purged, err := a.cleanupTrackedHostTrash(ctx, cutoff, func(original string) {
		a.auditMCPHostFiles(p, "purge_trash", original, "succeeded")
	})
	return map[string]any{"purged": purged}, err
}

func (a *App) MCPCancelHostFileOperation(ctx context.Context, p mcpaccess.Principal, input mcpserver.HostIDInput) (any, error) {
	if err := a.fileOperations.RequestCancel(ctx, input.ID); err != nil {
		return nil, err
	}
	a.auditMCPHostFiles(p, "cancel_file_operation", input.ID, "accepted")
	return map[string]any{"id": input.ID, "cancellation_requested": true}, nil
}
