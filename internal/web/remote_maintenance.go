package web

import "context"

func (a *App) drainRemoteWrites(ctx context.Context, user session) error {
	a.remoteMaintenanceMu.Lock()
	defer a.remoteMaintenanceMu.Unlock()
	release, e := a.remoteWrites.Pause()
	if e != nil {
		return e
	}
	var resume func()
	if a.remoteLocal != nil {
		resume, e = a.remoteLocal.Maintenance(ctx)
	} else {
		pipe, err := a.memoryBroker.HoldWorkspaceMaintenance(ctx, user.rawToken)
		e = err
		if e == nil {
			resume = func() { pipe.Close() }
		}
	}
	if e != nil {
		release()
		return e
	}
	a.remoteMaintenanceRelease = func() { resume(); release() }
	return nil
}
func (a *App) releaseRemoteMaintenance() {
	a.remoteMaintenanceMu.Lock()
	defer a.remoteMaintenanceMu.Unlock()
	if a.remoteMaintenanceRelease != nil {
		a.remoteMaintenanceRelease()
		a.remoteMaintenanceRelease = nil
	}
}
