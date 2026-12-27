package main

import (
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

// Only the first explicit selection can release packets received while
// the desktop was still confirming the room directory.
type groupPacket struct {
	kind    string
	fields  Object
	at      int64
	expires time.Time
}

func (g *groupReceiver) seatWatch() {
	if !g.firstWatch {
		g.pruneQueue()
		g.firstWatch = true
	}
	// Replay previously granted rows before staging new arrivals, since
	// inserting a live row advances the queue cursor.
	g.replay()
	pending := g.pending
	g.pending = nil
	for _, p := range pending {
		if g.watches[text(p.fields, "jid")] == nil {
			continue
		}
		if !time.Now().Before(p.expires) {
			g.warnGap()
			continue
		}
		g.deliver(p.kind, p.fields, p.at)
	}
}

// Room access follows the selected grant on this connection. Keeping the
// watch identity check also rejects in-flight work after a grant is replaced.
func (g *groupReceiver) permits(w *groupWatch) bool {
	return g.s.cfg.GroupChat && g.firstWatch && w != nil && g.watches[w.jid] == w && g.catalog[w.jid] != ""
}

func (g *groupReceiver) deliver(kind string, fields Object, at int64) {
	if !g.firstWatch {
		if len(g.pending) >= 128 {
			g.warnGap()
			g.pending[0] = groupPacket{}
			g.pending = g.pending[1:]
		}
		g.pending = append(g.pending, groupPacket{kind, fields, at, time.Now().Add(90 * time.Second)})
		return
	}
	w := g.watches[text(fields, "jid")]
	if !g.permits(w) {
		return
	}
	if kind == "group-text" && g.stage(w, fields, at) {
		return
	}
	fields["token"] = w.token
	g.s.emit(kind, fields)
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
