package remoteworkspace

import (
	"context"
	"sync"
	"time"
)

// SFTP and database channels share an authenticated transport. Terminals and
// forwarding listeners own their transports so stopping them is immediate.
type pooled struct {
	conn *connection
	refs int
	idle *time.Timer
}

func (s *Service) borrow(ctx context.Context, key string) (*connection, error) {
	s.poolMu.Lock()
	defer s.poolMu.Unlock()
	if s.pool == nil {
		s.pool = make(map[string]*pooled)
	}
	item := s.pool[key]
	if item == nil {
		c, _, err := s.connect(ctx, key, false)
		if err != nil {
			return nil, err
		}
		item = &pooled{conn: c}
		s.pool[key] = item
		go func() {
			_ = c.Wait()
			s.poolMu.Lock()
			if s.pool[key] == item {
				delete(s.pool, key)
			}
			s.poolMu.Unlock()
			c.Close()
		}()
	}
	if item.idle != nil {
		item.idle.Stop()
	}
	item.refs++
	var once sync.Once
	return &connection{Client: item.conn.Client, hosts: item.conn.hosts, release: func() {
		once.Do(func() {
			s.poolMu.Lock()
			defer s.poolMu.Unlock()
			item.refs--
			if item.refs == 0 && s.pool[key] == item {
				item.idle = time.AfterFunc(45*time.Second, func() {
					s.poolMu.Lock()
					defer s.poolMu.Unlock()
					if s.pool[key] == item && item.refs == 0 {
						delete(s.pool, key)
						item.conn.Close()
					}
				})
			}
		})
	}}, nil
}
func (s *Service) invalidatePool(host string) {
	s.poolMu.Lock()
	defer s.poolMu.Unlock()
	for key, v := range s.pool {
		if host == "" || v.conn.hosts[host] {
			delete(s.pool, key)
			if v.idle != nil {
				v.idle.Stop()
			}
			v.conn.Close()
		}
	}
}
