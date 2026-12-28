package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"time"

	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

// Never convert a LID into a phone. A conflicting explicit pair is unusable.
func groupPerson(j types.JID) bool {
	switch j.Server {
	case types.DefaultUserServer:
		return groupPhone.MatchString("+" + j.User)
	case types.HiddenUserServer:
		return groupLID.MatchString(j.ToNonAD().String())
	}
	return false
}

func (g *groupReceiver) person(jid, pn, lid types.JID) (id, phone string, own, ok bool) {
	jid = jid.ToNonAD()
	if !groupPerson(jid) {
		return
	}
	if !pn.IsEmpty() && (pn.Server != types.DefaultUserServer || !groupPerson(pn) ||
		jid.Server == pn.Server && jid != pn.ToNonAD()) {
		return
	}
	if !lid.IsEmpty() && (lid.Server != types.HiddenUserServer || !groupPerson(lid) ||
		jid.Server == lid.Server && jid != lid.ToNonAD()) {
		return
	}
	if jid.Server == types.DefaultUserServer {
		pn = jid
	} else {
		lid = jid
	}
	id = jid.String()
	if !lid.IsEmpty() {
		id = lid.ToNonAD().String()
	}
	if !lid.IsEmpty() {
		phone = g.s.phone(lid, pn)
	} else {
		phone = g.s.phone(pn, types.EmptyJID)
	}
	if !pn.IsEmpty() && phone != "+"+pn.User || phone != "" && !groupPhone.MatchString(phone) {
		return
	}
	own = g.s.self(jid) || !pn.IsEmpty() && g.s.self(pn) || !lid.IsEmpty() && g.s.self(lid) || phone != "" && phone == g.s.me
	return id, phone, own, true
}

type groupSnapshot struct {
	watch *groupWatch
	at    int64
	info  *types.GroupInfo
}

// One bounded read at a time. Revocation, incoming events and commands
// continue through the main event loop while the network request is pending.
func (g *groupReceiver) nextRoster() {
	if g.reading != nil || !g.members {
		return
	}
	for len(g.waiting) > 0 {
		w := g.waiting[0]
		g.waiting = g.waiting[1:]
		if g.watches[w.jid] != w {
			continue
		}
		ctx, cancel := context.WithTimeout(g.ctx, 20*time.Second)
		g.reading, g.cancelRead = w, cancel
		go func() {
			defer cancel()
			e := groupSnapshot{watch: w, at: time.Now().Unix()}
			if g.s.client != nil {
				info, err := g.s.client.GetGroupInfo(ctx, groupJID(w.jid))
				if err == nil {
					e.info = info
				}
			}
			g.s.enqueue(e)
		}()
		return
	}
}

func (g *groupReceiver) roster(info *types.GroupInfo) ([]Object, bool) {
	if info == nil || len(info.Participants) > 4096 {
		return nil, false
	}
	known := map[string]bool{}
	complete := info.ParticipantCount > 0 && info.ParticipantCount == len(info.Participants)
	skippedSelf := false
	rows := make([]Object, 0, len(info.Participants))
	for _, p := range info.Participants {
		identity, number, own, ok := g.person(p.JID, p.PhoneNumber, p.LID)
		if !ok || p.Error != 0 || known[identity] || number != "" && known[number] {
			return nil, false
		}
		known[identity] = true
		if number != "" {
			known[number] = true
		}
		if own {
			// The participant count on the wire includes the monitor. A
			// second apparent self or a conflicting alias is not conclusive.
			if skippedSelf || !g.s.self(p.JID) || !p.LID.IsEmpty() && !g.s.self(p.LID) ||
				!p.PhoneNumber.IsEmpty() && !g.s.self(p.PhoneNumber) {
				complete = false
			}
			skippedSelf = true
			continue
		}
		if number == "" {
			complete = false
		}
		role := "member"
		if p.IsSuperAdmin {
			role = "owner"
		} else if p.IsAdmin {
			role = "admin"
		}
		rows = append(rows, Object{"identity": identity, "phone": number, "role": role})
	}
	return rows, complete
}

func (g *groupReceiver) snapshot(e groupSnapshot) {
	if e.watch != g.reading || g.reading == nil {
		return
	}
	g.cancelRead()
	g.reading = nil
	defer g.nextRoster()
	w := e.watch
	if !g.members || g.watches[w.jid] != w {
		return
	}
	out := Object{"jid": w.jid, "token": w.token}
	if e.info != nil && e.info.JID.String() == w.jid && groupTime(e.at) {
		if rows, complete := g.roster(e.info); rows != nil {
			for _, row := range rows {
				g.observe(w, text(row, "identity"), text(row, "phone"), e.at, false)
			}
			out["at"], out["people"], out["complete"] = e.at, rows, complete
			g.s.emit("roster", out)
			return
		}
	}
	g.s.emit("member-error", out)
}

func (g *groupReceiver) change(e *events.GroupInfo) {
	id := e.JID.String()
	if g.catalog[id] == "" {
		return
	}
	w := g.watches[id]
	// Losing membership revokes the entire watch, including queued work.
	lost := e.Delete != nil && e.Delete.Deleted
	for _, j := range e.Leave {
		if g.s.self(j) {
			lost = true
		}
	}
	if lost || g.s.cfg.GroupChat && e.Name != nil && e.Name.Name != g.catalog[id] {
		delete(g.catalog, id)
		if o := g.sending; o != nil && o.monitor && o.jid == id {
			o.cancel()
		}
		if w != nil {
			g.revoke(w)
			if !g.s.cfg.GroupChat {
				g.s.emit("member-unavailable", Object{"jid": id, "token": w.token})
			}
		}
		return
	}
	if w == nil || g.s.cfg.GroupChat || !g.changes && !g.profiles {
		return
	}
	at := e.Timestamp.Unix()
	if !groupTime(at) || len(e.Join)+len(e.Leave) > 4096 {
		if g.changes {
			g.s.emit("member-error", Object{"jid": id, "token": w.token, "event": true})
		}
		return
	}
	var actor, actorPhone string
	if e.Sender != nil || e.SenderPN != nil {
		var primary, pn types.JID
		if e.SenderPN != nil {
			pn = *e.SenderPN
			primary = pn
		}
		if e.Sender != nil {
			primary = *e.Sender
		}
		if sender, num, _, ok := g.person(primary, pn, types.EmptyJID); ok {
			actor, actorPhone = sender, num
		}
	}
	// The SDK exposes the participant version and timestamp, not the raw
	// notification ID. The desktop adds the individual identity to this key.
	seen := map[string]bool{}
	for _, part := range []struct {
		list []types.JID
		kind string
	}{{e.Leave, "退群"}, {e.Join, "进群"}} {
		left := part.kind == "退群"
		source := fmt.Sprintf("native-%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%s/%s", id, at, e.ParticipantVersionID, part.kind))))
		for _, j := range part.list {
			identity, phone, own, ok := g.person(j, types.EmptyJID, types.EmptyJID)
			if own {
				continue
			}
			if !ok || seen[identity] || phone != "" && seen[phone] {
				if g.changes {
					g.s.emit("member-error", Object{"jid": id, "token": w.token, "event": true})
				}
				continue
			}
			seen[identity] = true
			if phone != "" {
				seen[phone] = true
			}
			if g.changes || left {
				g.observe(w, identity, phone, at, left)
			}
			if !g.changes {
				continue
			}
			// The SDK's Leave list also covers removals. Only a verified
			// sender matching the participant proves a voluntary departure.
			same := actor == identity || actorPhone != "" && actorPhone == phone
			comparable := actorPhone != "" && phone != "" || groupLID.MatchString(actor) && groupLID.MatchString(identity)
			g.s.emit("member-event", Object{"jid": id, "token": w.token, "source": source, "kind": part.kind,
				"at": at, "identity": identity, "phone": phone, "removed": left && !same && comparable,
				"unknown": left && !same && !comparable})
		}
	}
}
