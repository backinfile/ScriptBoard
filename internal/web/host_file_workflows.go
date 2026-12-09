package web

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"time"

	"scriptboard/internal/hostfiles"
)

type fileWorkflowError struct {
	status int
	error
}

func (err fileWorkflowError) Unwrap() error { return err.error }

type hostFileError struct {
	action string
	error
}

func (err hostFileError) Error() string { return err.action + ": " + err.error.Error() }
func (err hostFileError) Unwrap() error { return err.error }

func fileWorkflowProblem(status int, message string) error {
	return fileWorkflowError{status, errors.New(message)}
}

func fileWorkflowCause(action string, err error) error {
	return hostFileError{action, err}
}

func writeFileWorkflowError(response http.ResponseWriter, err error) {
	var problem fileWorkflowError
	var hostError hostFileError
	switch {
	case errors.As(err, &problem):
		http.Error(response, err.Error(), problem.status)
	case errors.As(err, &hostError):
		writeHostFileError(response, hostError.action, hostError.error)
	default:
		writeHostFileError(response, "文件操作失败", err)
	}
}

func (a *App) performFileMove(ctx context.Context, source, destination string, targetExists, replace bool, audit func(string, string, string)) (string, error) {
	if hostfiles.Contains(source, destination) || hostfiles.Contains(destination, source) {
		return "", fileWorkflowProblem(http.StatusConflict, "不能移动到自身、父目录或子目录")
	}
	sameFilesystem, err := a.hostSameFilesystem(ctx, source, destination)
	if err != nil {
		return "", fileWorkflowCause("无法确定移动边界", err)
	}
	operationID := ""
	leaseID := ""
	if sameFilesystem {
		token, tokenErr := randomToken(18)
		if tokenErr != nil {
			return "", fileWorkflowProblem(http.StatusInternalServerError, "无法创建移动租约")
		}
		leaseID = "file-mutation:" + token
	} else {
		operationID, err = randomToken(18)
		if err != nil {
			return "", fileWorkflowProblem(http.StatusInternalServerError, "无法创建跨文件系统操作")
		}
		leaseID = "file-operation:" + operationID
	}
	brokerCrossMove := !sameFilesystem && a.hostFilesBackend != nil
	if !brokerCrossMove {
		if err := a.files.AcquireLease(leaseID, source, destination); err != nil {
			return "", fileWorkflowProblem(http.StatusConflict, "移动路径正在使用中："+err.Error())
		}
	}
	leaseOwned := !brokerCrossMove
	defer func() {
		if leaseOwned {
			a.files.ReleaseLease(leaseID)
		}
	}()
	_, _, latestTargetErr := a.hostInfo(ctx, destination)
	latestTargetExists := latestTargetErr == nil
	if latestTargetErr != nil && !hostFileNotExist(latestTargetErr) {
		return "", fileWorkflowCause("无法重新检查移动目标", latestTargetErr)
	}
	if latestTargetExists != targetExists {
		return "", fileWorkflowProblem(http.StatusConflict, "移动目标在确认期间发生变化，请重试")
	}
	var displacedID string
	var displaced *hostfiles.Trashed
	if targetExists && replace {
		displacedID, err = randomToken(18)
		if err != nil {
			return "", fileWorkflowProblem(http.StatusInternalServerError, "无法创建覆盖事务")
		}
		moved, err := a.hostMoveToTrash(ctx, destination, displacedID)
		if err != nil {
			return "", fileWorkflowProblem(http.StatusConflict, "无法暂存同名目标："+err.Error())
		}
		displaced = &moved
		if _, err := a.db.Exec(
			`INSERT INTO trash_entries
				(id, original_path, original_path_key, stored_path, stored_path_key, deleted_at, size, is_directory)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			displacedID, moved.OriginalPath, hostfiles.ComparisonKey(moved.OriginalPath), moved.StoredPath,
			hostfiles.ComparisonKey(moved.StoredPath), time.Now().UTC().Unix(), moved.Size, moved.Directory,
		); err != nil {
			_ = a.hostRestoreFromTrash(ctx, moved.StoredPath, moved.OriginalPath)
			return "", fileWorkflowProblem(http.StatusInternalServerError, "无法记录被覆盖的条目")
		}
	}
	if !sameFilesystem {
		if brokerCrossMove {
			displacedStoredPath := ""
			if displaced != nil {
				displacedStoredPath = displaced.StoredPath
			}
			if _, moveErr := a.hostStartCrossFilesystemMove(ctx, operationID, source, destination, displacedStoredPath, displacedID); moveErr != nil {
				return "", fileWorkflowProblem(http.StatusBadRequest, "unable to start cross-filesystem move: "+moveErr.Error())
			}
			audit("cross_filesystem_move", source+" -> "+destination, "accepted")
			return operationID, nil
		}
		started := make(chan struct{})
		finished := make(chan error, 1)
		a.fileOperationWG.Add(1)
		leaseOwned = false
		go func() {
			defer a.fileOperationWG.Done()
			_, moveErr := a.fileMoves.ExecuteWithStart(a.fileOperationCtx, operationID, source, destination, func(hostfiles.FileOperation) { close(started) })
			if moveErr != nil && displaced != nil {
				// A post-commit failure remains recoverable and still owns the
				// destination. Restore an overwritten entry only when the move
				// engine actually rolled the destination back.
				if _, destinationErr := a.files.Info(destination); os.IsNotExist(destinationErr) {
					_ = a.restoreTrackedTrash(ctx, displacedID, *displaced)
				}
			}
			result := "succeeded"
			if moveErr != nil {
				result = "failed"
			}
			audit("cross_filesystem_move", source+" -> "+destination, result)
			finished <- moveErr
		}()
		select {
		case <-started:
			return operationID, nil
		case moveErr := <-finished:
			if moveErr == nil {
				return operationID, nil
			}
			return "", fileWorkflowProblem(http.StatusBadRequest, "无法启动跨文件系统移动："+moveErr.Error())
		}
	}
	if err := a.hostMove(ctx, source, destination); err != nil {
		if displaced != nil {
			if restoreErr := a.restoreTrackedTrash(ctx, displacedID, *displaced); restoreErr != nil {
				return "", fileWorkflowProblem(http.StatusInternalServerError, "无法移动条目："+err.Error()+"；恢复被覆盖条目失败："+restoreErr.Error())
			}
		}
		return "", fileWorkflowProblem(http.StatusBadRequest, "无法移动条目："+err.Error())
	}
	transaction, err := a.db.Begin()
	if err == nil {
		err = updateMovedScriptReferences(transaction, source, destination)
	}
	if err == nil {
		err = transaction.Commit()
	}
	if err != nil {
		if transaction != nil {
			_ = transaction.Rollback()
		}
		rollbackErr := a.hostMove(ctx, destination, source)
		if rollbackErr == nil && displaced != nil {
			rollbackErr = a.restoreTrackedTrash(ctx, displacedID, *displaced)
		}
		if rollbackErr != nil {
			return "", fileWorkflowProblem(http.StatusInternalServerError, "无法同步更新引用："+err.Error()+"；文件回滚失败："+rollbackErr.Error())
		}
		return "", fileWorkflowProblem(http.StatusInternalServerError, "无法同步更新引用："+err.Error())
	}
	audit("move_entry", source+" -> "+destination, "succeeded")
	return "", nil
}

func (a *App) saveHostText(ctx context.Context, relative, digest, content string) (string, error) {
	release, err := a.acquireFileMutationLease(relative)
	if err != nil {
		return "", fileWorkflowProblem(http.StatusConflict, "文件正在使用中："+err.Error())
	}
	defer release()
	id, err := randomToken(18)
	if err != nil {
		return "", fileWorkflowProblem(http.StatusInternalServerError, "无法创建回收条目")
	}
	trashed, err := a.hostSaveText(ctx, relative, digest, content, id, 1<<20)
	if errors.Is(err, hostfiles.ErrConflict) {
		return "", fileWorkflowProblem(http.StatusConflict, "文件已被外部修改，请重新打开后再保存")
	}
	if err != nil {
		return "", fileWorkflowCause("无法保存文件", err)
	}
	_, err = a.db.Exec(
		`INSERT INTO trash_entries
			(id, original_path, original_path_key, stored_path, stored_path_key, deleted_at, size, is_directory)
			VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
		id, trashed.OriginalPath, hostfiles.ComparisonKey(trashed.OriginalPath), trashed.StoredPath,
		hostfiles.ComparisonKey(trashed.StoredPath), time.Now().UTC().Unix(), trashed.Size,
	)
	if err != nil {
		rollbackErr := a.hostRollbackTextSave(context.WithoutCancel(ctx), relative, trashed.StoredPath)
		return "", errors.Join(fileWorkflowProblem(http.StatusInternalServerError, "无法记录文件旧版本"), rollbackErr)
	}
	return id, nil
}

var errHostTrashNotFound = errors.New("Trash entry not found")

func (a *App) hostTrashEntry(ctx context.Context, id string) (original, stored string, err error) {
	err = a.db.QueryRowContext(ctx, "SELECT original_path, stored_path FROM trash_entries WHERE id = ?", id).Scan(&original, &stored)
	if errors.Is(err, sql.ErrNoRows) {
		err = errHostTrashNotFound
	}
	return original, stored, err
}

func (a *App) purgeTrackedHostTrash(ctx context.Context, id string) (string, error) {
	original, stored, err := a.hostTrashEntry(ctx, id)
	if err != nil {
		return "", err
	}
	release, err := a.acquireFileMutationLease(stored)
	if err != nil {
		return "", err
	}
	defer release()
	if err := a.hostPurgeTrash(ctx, stored); err != nil {
		return "", err
	}
	if _, err := a.db.Exec("DELETE FROM trash_entries WHERE id = ?", id); err != nil {
		return "", err
	}
	return original, nil
}

func trashRetentionCutoff(retention string) (int64, error) {
	days := map[string]time.Duration{"1d": 1, "7d": 7, "30d": 30}
	if retention == "all" {
		return math.MaxInt64, nil
	}
	daysToKeep, ok := days[retention]
	if !ok {
		return 0, errors.New("retention must be 1d, 7d, 30d or all")
	}
	return time.Now().UTC().Add(-daysToKeep * 24 * time.Hour).Unix(), nil
}

func (a *App) cleanupTrackedHostTrash(ctx context.Context, cutoff int64, audit func(string)) (int, error) {
	rows, err := a.db.QueryContext(ctx, "SELECT id FROM trash_entries WHERE deleted_at < ? ORDER BY deleted_at, id", cutoff)
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for index, id := range ids {
		original, err := a.purgeTrackedHostTrash(ctx, id)
		if err != nil {
			return index, fmt.Errorf("purged %d entries before cleanup failed at %s: %w", index, id, err)
		}
		audit(original)
	}
	return len(ids), nil
}
