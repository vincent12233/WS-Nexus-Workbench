package main

import (
	"context"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
)

type groupOutgoing struct {
	id, jid, token, body, op string
	monitor                  bool
	watch                    *groupWatch
	cancel                   context.CancelFunc
}
type groupSubmission struct {
	job *groupOutgoing
	ok  bool
	at  int64
}

func (o *groupOutgoing) failure(s *session, dispatched bool) {
	reply := Object{"id": o.id, "jid": o.jid, "dispatched": dispatched}
	if o.monitor {
		reply["operation"] = o.op
		s.emit("monitor-result", reply)
	} else {
		reply["token"] = o.token
		s.emit("group-send-error", reply)
	}
}

func groupOutgoingText(cmd Object, me string) *waE2E.Message {
	body := text(cmd, "text")
	if cmd["file"] != nil || !groupText(body) {
		return nil
	}
	if cmd["quote"] == nil {
		return &waE2E.Message{Conversation: new(body)}
	}
	row, ok := cmd["quote"].(Object)
	mine, hasDirection := row["outgoing"].(bool)
	sender, id, quoted := text(row, "sender"), text(row, "id"), text(row, "text")
	if !ok || len(row) != 4 || !hasDirection || mine != (sender == me) || !groupPhone.MatchString(sender) ||
		len(id) > 140 || !groupMessageID(id) || !groupText(quoted) {
		return nil
	}
	return &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
		Text: new(body), ContextInfo: &waE2E.ContextInfo{
			StanzaID: new(id), Participant: new(phoneJID(sender).String()),
			QuotedMessage: &waE2E.Message{Conversation: new(quoted)},
		},
	}}
}

func (g *groupReceiver) submit(cmd Object) {
	o := &groupOutgoing{id: text(cmd, "id"), jid: text(cmd, "jid"), token: text(cmd, "token"), op: text(cmd, "operation"),
		body: text(cmd, "text"), monitor: text(cmd, "action") == "monitor-action"}
	if !groupSendID.MatchString(o.id) || g.sent[o.id] {
		return
	}
	s := g.s
	deny := func() { o.failure(s, false) }
	if _, ok := cmd["text"].(string); !ok || g.catalog[o.jid] == "" || g.sending != nil || s.client == nil {
		deny()
		return
	}
	if o.monitor {
		if s.cfg.GroupChat || !s.cfg.MonitorActions || cmd["quote"] != nil || cmd["file"] != nil ||
			o.op != "send" && (o.op != "admins" && o.op != "all" || o.body != "") {
			deny()
			return
		}
	} else {
		o.watch = g.watches[o.jid]
		if !s.cfg.GroupChat || o.watch == nil || o.watch.token != o.token || !g.permits(o.watch, 0) {
			deny()
			return
		}
		o.op = "send"
	}
	var message *waE2E.Message
	if o.op == "send" {
		message = groupOutgoingText(cmd, s.me)
		if message == nil {
			deny()
			return
		}
	}
	// Capture exactly one attempt. Replayed commands must not duplicate a send.
	if len(g.recent) == 512 {
		delete(g.sent, g.recent[0])
		g.recent = g.recent[1:]
	}
	g.sent[o.id] = true
	g.recent = append(g.recent, o.id)
	ctx, cancel := context.WithTimeout(g.ctx, 25*time.Second)
	o.cancel = cancel
	g.sending = o
	go func() {
		defer cancel()
		dest := groupJID(o.jid)
		result := groupSubmission{job: o}
		if o.op == "send" {
			resp, err := s.client.SendMessage(ctx, dest, message, whatsmeow.SendRequestExtra{ID: o.id})
			result.at = resp.Timestamp.Unix()
			result.ok = err == nil && resp.ID == o.id && resp.Chat == dest && groupTime(result.at)
		} else {
			// The group-specific settings IQ must be acknowledged by the service.
			// Do not request the participant list to verify a policy change.
			result.ok = s.client.SetGroupAnnounce(ctx, dest, o.op == "admins") == nil
		}
		s.enqueue(result)
	}()
}

func (g *groupReceiver) submitDone(e groupSubmission) {
	o := e.job
	if o == nil || g.sending != o {
		return
	}
	g.sending = nil
	o.cancel()
	if !e.ok || g.catalog[o.jid] == "" || !o.monitor && !g.permits(o.watch, e.at) {
		o.failure(g.s, true)
	} else if o.monitor {
		g.s.emit("monitor-result", Object{"id": o.id, "jid": o.jid, "operation": o.op, "ok": true, "dispatched": true})
	} else {
		g.s.emit("group-text", Object{"jid": o.jid, "token": o.token, "id": o.id, "body": o.body, "at": e.at,
			"author": "我", "outgoing": true, "submitted": true})
	}
}
