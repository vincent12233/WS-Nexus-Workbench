package main

import (
	"context"
	"time"

	"github.com/google/uuid"
	"go.mau.fi/whatsmeow/proto/waCompanionReg"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

// A helper process owns one verified account. Across socket replacements
// retain only request timing and refusal, never a grant, address or payload.
// Access is serialized by the engine event loop.
var privateLastSync time.Time
var privateHistoryStop string

type privateHistory struct {
	held                                                           []*waHistorySync.Conversation
	heldCount                                                      int
	notes                                                          []*waE2E.HistorySyncNotification
	pages                                                          []*waHistorySync.HistorySync
	room, index, outstanding                                       int
	downloading, draining, received, missing, conflict, incomplete bool
	request, session                                               string
	lastRequest                                                    time.Time
	waiting                                                        bool
}
type privateHistoryResult struct {
	generation               uint64
	request, session         string
	note                     *waE2E.HistorySyncNotification
	data                     *waHistorySync.HistorySync
	timeout, fallback, drain bool
}

func (p *privateReceiver) syncState(result string) {
	h := &p.history
	if result == "partial" || result == "error" || result == "timeout" {
		h.incomplete = true
	}
	// A successful last page can't fill an earlier hole in this request.
	if (h.incomplete || h.missing) && (result == "received" || result == "empty") {
		result = "partial"
	}
	p.s.emit("private-sync", Object{"result": result, "gap": h.incomplete || h.missing, "missingNumbers": h.missing, "numberConflict": h.conflict})
}
func (p *privateReceiver) gap(conflict bool) {
	h := &p.history
	if !p.all || h.missing && (!conflict || h.conflict) {
		return
	}
	h.missing = true
	h.conflict = h.conflict || conflict
	p.s.emit("private-sync", Object{"result": "partial", "gap": true, "missingNumbers": true, "numberConflict": h.conflict})
}
func (p *privateReceiver) startHistory(cmd Object) {
	if !flag(cmd, "automatic") {
		p.requestHistory(false)
		return
	}
	p.drainHistory()
	if p.s.client == nil {
		return
	}
	if flag(cmd, "initialSync") && !p.s.cfg.RequestHistory {
		p.requestHistory(true)
		return
	}
	// New registrations may have an unsolicited bootstrap. Reconnects use
	// the same catch-up path if the phone didn't provide a usable page.
	p.later(p.grant, 30*time.Second, privateHistoryResult{generation: p.generation, fallback: true})
}

func (p *privateReceiver) requestHistory(automatic bool) {
	h := &p.history
	if !p.all || p.s.client == nil || p.grant == nil {
		return
	}
	if !p.ready && !p.includeArchived {
		h.waiting = h.waiting || automatic
		p.syncState("busy")
		return
	}
	if automatic && privateHistoryStop != "" {
		p.syncState(privateHistoryStop)
		return
	}
	if h.request != "" || h.downloading || len(h.pages) > 0 || time.Since(h.lastRequest) < 15*time.Second {
		p.syncState("busy")
		return
	}
	if remaining := 15*time.Minute - time.Since(privateLastSync); automatic && remaining > 0 {
		p.s.emit("private-sync", Object{"result": "scheduled", "gap": h.incomplete || h.missing, "missingNumbers": h.missing, "numberConflict": h.conflict, "attempt": 1, "delaySeconds": int((remaining + time.Second - 1) / time.Second)})
		p.later(p.grant, remaining, privateHistoryResult{generation: p.generation, fallback: true})
		return
	}
	h.incomplete = false
	h.request = uuid.NewString()
	h.session = ""
	h.lastRequest = time.Now()
	privateLastSync, privateHistoryStop = h.lastRequest, ""
	h.received, h.missing, h.conflict = false, false, false
	id, generation := h.request, p.generation
	msg := &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
		Type: waE2E.ProtocolMessage_PEER_DATA_OPERATION_REQUEST_MESSAGE.Enum(),
		PeerDataOperationRequestMessage: &waE2E.PeerDataOperationRequestMessage{
			PeerDataOperationRequestType: waE2E.PeerDataOperationRequestType_FULL_HISTORY_SYNC_ON_DEMAND.Enum(),
			FullHistorySyncOnDemandRequest: &waE2E.PeerDataOperationRequestMessage_FullHistorySyncOnDemandRequest{
				RequestMetadata:   &waE2E.FullHistorySyncOnDemandRequestMetadata{RequestID: new(id)},
				HistorySyncConfig: &waCompanionReg.DeviceProps_HistorySyncConfig{FullSyncDaysLimit: new(uint32(90)), StorageQuotaMb: new(uint32(64))},
			},
		},
	}}
	p.syncState("requested")
	grant := p.grant
	go func() {
		ctx, cancel := context.WithTimeout(grant, 20*time.Second)
		defer cancel()
		res, err := p.s.client.SendPeerMessage(ctx, msg)
		if err != nil {
			res.ID = ""
		}
		p.s.enqueue(privateHistoryResult{generation: generation, request: id, session: res.ID})
	}()
	p.later(grant, 60*time.Second, privateHistoryResult{generation: generation, request: id, timeout: true})
}

func (p *privateReceiver) acceptsHistory(note *waE2E.HistorySyncNotification) bool {
	if note == nil || note.SyncType == nil {
		return false
	}
	switch note.GetSyncType() {
	case waE2E.HistorySyncType_INITIAL_BOOTSTRAP, waE2E.HistorySyncType_RECENT, waE2E.HistorySyncType_FULL, waE2E.HistorySyncType_ON_DEMAND:
	default:
		return false
	}
	if req := note.GetFullHistorySyncOnDemandRequestMetadata().GetRequestID(); req != "" {
		return req == p.history.request
	}
	if session := note.GetPeerDataRequestSessionID(); session != "" {
		return session == p.history.session
	}
	return note.GetSyncType() != waE2E.HistorySyncType_ON_DEMAND
}
func (p *privateReceiver) historyControl(e *events.Message) bool {
	if e == nil || e.Message == nil {
		return false
	}
	protoMsg := e.Message.GetProtocolMessage()
	if protoMsg == nil {
		return false
	}
	if !e.Info.IsFromMe || e.Info.IsGroup || !p.s.self(e.Info.Sender) || !p.s.self(e.Info.Chat) {
		return true
	}
	if note := protoMsg.GetHistorySyncNotification(); note != nil {
		if (!p.all && !(p.grant == nil && p.s.cfg.RequestHistory)) || !p.acceptsHistory(note) {
			return true
		}
		// Keep only SDK notifications before the desktop grant, never
		// download, decode or emit their histories during identity probing.
		if len(p.history.notes) >= 64 {
			p.history.incomplete = true
			if p.all {
				p.syncState("partial")
			}
			return true
		}
		p.history.notes = append(p.history.notes, note)
		if p.all {
			p.drainHistory()
		}
		return true
	}
	if p.all && p.history.request != "" {
		for _, result := range protoMsg.GetPeerDataOperationRequestResponseMessage().GetPeerDataOperationResult() {
			reply := result.GetFullHistorySyncOnDemandRequestResponse()
			if reply == nil || reply.GetRequestMetadata().GetRequestID() != p.history.request || reply.ResponseCode == nil {
				continue
			}
			status := map[int32]string{0: "accepted", 1: "expired", 2: "declined", 4: "unsupported", 5: "phone-offline"}[int32(reply.GetResponseCode())]
			if status == "" {
				status = "error"
			}
			if status != "accepted" {
				p.history.request = ""
				p.history.session = ""
				if status == "declined" || status == "unsupported" {
					privateHistoryStop = status
				}
			}
			p.syncState(status)
		}
	}
	return true
}
func (p *privateReceiver) historyEvent(ev any) {
	e, ok := ev.(privateHistoryResult)
	if !ok || !p.all || e.generation != p.generation {
		return
	}
	h := &p.history
	switch {
	case e.drain:
		h.draining = false
		p.drainHistory()
	case e.fallback:
		if (!h.received || h.missing || h.incomplete) && h.request == "" && !h.downloading && len(h.pages) == 0 {
			p.requestHistory(true)
		}
	case e.note != nil:
		h.downloading = false
		if e.data == nil {
			p.syncState("error")
		} else {
			p.historyPage(&events.HistorySync{Notification: e.note, Data: e.data})
		}
		p.drainHistory()
	case h.request == "" || e.request != h.request:
		return
	case e.timeout:
		if h.downloading || len(h.pages) > 0 || len(h.notes) > 0 {
			p.later(p.grant, 60*time.Second, e)
			return
		}
		if h.received {
			p.syncState("partial")
		} else {
			p.syncState("timeout")
		}
		h.request, h.session = "", ""
	case e.session == "":
		h.request = ""
		p.syncState("error")
	default:
		h.session = e.session
	}
}
func privateJID(value string) types.JID {
	jid, err := types.ParseJID(value)
	if err != nil || !privateUser(jid) {
		return types.EmptyJID
	}
	return jid.ToNonAD()
}
func (p *privateReceiver) historyPage(e *events.HistorySync) {
	if e == nil || e.Data == nil || e.Data.SyncType == nil || !p.all {
		return
	}
	data := e.Data
	if e.Notification != nil && (!p.acceptsHistory(e.Notification) || int32(e.Notification.GetSyncType()) != int32(data.GetSyncType())) {
		return
	}
	// Some phones attach progress to the protocol envelope only.
	if e.Notification != nil {
		if data.Progress == nil {
			data.Progress = e.Notification.Progress
		}
		if data.ChunkOrder == nil {
			data.ChunkOrder = e.Notification.ChunkOrder
		}
	}
	switch data.GetSyncType() {
	case waHistorySync.HistorySync_INITIAL_BOOTSTRAP, waHistorySync.HistorySync_FULL, waHistorySync.HistorySync_RECENT:
	case waHistorySync.HistorySync_ON_DEMAND:
		if e.Notification == nil {
			return
		}
	default:
		return
	}
	// Reconcile every mapping before using one to identify the first row.
	for _, pair := range data.GetPhoneNumberToLidMappings() {
		pn, lid := privateJID(pair.GetPnJID()), privateJID(pair.GetLidJID())
		if pn.Server == types.DefaultUserServer {
			p.link(lid, "+"+pn.User)
		}
	}
	for _, c := range data.GetConversations() {
		j, pn := privateJID(c.GetID()), privateJID(c.GetPnJID())
		if j.IsEmpty() {
			continue
		}
		if j.Server == types.DefaultUserServer {
			pn = j
		}
		if pn.Server != types.DefaultUserServer {
			continue
		}
		for _, lid := range []types.JID{j, privateJID(c.GetLidJID()), privateJID(c.GetAccountLid())} {
			p.link(lid, "+"+pn.User)
		}
	}
	p.resumePending()
	p.history.pages = append(p.history.pages, data)
	p.drainHistory()
}
func (p *privateReceiver) historyRow(m *waWeb.WebMessageInfo, jid types.JID, phone string, archived bool) Object {
	k := m.GetKey()
	if k == nil || k.FromMe == nil || k.GetParticipant() != "" || m.GetParticipant() != "" || !privateID(k.GetID()) || m.GetMessageStubType() != 0 {
		return nil
	}
	if remote := k.GetRemoteJID(); remote != "" && p.resolve(privateJID(remote), types.EmptyJID) != phone {
		return nil
	}
	if sender := m.GetOriginalSelfAuthorUserJIDString(); sender != "" && (!k.GetFromMe() || !p.s.self(privateJID(sender))) {
		return nil
	}
	at := int64(m.GetMessageTimestamp())
	if !privateStamp(at) {
		return nil
	}
	evt := (&events.Message{RawMessage: m.GetMessage()}).UnwrapRaw()
	if meta := evt.Info.DeviceSentMeta; meta != nil && (!k.GetFromMe() || p.resolve(privateJID(meta.DestinationJID), types.EmptyJID) != phone) {
		return nil
	}
	body := privateMessageText(evt)
	if !privateBody(body) {
		return nil
	}
	if _, ok := p.permission(phone, jid, types.EmptyJID, at); !ok {
		return nil
	}
	row := Object{"phone": phone, "key": k.GetID(), "at": at, "body": body, "outgoing": k.GetFromMe(), "archived": archived}
	if k.GetFromMe() && m.Status != nil && m.GetStatus() >= 0 && m.GetStatus() <= 5 {
		row["ack"] = int(m.GetStatus()) - 1
	}
	return row
}
func (p *privateReceiver) drainHistory() {
	h := &p.history
	if !p.all || h.draining || !p.ready && !p.includeArchived {
		return
	}
	if p.ready && len(h.held) > 0 {
		h.pages = append(h.pages, &waHistorySync.HistorySync{SyncType: waHistorySync.HistorySync_RECENT.Enum(), Conversations: h.held})
		h.held, h.heldCount = nil, 0
	}
	window := p.s.cfg.PrivateHistoryWindow
	if window > 0 && h.outstanding >= window {
		return
	}
	if len(h.pages) == 0 {
		if h.downloading || p.s.client == nil {
			return
		}
		for len(h.notes) > 0 {
			note := h.notes[0]
			h.notes[0] = nil
			h.notes = h.notes[1:]
			if !p.acceptsHistory(note) {
				continue
			}
			h.downloading = true
			generation, grant := p.generation, p.grant
			go func() {
				ctx, cancel := context.WithTimeout(grant, 60*time.Second)
				defer cancel()
				data, err := p.s.client.DownloadHistorySync(ctx, note, true)
				if err != nil {
					data = nil
				}
				p.s.enqueue(privateHistoryResult{generation: generation, note: note, data: data})
			}()
			return
		}
		return
	}
	page := h.pages[0]
	chats := page.GetConversations()
	var rows, headers []Object
	budget, size := 96, 0
	for h.room < len(chats) && budget > 0 && size < 230000 {
		c := chats[h.room]
		jid := privateJID(c.GetID())
		phone := p.resolve(jid, types.EmptyJID)
		budget--
		accessible := p.includes(phone)
		if jid.Server == types.HiddenUserServer && phone == "" && !p.s.self(jid) {
			p.gap(p.disputed[jid])
		}
		if c.GetPnJID() != "" && p.resolve(privateJID(c.GetPnJID()), types.EmptyJID) != phone {
			accessible = false
		}
		if c.GetLidJID() != "" {
			alias := privateJID(c.GetLidJID())
			if alias.Server != types.HiddenUserServer || p.resolve(alias, types.EmptyJID) != phone {
				accessible = false
			}
		}
		archived, ok := p.permission(phone, jid, types.EmptyJID, 0)
		if c.GetArchived() {
			archived = true
			ok = ok && p.ready && p.includeArchived
		}
		if !accessible || !ok {
			// Keep explicitly archived rooms in memory while the archive
			// index loads. Ordinary messages continue independently.
			if accessible && archived && p.includeArchived && !p.ready {
				if len(h.held) < 128 && len(c.GetMessages())+h.heldCount <= 4096 {
					h.held = append(h.held, c)
					h.heldCount += len(c.GetMessages())
				} else {
					p.syncState("partial")
				}
			}
			h.room++
			h.index = 0
			continue
		}
		if h.index == 0 {
			at := int64(c.GetConversationTimestamp())
			if !privateStamp(at) {
				at = 0
			}
			headers = append(headers, Object{"phone": phone, "at": at, "archived": archived})
		}
		messages := c.GetMessages()
		for h.index < len(messages) && budget > 0 && size < 230000 {
			msg := messages[h.index].GetMessage()
			h.index++
			budget--
			if row := p.historyRow(msg, jid, phone, archived); row != nil {
				size += len(text(row, "body")) + 200
				rows = append(rows, row)
				if !flag(row, "outgoing") {
					p.remember(phone, text(row, "key"), jid, row["at"].(int64))
				}
			}
		}
		if h.index >= len(messages) {
			h.room++
			h.index = 0
		}
	}
	if len(headers) > 0 {
		p.s.emit("private-directory", Object{"chats": headers})
	}
	if len(rows) > 0 {
		h.received = true
		if window > 0 {
			h.outstanding++
		}
		p.s.emit("private-batch", Object{"texts": rows, "flow": window > 0})
	}
	if h.room >= len(chats) {
		h.room, h.index = 0, 0
		h.pages[0] = nil
		h.pages = h.pages[1:]
		if page.GetProgress() >= 100 || page.Progress == nil && page.ChunkOrder == nil {
			if page.GetSyncType() == waHistorySync.HistorySync_ON_DEMAND {
				h.request, h.session = "", ""
			}
			if !h.missing && len(h.held) == 0 {
				if h.received {
					p.syncState("received")
				} else {
					p.syncState("empty")
				}
			}
		} else {
			p.s.emit("private-sync", Object{"result": "receiving", "progress": page.GetProgress(), "gap": h.missing || h.incomplete, "missingNumbers": h.missing, "numberConflict": h.conflict})
		}
	}
	if (len(h.pages) > 0 || len(h.notes) > 0) && (window <= 0 || h.outstanding < window) {
		h.draining = true
		next := privateHistoryResult{generation: p.generation, drain: true}
		go p.s.enqueue(next)
	}
}
