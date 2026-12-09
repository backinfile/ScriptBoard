package mcpserver

import (
	"context"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"scriptboard/internal/hostfiles"
	"scriptboard/internal/mcpaccess"
)

type HostPathInput struct {
	Path string `json:"path" jsonschema:"Absolute path on the ScriptBoard host"`
}
type HostListInput struct {
	Path   string `json:"path,omitempty" jsonschema:"Absolute directory path or empty to list roots"`
	Offset int    `json:"offset,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}
type HostSearchInput struct {
	Path       string `json:"path,omitempty" jsonschema:"Absolute directory path or empty to search all roots"`
	Query      string `json:"query"`
	Recursive  bool   `json:"recursive,omitempty"`
	ShowHidden bool   `json:"show_hidden,omitempty"`
}
type HostReadInput struct {
	HostPathInput
	Offset int64 `json:"offset,omitempty"`
	Limit  int64 `json:"limit,omitempty" jsonschema:"Bytes to return, at most 262144"`
}
type HostLogInput struct {
	HostPathInput
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty" jsonschema:"Poll for entries after this cursor instead of reading history"`
}
type HostBatchInput struct {
	Paths []string `json:"paths"`
}
type HostArchiveInput struct {
	Paths     []string `json:"paths,omitempty" jsonschema:"Paths to archive on the first call"`
	ArchiveID string   `json:"archive_id,omitempty" jsonschema:"Archive identifier from the first call when reading another segment"`
	Offset    int64    `json:"offset,omitempty"`
	Limit     int64    `json:"limit,omitempty" jsonschema:"Bytes to return, at most 524288"`
}
type HostDirectoryInput struct {
	Directory string `json:"directory"`
	Name      string `json:"name"`
}
type HostUploadFile struct {
	Name          string  `json:"name" jsonschema:"File name or relative path under the destination"`
	ContentBase64 *string `json:"content_base64,omitempty" jsonschema:"Inline Base64 content for a small file"`
	UploadID      string  `json:"upload_id,omitempty" jsonschema:"A completed staged upload instead of inline content"`
}
type HostUploadChunkInput struct {
	UploadID      string `json:"upload_id,omitempty" jsonschema:"Omit on the first chunk"`
	Size          int64  `json:"size" jsonschema:"Total decoded file size in bytes, repeated on each call"`
	Offset        int64  `json:"offset" jsonschema:"Decoded byte offset of this chunk"`
	ContentBase64 string `json:"content_base64" jsonschema:"At most 614400 decoded bytes per call"`
}
type HostUploadInput struct {
	Directory            string           `json:"directory"`
	Files                []HostUploadFile `json:"files"`
	Replace              bool             `json:"replace,omitempty"`
	SynchronizeQuickRuns bool             `json:"synchronize_quick_runs,omitempty"`
}
type HostSaveInput struct {
	HostPathInput
	Digest   string  `json:"digest" jsonschema:"Digest from read_host_text before editing"`
	Content  *string `json:"content,omitempty"`
	UploadID string  `json:"upload_id,omitempty" jsonschema:"A completed staged UTF-8 upload instead of inline content"`
}
type HostMoveInput struct {
	Source      string `json:"source"`
	Destination string `json:"destination"`
	Replace     bool   `json:"replace,omitempty"`
}
type HostBatchMoveInput struct {
	HostBatchInput
	Directory string `json:"directory"`
}
type HostTrashInput struct {
	HostBatchInput
	ConfirmReferences bool `json:"confirm_references,omitempty"`
}
type HostIDInput struct {
	ID string `json:"id"`
}
type HostRestoreInput struct {
	HostIDInput
	NewName string `json:"new_name,omitempty"`
	Replace bool   `json:"replace,omitempty"`
}
type HostPurgeInput struct {
	HostIDInput
	Confirm bool `json:"confirm"`
}
type HostCleanupInput struct {
	Retention string `json:"retention" jsonschema:"Retain entries newer than 1d, 7d or 30d, or use all"`
	Confirm   bool   `json:"confirm"`
}
type HostPermissionsInput struct {
	HostPathInput
	Change hostfiles.PermissionChange `json:"change" jsonschema:"Use the platform returned by get_host_file_permissions. POSIX mode is a decimal integer"`
}

// HostFilesBackend implements the same file operations used by the Web workspace.
type HostFilesBackend interface {
	MCPListHostFiles(context.Context, mcpaccess.Principal, HostListInput) (any, error)
	MCPSearchHostFiles(context.Context, mcpaccess.Principal, HostSearchInput) (any, error)
	MCPGetHostFile(context.Context, mcpaccess.Principal, HostPathInput) (any, error)
	MCPReadHostText(context.Context, mcpaccess.Principal, HostPathInput) (any, error)
	MCPReadHostFile(context.Context, mcpaccess.Principal, HostReadInput) (any, error)
	MCPReadHostArchive(context.Context, mcpaccess.Principal, HostArchiveInput) (any, error)
	MCPReadHostLog(context.Context, mcpaccess.Principal, HostLogInput) (any, error)
	MCPGetHostPermissions(context.Context, mcpaccess.Principal, HostPathInput) (any, error)
	MCPGetHostFileOperation(context.Context, mcpaccess.Principal, HostIDInput) (any, error)
	MCPCreateHostDirectory(context.Context, mcpaccess.Principal, HostDirectoryInput) (any, error)
	MCPStageHostUpload(context.Context, mcpaccess.Principal, HostUploadChunkInput) (any, error)
	MCPUploadHostFiles(context.Context, mcpaccess.Principal, HostUploadInput) (any, error)
	MCPSaveHostText(context.Context, mcpaccess.Principal, HostSaveInput) (any, error)
	MCPMoveHostFile(context.Context, mcpaccess.Principal, HostMoveInput) (any, error)
	MCPMoveHostFiles(context.Context, mcpaccess.Principal, HostBatchMoveInput) (any, error)
	MCPSetHostPermissions(context.Context, mcpaccess.Principal, HostPermissionsInput) (any, error)
	MCPTrashHostFiles(context.Context, mcpaccess.Principal, HostTrashInput) (any, error)
	MCPListHostTrash(context.Context, mcpaccess.Principal, PageInput) (any, error)
	MCPRestoreHostFile(context.Context, mcpaccess.Principal, HostRestoreInput) (any, error)
	MCPPurgeHostFile(context.Context, mcpaccess.Principal, HostPurgeInput) (any, error)
	MCPCleanupHostTrash(context.Context, mcpaccess.Principal, HostCleanupInput) (any, error)
	MCPCancelHostFileOperation(context.Context, mcpaccess.Principal, HostIDInput) (any, error)
}

func bindHostFileTool[I any](server *mcp.Server, p mcpaccess.Principal, annotations *mcp.ToolAnnotations, name, description string, call func(context.Context, mcpaccess.Principal, I) (any, error)) {
	mcp.AddTool(server, &mcp.Tool{Name: "scriptboard." + name, Description: description, Annotations: annotations}, func(ctx context.Context, _ *mcp.CallToolRequest, input I) (*mcp.CallToolResult, any, error) {
		output, err := call(ctx, p, input)
		return nil, output, err
	})
}

func addHostFileTools(server *mcp.Server, backend HostFilesBackend, p mcpaccess.Principal) {
	if !p.Scopes[mcpaccess.ScopeHostFilesRead] {
		return
	}
	read := &mcp.ToolAnnotations{ReadOnlyHint: true, DestructiveHint: boolPointer(false)}
	bindHostFileTool(server, p, read, "list_host_files", "List host roots or a page of entries in a host directory.", backend.MCPListHostFiles)
	bindHostFileTool(server, p, read, "search_host_files", "Search host files by name.", backend.MCPSearchHostFiles)
	bindHostFileTool(server, p, read, "get_host_file", "Get information about a host file or directory.", backend.MCPGetHostFile)
	bindHostFileTool(server, p, read, "read_host_text", "Read a UTF-8 host file and its edit digest.", backend.MCPReadHostText)
	bindHostFileTool(server, p, read, "read_host_file", "Read a Base64-encoded byte range of a host file, including binary files and images.", backend.MCPReadHostFile)
	bindHostFileTool(server, p, read, "download_host_files", "Download a ZIP archive by byte range. Pass paths first, then use archive_id and next_offset for more chunks.", backend.MCPReadHostArchive)
	bindHostFileTool(server, p, read, "read_host_file_log", "Read a page of a host file log or poll from a log cursor.", backend.MCPReadHostLog)
	bindHostFileTool(server, p, read, "get_host_file_permissions", "Read the POSIX mode or Windows ACL of a host path.", backend.MCPGetHostPermissions)
	bindHostFileTool(server, p, read, "get_host_file_operation", "Get the status of a cross-filesystem move.", backend.MCPGetHostFileOperation)
	if !p.Scopes[mcpaccess.ScopeHostFilesWrite] {
		return
	}
	create := &mcp.ToolAnnotations{DestructiveHint: boolPointer(false)}
	mutate := &mcp.ToolAnnotations{DestructiveHint: boolPointer(true)}
	bindHostFileTool(server, p, create, "create_host_directory", "Create a directory on the ScriptBoard host.", backend.MCPCreateHostDirectory)
	bindHostFileTool(server, p, create, "stage_host_upload", "Stage Base64 chunks of a large file. Use the completed upload_id with upload_host_files or save_host_text.", backend.MCPStageHostUpload)
	bindHostFileTool(server, p, mutate, "upload_host_files", "Publish inline or staged files, optionally replacing existing files.", backend.MCPUploadHostFiles)
	bindHostFileTool(server, p, mutate, "save_host_text", "Save a UTF-8 file if its digest matches and retain its old version in Trash.", backend.MCPSaveHostText)
	bindHostFileTool(server, p, mutate, "move_host_file", "Rename or move a file or directory. Cross-filesystem moves return an operation ID. Requires recent OAuth consent.", backend.MCPMoveHostFile)
	bindHostFileTool(server, p, mutate, "move_host_files", "Move selected entries into a directory on the same filesystem. Requires recent OAuth consent.", backend.MCPMoveHostFiles)
	bindHostFileTool(server, p, mutate, "set_host_file_permissions", "Change POSIX mode or Windows ACL and ownership. Requires recent OAuth consent.", backend.MCPSetHostPermissions)
	bindHostFileTool(server, p, mutate, "trash_host_files", "Move host files or directories to Trash.", backend.MCPTrashHostFiles)
	bindHostFileTool(server, p, read, "list_host_trash", "List entries in the host file Trash.", backend.MCPListHostTrash)
	bindHostFileTool(server, p, mutate, "restore_host_file", "Restore a Trash entry by ID, optionally renaming or replacing the destination.", backend.MCPRestoreHostFile)
	bindHostFileTool(server, p, mutate, "purge_host_file", "Permanently delete one Trash entry. Set confirm to true.", backend.MCPPurgeHostFile)
	bindHostFileTool(server, p, mutate, "clean_host_trash", "Permanently delete Trash entries by age. Requires confirmation and recent OAuth consent.", backend.MCPCleanupHostTrash)
	bindHostFileTool(server, p, mutate, "cancel_host_file_operation", "Request cancellation of a cross-filesystem move.", backend.MCPCancelHostFileOperation)
}
