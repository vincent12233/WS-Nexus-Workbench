package main

import (
	"context"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

type groupPacket struct {
	kind, jid string
	grant     *groupWatch
	fields    Object
	at        int64
	expires   time.Time
}
type groupArchive struct{ ok bool }
type groupArchiveRetry struct{}
type groupArchiveState struct {
	archived bool
	after    int64
}

func (g *groupReceiver) seatWatch() {
	if !g.firstWatch {
		g.pruneQueue()
	}
	g.firstWatch = true
	// Attach early live messages to the first explicit allowlist only.
	// A subsequent unwatch or token change discards every held row.
	keep := g.pending[:0]
	for _, p := range g.pending {
		w := g.watches[p.jid]
		if w != nil && (p.grant == nil || p.grant == w) {
			if p.grant == nil && !time.Now().Before(p.expires) {
				g.warnGap()
				continue
			}
			if p.kind == "group-text" && !g.archiveReady && g.stage(w, p.fields, p.at) {
				continue
			}
			p.grant = w
			keep = append(keep, p)
		}
	}
	clear(g.pending[len(keep):])
	g.pending = keep
	if len(g.watches) == 0 {
		return
	}
	if g.archiveReady {
		g.flush()
		return
	}
	if g.archiveChecking {
		return
	}
	g.s.emit("archive-wait", Object{})
	if g.s.client == nil {
		return
	}
	g.archiveChecking = true
	go func() {
		ctx, cancel := context.WithTimeout(g.ctx, 20*time.Second)
		defer cancel()
		err := g.s.client.FetchAppState(ctx, appstate.WAPatchRegularLow, false, false)
		g.s.enqueue(groupArchive{err == nil})
	}()
}

func (g *groupReceiver) archiveEvent(ev any) {
	switch e := ev.(type) {
	case *events.Archive:
		id := e.JID.String()
		if !groupID.MatchString(id) || e.Action == nil {
			return
		}
		state := g.archive[id]
		state.archived = e.Action.GetArchived()
		if !state.archived && !e.FromFullSync && e.Timestamp.Unix() > state.after {
			state.after = e.Timestamp.Unix()
		}
		g.archive[id] = state
	case *events.AppStateSyncError:
		if e.Name == appstate.WAPatchRegularLow {
			g.archiveReady = false
			if g.firstWatch && !g.archiveChecking {
				g.seatWatch()
			}
		}
	case *events.AppStateSyncComplete:
		if e.Name == appstate.WAPatchRegularLow && !g.archiveChecking {
			g.archiveDone(groupArchive{true})
		}
	case groupArchiveRetry:
		if !g.archiveReady && g.firstWatch {
			g.seatWatch()
		}
	}
}

func (g *groupReceiver) archiveDone(e groupArchive) {
	g.archiveChecking = false
	g.archiveReady = e.ok
	if !e.ok {
		if len(g.watches) > 0 {
			g.s.emit("archive-wait", Object{})
			time.AfterFunc(30*time.Second, func() {
				if g.ctx.Err() == nil {
					g.s.enqueue(groupArchiveRetry{})
				}
			})
		}
		return
	}
	if g.firstWatch {
		g.s.emit("archive-ready", Object{})
		g.flush()
	}
}

func (g *groupReceiver) permits(w *groupWatch, at int64) bool {
	if !g.archiveReady || w == nil || g.watches[w.jid] != w || g.catalog[w.jid] == "" {
		return false
	}
	state := g.archive[w.jid]
	if state.archived || at > 0 && at <= state.after {
		return false
	}
	if g.s.client != nil {
		store := g.s.client.Store
		if store == nil || store.ChatSettings == nil {
			g.archiveDone(groupArchive{false})
			return false
		}
		setting, err := store.ChatSettings.GetChatSettings(g.ctx, groupJID(w.jid))
		if err != nil {
			// A failed lookup is not evidence that this room is archived.
			g.archiveDone(groupArchive{false})
			return false
		}
		if setting.Archived {
			return false
		}
	}
	return true
}

func (g *groupReceiver) flush() {
	g.replay()
	pending := g.pending
	g.pending = nil
	for _, p := range pending {
		if p.grant != nil && g.watches[p.jid] == p.grant {
			g.deliver(p.kind, p.fields, p.at)
		}
	}
}

func (g *groupReceiver) deliver(kind string, fields Object, at int64) {
	id := text(fields, "jid")
	w := g.watches[id]
	if g.firstWatch && w == nil {
		return
	}
	if g.archiveReady && g.firstWatch {
		allowed := g.permits(w, at)
		if !allowed && g.archiveReady {
			return
		}
	}
	if w != nil && kind == "group-text" && g.stage(w, fields, at) {
		return
	}
	if !g.firstWatch || !g.archiveReady {
		// Before a grant, keep only a short in-memory window. Once granted,
		// text goes to the sealed queue. Bound receipts and storage failures.
		if (w == nil && len(g.pending) >= 128) || len(g.pending) >= 4096 {
			g.warnGap()
			g.pending[0] = groupPacket{}
			g.pending = g.pending[1:]
		}
		g.pending = append(g.pending, groupPacket{kind, id, w, fields, at, time.Now().Add(90 * time.Second)})
	} else {
		fields["token"] = w.token
		g.s.emit(kind, fields)
	}
}

func groupMessageID(id string) bool {
	return len(id) > 0 && len(id) <= 160 && strings.IndexFunc(id, func(r rune) bool { return r == '@' || unicode.IsSpace(r) || unicode.IsControl(r) }) == -1
}

func groupText(body string) bool {
	return strings.TrimSpace(body) != "" && !strings.ContainsRune(body, 0) && len(body) <= 64000 && len(utf16.Encode([]rune(body))) <= 16000
}

func (g *groupReceiver) message(e *events.Message) {
	info := e.Info
	id, at := info.Chat.String(), info.Timestamp.Unix()
	if !info.IsGroup || !groupID.MatchString(id) || !groupMessageID(info.ID) || !groupTime(at) ||
		e.IsViewOnce || e.IsViewOnceV2 || e.IsViewOnceV2Extension || e.IsEdit || e.SourceWebMsg != nil || info.Edit != "" ||
		g.firstWatch && g.watches[id] == nil ||
		!groupPerson(info.Sender) || info.IsFromMe != g.s.self(info.Sender) {
		return
	}
	if !info.SenderAlt.IsEmpty() && (!groupPerson(info.SenderAlt) || info.IsFromMe != g.s.self(info.SenderAlt)) {
		return
	}
	// Seat visibility and exclusions are keyed by verified phone, not by LID.
	number := g.s.phone(info.Sender, info.SenderAlt)
	if number == "" || info.IsFromMe != (number == g.s.me) {
		return
	}
	author := phoneJID(number).String()
	if info.IsFromMe {
		if g.sent[info.ID] {
			return
		}
		author = "我"
	}
	body := e.Message.GetConversation()
	if body == "" {
		body = e.Message.GetExtendedTextMessage().GetText()
	}
	if !groupText(body) {
		return
	}
	g.deliver("group-text", Object{"jid": id, "author": author, "id": info.ID, "body": body, "at": at, "outgoing": info.IsFromMe, "notify": true}, at)
}

func (g *groupReceiver) receipt(e *events.Receipt) {
	id, at := e.Chat.String(), e.Timestamp.Unix()
	if !e.IsGroup || !groupID.MatchString(id) || !groupTime(at) || !groupPerson(e.Sender) || len(e.MessageIDs) > 512 {
		return
	}
	self := g.s.self(e.Sender)
	if self != e.IsFromMe || !e.SenderAlt.IsEmpty() && (g.s.self(e.SenderAlt) != self || g.s.phone(e.Sender, e.SenderAlt) == "") {
		return
	}
	ack := 0
	if self {
		if e.Type != types.ReceiptTypeRead && e.Type != types.ReceiptTypeReadSelf ||
			!groupPerson(e.MessageSender) || g.s.self(e.MessageSender) {
			return
		}
	} else {
		if !e.MessageSender.IsEmpty() && !g.s.self(e.MessageSender) {
			return
		}
		switch e.Type {
		case types.ReceiptTypeDelivered:
			ack = 2
		case types.ReceiptTypeRead:
			ack = 3
		default:
			return
		}
	}
	for _, key := range e.MessageIDs {
		if !groupMessageID(key) {
			continue
		}
		row := Object{"jid": id, "id": key, "outgoing": !self}
		if self {
			if len(key) <= 140 {
				g.deliver("desktop-self-read", row, at)
			}
		} else {
			row["ack"] = ack
			g.deliver("desktop-ack", row, at)
		}
	}
}
