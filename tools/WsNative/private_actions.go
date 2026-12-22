package main

import (
	"context"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

// Only an incoming key actually delivered on this connection is a valid
// read target. IDs are scoped to the original contact and protocol address.
type privateKey struct{ phone, id string }
type privateIncoming struct {
	jid types.JID
	at  int64
}
type privateActions struct {
	keys    map[privateKey]privateIncoming
	order   []privateKey
	reading *privateRead
	sending string
}
type privateRead struct {
	id, phone string
	ids       []string
	chat      types.JID
	ctx       context.Context
	cancel    context.CancelFunc
}
type privateActionResult struct {
	generation      uint64
	read            *privateRead
	id, phone, body string
	response        whatsmeow.SendResponse
	ok, privacy     bool
}

func (p *privateReceiver) remember(phone, id string, jid types.JID, at int64) {
	a := &p.actions
	if a.keys == nil {
		a.keys = make(map[privateKey]privateIncoming)
	}
	key := privateKey{phone, id}
	if _, ok := a.keys[key]; ok {
		return
	}
	if len(a.order) >= 4096 {
		delete(a.keys, a.order[0])
		a.order = a.order[1:]
	}
	a.order = append(a.order, key)
	a.keys[key] = privateIncoming{jid.ToNonAD(), at}
}
func (p *privateReceiver) receipt(e *events.Receipt) {
	if e == nil || p.grant == nil {
		return
	}
	phone := p.source(e.MessageSource)
	if !p.includes(phone) {
		return
	}
	alt := e.SenderAlt
	if e.IsFromMe {
		alt = e.RecipientAlt
		if e.Type != types.ReceiptTypeRead && e.Type != types.ReceiptTypeReadSelf {
			return
		}
		if !e.MessageSender.IsEmpty() && p.resolve(e.MessageSender, alt) != phone {
			return
		}
	}
	archived, ok := p.permission(phone, e.Chat, alt, 0)
	if !ok {
		return
	}
	for _, id := range e.MessageIDs {
		if !privateID(id) {
			continue
		}
		fields := Object{"phone": phone, "id": id, "outgoing": !e.IsFromMe, "archived": archived}
		if e.IsFromMe {
			p.s.emit("desktop-self-read", fields)
			continue
		}
		switch e.Type {
		case types.ReceiptTypeDelivered:
			fields["ack"] = 2
		case types.ReceiptTypeRead:
			fields["ack"] = 3
		case types.ReceiptTypePlayed:
			fields["ack"] = 4
		default:
			continue
		}
		p.s.emit("desktop-ack", fields)
	}
}
func (p *privateReceiver) commandError(id string, dispatched bool) {
	p.s.emit("private-command-error", Object{"id": id, "dispatched": dispatched})
}
func (p *privateReceiver) checkRead(r *privateRead) bool {
	if !p.includes(r.phone) || r.ctx.Err() != nil {
		return false
	}
	seen := map[string]bool{}
	for _, id := range r.ids {
		key, ok := p.actions.keys[privateKey{r.phone, id}]
		if !ok || !privateID(id) || seen[id] || p.s.phone(key.jid, types.EmptyJID) != r.phone {
			return false
		}
		if _, ok := p.permission(r.phone, key.jid, types.EmptyJID, key.at); !ok {
			return false
		}
		if r.chat.IsEmpty() {
			r.chat = key.jid
		} else if r.chat != key.jid {
			return false
		}
		seen[id] = true
	}
	return len(r.ids) > 0 && len(r.ids) <= 50
}
func (p *privateReceiver) action(cmd Object) {
	id, action, phone := text(cmd, "id"), text(cmd, "action"), text(cmd, "phone")
	if action == "desktop-cancel-read" {
		if r := p.actions.reading; r != nil && r.id == id {
			r.cancel()
			p.actions.reading = nil
		}
		return
	}
	reject := func() { p.commandError(id, false) }
	if !privateCommandID.MatchString(id) || p.s.client == nil || !p.includes(phone) {
		reject()
		return
	}
	jid := phoneJID(phone)
	if _, ok := p.permission(phone, jid, types.EmptyJID, 0); !ok {
		reject()
		return
	}
	generation := p.generation
	s := p.s
	switch action {
	case "desktop-read":
		if p.actions.reading != nil {
			reject()
			return
		}
		ids := []string{text(cmd, "originalId")}
		if value, found := cmd["additionalIds"]; found {
			extra, ok := value.([]any)
			if !ok || len(extra) > 49 {
				reject()
				return
			}
			for _, entry := range extra {
				value, _ := entry.(string)
				ids = append(ids, value)
			}
		}
		ctx, cancel := context.WithTimeout(p.grant, 12*time.Second)
		r := &privateRead{id, phone, ids, types.EmptyJID, ctx, cancel}
		if !p.checkRead(r) {
			cancel()
			reject()
			return
		}
		p.actions.reading = r
		go func() {
			settings, err := s.client.TryFetchPrivacySettings(ctx, true)
			ok := err == nil && settings != nil && (settings.ReadReceipts == types.PrivacySettingAll || settings.ReadReceipts == types.PrivacySettingNone)
			s.enqueue(privateActionResult{generation: generation, read: r, privacy: true, ok: ok})
		}()
	case "send":
		body := text(cmd, "text")
		if !privateBody(body) || p.actions.sending != "" {
			reject()
			return
		}
		msg := &waE2E.Message{Conversation: new(body)}
		if cmd["quote"] != nil {
			quote, ok := cmd["quote"].(Object)
			quoted := text(quote, "text")
			original := text(quote, "id")
			mine, hasDirection := quote["outgoing"].(bool)
			if !ok || !privateID(original) || !hasDirection || !privateBody(quoted) {
				reject()
				return
			}
			author := jid
			if mine {
				author = phoneJID(s.me)
			}
			msg = &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: new(body), ContextInfo: &waE2E.ContextInfo{
				StanzaID: new(original), Participant: new(author.String()), QuotedMessage: &waE2E.Message{Conversation: new(quoted)},
			}}}
		}
		p.actions.sending = id
		ctx, cancel := context.WithTimeout(p.grant, 25*time.Second)
		go func() {
			defer cancel()
			response, err := s.client.SendMessage(ctx, jid, msg, whatsmeow.SendRequestExtra{ID: id})
			s.enqueue(privateActionResult{generation: generation, id: id, phone: phone, body: body, response: response, ok: err == nil})
		}()
	default:
		reject()
	}
}
func (p *privateReceiver) actionResult(e privateActionResult) {
	if e.generation != p.generation {
		return
	}
	if r := e.read; r != nil {
		if p.actions.reading != r {
			return
		}
		if e.privacy && e.ok && p.checkRead(r) {
			e.privacy = false
			// MarkRead consults the refreshed privacy cache, including read-self.
			go func() {
				e.ok = p.s.client.MarkRead(r.ctx, r.ids, time.Now(), r.chat, types.EmptyJID) == nil
				p.s.enqueue(e)
			}()
			return
		}
		p.actions.reading = nil
		defer r.cancel()
		if e.privacy || !e.ok || !p.checkRead(r) {
			p.commandError(r.id, !e.privacy)
			return
		}
		p.s.emit("private-read", Object{"phone": r.phone, "id": r.id, "originalId": r.ids[0]})
		return
	}
	if p.actions.sending != e.id || e.id == "" {
		return
	}
	p.actions.sending = ""
	at := e.response.Timestamp.Unix()
	archived, ok := p.permission(e.phone, e.response.Chat, types.EmptyJID, at)
	if !ok || !e.ok || e.response.ID != e.id || !privateStamp(at) || p.resolve(e.response.Chat, types.EmptyJID) != e.phone {
		p.commandError(e.id, true)
		return
	}
	p.s.emit("private-text", Object{"phone": e.phone, "outgoing": true, "key": e.id, "body": e.body, "at": at, "ack": 1, "archived": archived})
	p.s.emit("private-sent", Object{"id": e.id, "phone": e.phone})
}
