package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"path/filepath"
	"time"

	"scriptboard/internal/hostfiles"
)

const (
	conflictActionSkip      = "skip"
	conflictActionOverwrite = "overwrite"
	conflictActionRename    = "rename"
)

type fileConflictView struct {
	Locale                     webLocale
	Action, BackURL, CSRFToken string
	ID, Source, Destination    string
	ItemPath, SuggestedName    string
	CanOverwrite               bool
}

func (a *App) renderFileConflict(response http.ResponseWriter, request *http.Request, view fileConflictView) {
	current := request.Context().Value(sessionContextKey).(session)
	view.Locale = resolveWebLocale(request)
	view.CSRFToken = current.csrfToken
	response.Header().Set("Content-Type", "text/html; charset=utf-8")
	response.WriteHeader(http.StatusConflict)
	_ = fileConflictTemplate.Execute(response, view)
}

// restoreTrackedTrash compensates a temporary overwrite or delete. The
// database row is deliberately removed only after the filesystem entry is
// back at its original path. If removing the row fails, the entry is moved
// back to the same owned trash path so the database and filesystem still
// describe a recoverable state.
func (a *App) restoreTrackedTrash(ctx context.Context, id string, trashed hostfiles.Trashed) error {
	if err := a.hostRestoreFromTrash(ctx, trashed.StoredPath, trashed.OriginalPath); err != nil {
		return err
	}
	if _, err := a.db.Exec("DELETE FROM trash_entries WHERE id = ?", id); err != nil {
		rolledBack, rollbackErr := a.hostMoveToTrash(ctx, trashed.OriginalPath, id)
		if rollbackErr != nil {
			return fmt.Errorf("remove restored trash record: %w; move restored entry back to trash: %v", err, rollbackErr)
		}
		if hostfiles.ComparisonKey(rolledBack.StoredPath) != hostfiles.ComparisonKey(trashed.StoredPath) {
			return fmt.Errorf("remove restored trash record: %w; entry returned to unexpected trash path %s", err, rolledBack.StoredPath)
		}
		return fmt.Errorf("remove restored trash record: %w", err)
	}
	return nil
}

func parentAndName(path string) (string, string) {
	parent, _ := hostfiles.Parent(path)
	return parent, hostfiles.Base(path)
}

func validConflictAction(value string) bool {
	switch value {
	case "", conflictActionSkip, conflictActionOverwrite, conflictActionRename:
		return true
	default:
		return false
	}
}

type uploadConflictItem struct {
	Name          string   `json:"name"`
	Suggested     string   `json:"suggested"`
	CanOverwrite  bool     `json:"canOverwrite"`
	QuickRunCount int      `json:"quickRunCount"`
	QuickRunNames []string `json:"quickRunNames,omitempty"`
}

type uploadQuickRunSync struct {
	Count  int64
	Digest string
}

func (a *App) commitUploadReplacement(ctx context.Context, targetPath, storedID string, trashed *hostfiles.Trashed, synchronizeQuickRuns bool) (uploadQuickRunSync, error) {
	if trashed == nil {
		return uploadQuickRunSync{}, nil
	}
	rollbackFile := func(cause error) (uploadQuickRunSync, error) {
		if rollbackErr := a.hostRollbackTextSave(ctx, targetPath, trashed.StoredPath); rollbackErr != nil {
			return uploadQuickRunSync{}, fmt.Errorf("%w; restore overwritten file: %v", cause, rollbackErr)
		}
		return uploadQuickRunSync{}, cause
	}

	syncResult := uploadQuickRunSync{}
	if synchronizeQuickRuns {
		var references int
		if err := a.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM quick_runs WHERE script_path_key = ?", hostfiles.ComparisonKey(targetPath)).Scan(&references); err != nil {
			return rollbackFile(fmt.Errorf("check related Quick Runs: %w", err))
		}
		if references > 0 {
			prepared, err := a.hostPrepareScript(ctx, targetPath)
			if err != nil {
				return rollbackFile(fmt.Errorf("prepare uploaded script for Quick Run synchronization: %w", err))
			}
			syncResult.Digest = prepared.Digest
		}
	}

	transaction, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return rollbackFile(fmt.Errorf("begin upload metadata transaction: %w", err))
	}
	defer transaction.Rollback()
	if _, err := transaction.ExecContext(ctx, `INSERT INTO trash_entries
		(id, original_path, original_path_key, stored_path, stored_path_key, deleted_at, size, is_directory)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`, storedID, trashed.OriginalPath, hostfiles.ComparisonKey(trashed.OriginalPath),
		trashed.StoredPath, hostfiles.ComparisonKey(trashed.StoredPath), time.Now().UTC().Unix(), trashed.Size); err != nil {
		return rollbackFile(fmt.Errorf("record overwritten file: %w", err))
	}
	if syncResult.Digest != "" {
		result, err := transaction.ExecContext(ctx, `UPDATE quick_runs
			SET script_sha256 = ?, revision = revision + 1, updated_at = ?
			WHERE script_path_key = ?`, syncResult.Digest, time.Now().UTC().Unix(), hostfiles.ComparisonKey(targetPath))
		if err != nil {
			return rollbackFile(fmt.Errorf("synchronize Quick Run versions: %w", err))
		}
		syncResult.Count, _ = result.RowsAffected()
	}
	if err := transaction.Commit(); err != nil {
		return rollbackFile(fmt.Errorf("commit upload metadata: %w", err))
	}
	return syncResult, nil
}

func (a *App) uploadConflicts(response http.ResponseWriter, request *http.Request) {
	if !validSessionCSRF(request) {
		http.Error(response, "CSRF Token 无效", http.StatusForbidden)
		return
	}
	if err := request.ParseForm(); err != nil {
		http.Error(response, "无法读取冲突检查请求", http.StatusBadRequest)
		return
	}
	relative := request.FormValue("path")
	if _, err := a.hostList(request.Context(), relative); err != nil {
		http.Error(response, "上传目录无效："+err.Error(), http.StatusBadRequest)
		return
	}
	names := request.Form["name"]
	if len(names) == 0 || len(names) > 100 {
		http.Error(response, "请选择 1 到 100 个文件", http.StatusBadRequest)
		return
	}
	conflicts := make([]uploadConflictItem, 0)
	for _, name := range names {
		if err := hostfiles.ValidateRelativePath(name); err != nil {
			http.Error(response, "文件名无效："+err.Error(), http.StatusBadRequest)
			return
		}
		target := filepath.Join(relative, filepath.FromSlash(name))
		info, _, err := a.hostInfo(request.Context(), target)
		if hostFileNotExist(err) {
			continue
		}
		if err != nil {
			http.Error(response, "无法检查同名文件："+err.Error(), http.StatusBadRequest)
			return
		}
		suggested, err := a.hostAvailableName(request.Context(), filepath.Dir(target), path.Base(name))
		if err != nil {
			http.Error(response, "无法生成可用名称："+err.Error(), http.StatusBadRequest)
			return
		}
		if parent := path.Dir(name); parent != "." {
			suggested = path.Join(parent, suggested)
		}
		canOverwrite := info.Mode().IsRegular() && !a.runs.ConflictsPath(target)
		var quickRunNames []string
		if canOverwrite {
			quickRows, err := a.db.QueryContext(request.Context(), "SELECT name FROM quick_runs WHERE script_path_key = ? ORDER BY sort_order, created_at", hostfiles.ComparisonKey(target))
			if err != nil {
				http.Error(response, "无法检查关联快捷执行："+err.Error(), http.StatusInternalServerError)
				return
			}
			for quickRows.Next() {
				var quickRunName string
				if err := quickRows.Scan(&quickRunName); err != nil {
					_ = quickRows.Close()
					http.Error(response, "无法读取关联快捷执行："+err.Error(), http.StatusInternalServerError)
					return
				}
				quickRunNames = append(quickRunNames, quickRunName)
			}
			if err := quickRows.Err(); err != nil {
				_ = quickRows.Close()
				http.Error(response, "无法读取关联快捷执行："+err.Error(), http.StatusInternalServerError)
				return
			}
			_ = quickRows.Close()
		}
		conflicts = append(conflicts, uploadConflictItem{
			Name: name, Suggested: suggested,
			CanOverwrite:  canOverwrite,
			QuickRunCount: len(quickRunNames), QuickRunNames: quickRunNames,
		})
	}
	response.Header().Set("Cache-Control", "no-store")
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(response).Encode(struct {
		Conflicts []uploadConflictItem `json:"conflicts"`
	}{Conflicts: conflicts})
}

func (a *App) commitTrashRestore(ctx context.Context, id, stored, destination string, overwrite bool) error {
	var displaced *hostfiles.Trashed
	var displacedID string
	restored := false
	rollback := func(cause error) error {
		cleanup := context.WithoutCancel(ctx)
		if restored {
			if _, err := a.hostMoveToTrash(cleanup, destination, id); err != nil {
				return errors.Join(cause, fmt.Errorf("return restored entry to trash: %w", err))
			}
		}
		if displaced != nil {
			if err := a.hostRestoreFromTrash(cleanup, displaced.StoredPath, displaced.OriginalPath); err != nil {
				return errors.Join(cause, fmt.Errorf("restore overwritten entry: %w", err))
			}
		}
		return cause
	}
	if overwrite {
		var err error
		displacedID, err = randomToken(18)
		if err != nil {
			return err
		}
		moved, err := a.hostMoveToTrash(ctx, destination, displacedID)
		if err != nil {
			return err
		}
		displaced = &moved
	}
	if err := a.hostRestoreFromTrash(ctx, stored, destination); err != nil {
		return rollback(err)
	}
	restored = true

	// Complete Broker filesystem operations and their SQLite audit writes before
	// taking the Web write lock for the Trash records.
	transaction, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return rollback(err)
	}
	if displaced != nil {
		_, err = transaction.ExecContext(ctx, `INSERT INTO trash_entries
			(id, original_path, original_path_key, stored_path, stored_path_key, deleted_at, size, is_directory)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			displacedID, displaced.OriginalPath, hostfiles.ComparisonKey(displaced.OriginalPath),
			displaced.StoredPath, hostfiles.ComparisonKey(displaced.StoredPath), time.Now().UTC().Unix(), displaced.Size, displaced.Directory)
	}
	if err == nil {
		_, err = transaction.ExecContext(ctx, "DELETE FROM trash_entries WHERE id = ?", id)
	}
	if err == nil {
		err = transaction.Commit()
	}
	if err != nil {
		_ = transaction.Rollback()
		return rollback(err)
	}
	return nil
}
