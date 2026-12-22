package main

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/google/uuid"
)

// Only the account's sealed device store has a queue. A desktop grant survives
// socket replacement, never process replacement or a fresh room selection.
func prepareQueue(ctx context.Context, db *sql.DB) (bool, error) {
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS nexus_queue(
    id INTEGER PRIMARY KEY AUTOINCREMENT, receipt TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL, jid TEXT NOT NULL, stamp INTEGER NOT NULL, payload BLOB NOT NULL)`); err != nil {
		return false, err
	}
	result, err := db.ExecContext(ctx, "DELETE FROM nexus_queue")
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count > 0, err
}

func (g *groupReceiver) warnGap() {
	if !g.gapReported {
		g.gapReported = true
		g.s.emit("group-gap", Object{})
	}
}

func (g *groupReceiver) discard(jid, scope string) {
	if db := g.s.queueDB; db != nil {
		if _, err := db.ExecContext(g.ctx, "DELETE FROM nexus_queue WHERE jid=? AND scope=?", jid, scope); err != nil {
			g.warnGap()
		}
	}
}

// On the first catalog after reconnect, discard anything no longer authorized.
func (g *groupReceiver) pruneQueue() {
	db := g.s.queueDB
	if db == nil {
		return
	}
	rows, err := db.QueryContext(g.ctx, "SELECT DISTINCT jid,scope FROM nexus_queue")
	if err != nil {
		g.warnGap()
		return
	}
	var stale [][2]string
	for rows.Next() {
		var jid, scope string
		if err = rows.Scan(&jid, &scope); err != nil {
			break
		}
		if w := g.watches[jid]; w == nil || w.queueID != scope {
			stale = append(stale, [2]string{jid, scope})
		}
	}
	rows.Close()
	if err != nil || rows.Err() != nil {
		g.warnGap()
		return
	}
	for _, s := range stale {
		g.discard(s[0], s[1])
	}
}

func (g *groupReceiver) stage(w *groupWatch, fields Object, at int64) bool {
	db := g.s.queueDB
	if db == nil {
		return false
	}
	body, err := json.Marshal(fields)
	if err != nil {
		g.warnGap()
		return false
	}
	id := uuid.NewString()
	result, err := db.ExecContext(g.ctx, "INSERT INTO nexus_queue(receipt,scope,jid,stamp,payload) VALUES(?,?,?,?,?)", id, w.queueID, w.jid, at, body)
	if err != nil {
		g.warnGap()
		return false
	}
	if g.archiveReady {
		g.issued, err = result.LastInsertId()
		if err != nil {
			g.warnGap()
		}
		fields["token"], fields["receipt"] = w.token, id
		g.s.emit("group-text", fields)
	}
	return true
}

// Keep memory bounded and release the SQL reader before calling the SDK or
// writing to the desktop pipe. A fresh socket starts at zero, rechecking every
// scope and archive permission. Desktop message IDs make redelivery idempotent.
func (g *groupReceiver) replay() {
	db := g.s.queueDB
	if db == nil {
		return
	}
	type item struct {
		id, at              int64
		receipt, scope, jid string
		payload             []byte
	}
	for {
		rows, err := db.QueryContext(g.ctx, "SELECT id,receipt,scope,jid,stamp,payload FROM nexus_queue WHERE id>? ORDER BY id LIMIT 64", g.issued)
		if err != nil {
			g.warnGap()
			return
		}
		var batch []item
		for rows.Next() {
			var p item
			if err = rows.Scan(&p.id, &p.receipt, &p.scope, &p.jid, &p.at, &p.payload); err != nil {
				break
			}
			batch = append(batch, p)
		}
		rows.Close()
		if err != nil || rows.Err() != nil {
			g.warnGap()
			return
		}
		if len(batch) == 0 {
			return
		}
		for _, p := range batch {
			w := g.watches[p.jid]
			allowed := w != nil && w.queueID == p.scope && g.permits(w, p.at)
			if !g.archiveReady {
				return
			} // Retry this row after a transient settings failure.
			g.issued = p.id
			if !allowed {
				if _, err := db.ExecContext(g.ctx, "DELETE FROM nexus_queue WHERE receipt=?", p.receipt); err != nil {
					g.warnGap()
				}
				continue
			}
			var fields Object
			if json.Unmarshal(p.payload, &fields) != nil || text(fields, "jid") != w.jid {
				g.warnGap()
				continue
			}
			fields["at"], fields["token"], fields["receipt"] = p.at, w.token, p.receipt
			g.s.emit("group-text", fields)
		}
	}
}

func (g *groupReceiver) committed(cmd Object) {
	db := g.s.queueDB
	ids, ok := cmd["ids"].([]any)
	if db == nil || !ok || len(ids) == 0 || len(ids) > 1024 {
		return
	}
	tx, err := db.BeginTx(g.ctx, nil)
	if err != nil {
		g.warnGap()
		return
	}
	defer tx.Rollback()
	for _, value := range ids {
		receipt, ok := value.(string)
		if !ok || uuid.Validate(receipt) != nil {
			return
		}
		if _, err := tx.ExecContext(g.ctx, "DELETE FROM nexus_queue WHERE receipt=?", receipt); err != nil {
			g.warnGap()
			return
		}
	}
	if tx.Commit() != nil {
		g.warnGap()
	}
}
