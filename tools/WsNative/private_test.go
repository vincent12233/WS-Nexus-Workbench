package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waSyncAction"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

const privateMe = "+12025550199"
const privatePeer = "+12025550101"
const privateOther = "+12025550102"
const privateAt = int64(1730000000)

type privateTest struct {
	*privateReceiver
	packets  map[string][]Object
	enqueued chan any
}

func privateFixture(t *testing.T) *privateTest {
	t.Helper()
	fixture := &privateTest{packets: map[string][]Object{}, enqueued: make(chan any, 32)}
	s := &session{ctx: t.Context(), me: privateMe, id: "active", cfg: config{DesktopPrivate: true}}
	s.emit = func(kind string, f Object) { fixture.packets[kind] = append(fixture.packets[kind], f) }
	s.enqueue = func(ev any) { fixture.enqueued <- ev }
	fixture.privateReceiver = newPrivate(s)
	return fixture
}
func (f *privateTest) allow() {
	f.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow, Version: 1})
	f.command(Object{"action": "sync-settings", "connectionId": "active", "includeArchived": true, "directory": true, "discover": true, "automatic": true})
}
func (f *privateTest) count(t *testing.T, kind string, n int) {
	t.Helper()
	if len(f.packets[kind]) != n {
		t.Fatalf("%s: got %d, expected %d", kind, len(f.packets[kind]), n)
	}
}
func privateTextEvent(phone, id string, own bool) *events.Message {
	addr := phoneJID(phone)
	sender := addr
	if own {
		sender = phoneJID(privateMe)
	}
	return &events.Message{Info: types.MessageInfo{ID: id, MessageSource: types.MessageSource{Chat: addr, Sender: sender, IsFromMe: own}, Timestamp: time.Unix(privateAt, 0)}, Message: &waE2E.Message{Conversation: new("fixture")}}
}
func privateHistorical(jid string, id string, own bool) *waHistorySync.HistorySyncMsg {
	return &waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{
		Key:              &waCommon.MessageKey{RemoteJID: new(jid), ID: new(id), FromMe: new(own)},
		MessageTimestamp: new(uint64(privateAt)),
		Message:          &waE2E.Message{Conversation: new(id)},
	}}
}
func privatePage(rooms ...*waHistorySync.Conversation) *events.HistorySync {
	return &events.HistorySync{Data: &waHistorySync.HistorySync{SyncType: waHistorySync.HistorySync_RECENT.Enum(), Conversations: rooms}}
}

func TestPrivateGate(t *testing.T) {
	f := privateFixture(t)
	f.event(privateTextEvent(privatePeer, "before", false))
	f.command(Object{"action": "add", "connectionId": "active", "phone": privatePeer})
	f.command(Object{"action": "add", "connectionId": "previous", "phone": privatePeer, "includeArchived": true})
	f.event(privateTextEvent(privatePeer, "unauthorized", false))
	f.count(t, "private-text", 0)
	f.command(Object{"action": "add", "connectionId": "active", "phone": privatePeer, "includeArchived": false})
	f.count(t, "archive-wait", 1)
	f.event(privateTextEvent(privatePeer, "held", false))
	f.event(privateTextEvent(privateOther, "outside", false))
	f.count(t, "private-text", 0)
	f.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow, Version: 1})
	f.count(t, "private-text", 1)
	if text(f.packets["private-text"][0], "key") != "held" {
		t.Fatal("pre-grant traffic escaped")
	}
	f.event(privateTextEvent(privatePeer, "out", true))
	f.event(privateTextEvent(privateMe, "self", true))
	for _, mutate := range []func(*events.Message){
		func(m *events.Message) { m.Info.IsGroup = true },
		func(m *events.Message) { m.Info.IsFromMe = true },
		func(m *events.Message) { m.Info.Sender = phoneJID(privateOther) },
		func(m *events.Message) { m.Info.SenderAlt = phoneJID(privateOther) },
		func(m *events.Message) {
			m.Info.DeviceSentMeta = &types.DeviceSentMeta{DestinationJID: phoneJID(privateOther).String()}
		},
		func(m *events.Message) { m.IsViewOnce = true },
		func(m *events.Message) {
			m.Message = &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{ContextInfo: &waE2E.ContextInfo{QuotedMessage: m.Message}}}
		},
	} {
		item := privateTextEvent(privatePeer, "unsafe", false)
		mutate(item)
		f.event(item)
	}
	f.count(t, "private-text", 2)
	a, b := f.packets["private-text"][0], f.packets["private-text"][1]
	if flag(a, "outgoing") || !flag(b, "outgoing") || text(b, "phone") != privatePeer {
		t.Fatal("wrong directions")
	}
	f.event(privatePage(&waHistorySync.Conversation{ID: new(phoneJID(privatePeer).String())}))
	f.count(t, "private-directory", 0)
}
func TestPrivateWhitelistAndArchive(t *testing.T) {
	f := privateFixture(t)
	settings := func(numbers ...any) {
		f.command(Object{"action": "sync-settings", "connectionId": "active", "includeArchived": true, "known": numbers, "followCustomers": true})
	}
	settings(privatePeer)
	f.count(t, "archive-limited", 1)
	f.event(privateTextEvent(privateOther, "pending", false))
	f.count(t, "private-text", 0)
	f.count(t, "customer-refresh", 1)
	if len(f.packets["customer-refresh"][0]) != 1 {
		t.Fatal("private metadata exposed")
	}
	settings(privatePeer, privateOther)
	f.count(t, "private-text", 1)
	settings(privatePeer)
	f.event(privateTextEvent(privateOther, "excluded", false))
	f.count(t, "private-text", 1)
	f.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow, Version: 1})
	archive := func(yes bool) {
		f.event(&events.Archive{JID: phoneJID(privatePeer), Timestamp: time.Unix(privateAt, 0), Action: &waSyncAction.ArchiveChatAction{Archived: new(yes)}})
	}
	archive(true)
	f.event(privateTextEvent(privatePeer, "archived", false))
	f.count(t, "private-text", 2)
	if !flag(f.packets["private-text"][1], "archived") {
		t.Fatal("missing archive flag")
	}
	archive(false)
	f.event(privateTextEvent(privatePeer, "old", false))
	f.count(t, "private-text", 2)
	next := privateTextEvent(privatePeer, "next", false)
	next.Info.Timestamp = next.Info.Timestamp.Add(time.Second)
	f.event(next)
	f.count(t, "private-text", 3)
	f.command(Object{"action": "sync-settings", "connectionId": "active"})
	f.event(next)
	f.count(t, "private-text", 3)
}
func TestPrivateHistoryGateAndFlow(t *testing.T) {
	f := privateFixture(t)
	f.s.cfg.RequestHistory = true
	f.s.cfg.PrivateHistoryWindow = 1
	notification := privateTextEvent(privateMe, "note", true)
	notification.Message = &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{HistorySyncNotification: &waE2E.HistorySyncNotification{SyncType: waE2E.HistorySyncType_RECENT.Enum()}}}
	f.event(notification)
	if len(f.history.notes) != 1 || len(f.packets) != 0 {
		t.Fatal("download before consent")
	}
	f.allow()
	jid := phoneJID(privatePeer).String()
	room := &waHistorySync.Conversation{ID: &jid}
	for i := 0; i < 120; i++ {
		room.Messages = append(room.Messages, privateHistorical(jid, fmt.Sprintf("id-%d", i), i%2 == 1))
	}
	room.Messages = append(room.Messages, privateHistorical(phoneJID(privateOther).String(), "bad", false))
	bad := privateHistorical(jid, "unknown", false)
	bad.Message.Key.FromMe = nil
	room.Messages = append(room.Messages, bad)
	f.event(privatePage(room))
	f.count(t, "private-directory", 1)
	f.count(t, "private-batch", 1)
	f.event(privateTextEvent(privatePeer, "live", false))
	f.count(t, "private-text", 1)
	f.command(Object{"action": "desktop-history-drained", "connectionId": "old"})
	f.count(t, "private-batch", 1)
	f.command(Object{"action": "desktop-history-drained", "connectionId": "active"})
	f.count(t, "private-batch", 2)
	seen := 0
	for _, packet := range f.packets["private-batch"] {
		if !flag(packet, "flow") {
			t.Fatal("missing flow control")
		}
		for _, item := range packet["texts"].([]Object) {
			if text(item, "key") != fmt.Sprintf("id-%d", seen) || flag(item, "outgoing") != (seen%2 == 1) || text(item, "phone") != privatePeer {
				t.Fatal("incorrect row", item)
			}
			seen++
		}
	}
	if seen != 120 {
		t.Fatal("lost history", seen)
	}
	if text(f.packets["private-sync"][0], "result") != "received" {
		t.Fatal("incorrect result")
	}
}
func TestPrivateLIDConflict(t *testing.T) {
	f := privateFixture(t)
	f.allow()
	lid := types.NewJID("487", types.HiddenUserServer)
	early := privateTextEvent(privatePeer, "early", false)
	early.Info.Chat, early.Info.Sender = lid, lid
	f.event(early)
	f.count(t, "private-text", 0)
	first := privateTextEvent(privatePeer, "first", false)
	first.Info.SenderAlt = lid
	f.event(first)
	f.count(t, "private-text", 2)
	if text(f.packets["private-text"][0], "key") != "early" {
		t.Fatal("pending LID not restored")
	}
	second := privateTextEvent(privateOther, "second", false)
	second.Info.SenderAlt = lid
	f.event(second)
	f.event(first)
	f.count(t, "private-text", 2)
	f.count(t, "private-sync", 1)
	if !flag(f.packets["private-sync"][0], "numberConflict") {
		t.Fatal("no conflict marker")
	}
}
func TestPrivateReceiptsAndSend(t *testing.T) {
	f := privateFixture(t)
	f.allow()
	in, out := privateTextEvent(privatePeer, "incoming", false), privateTextEvent(privatePeer, "outgoing", true)
	f.event(in)
	f.event(&events.Receipt{MessageSource: in.Info.MessageSource, MessageIDs: []string{"outgoing", "bad key"}, Type: types.ReceiptTypeDelivered})
	f.event(&events.Receipt{MessageSource: out.Info.MessageSource, MessageIDs: []string{"incoming"}, Type: types.ReceiptTypeReadSelf, MessageSender: in.Info.Chat})
	f.count(t, "desktop-ack", 1)
	f.count(t, "desktop-self-read", 1)
	if flag(f.packets["desktop-self-read"][0], "outgoing") || f.packets["desktop-ack"][0]["ack"] != 2 {
		t.Fatal("incorrect receipt")
	}
	r := &privateRead{phone: privatePeer, ids: []string{"incoming"}, ctx: context.Background()}
	if !f.checkRead(r) {
		t.Fatal("missing recent inbound key")
	}
	r.ids = append(r.ids, "incoming")
	if f.checkRead(r) {
		t.Fatal("duplicate receipt target")
	}
	r.ids = []string{"outgoing"}
	if f.checkRead(r) {
		t.Fatal("unverified receipt target")
	}
	id := strings.Repeat("F", 32)
	f.actions.sending = id
	result := privateActionResult{id: id, phone: privatePeer, body: "sent", ok: true, response: whatsmeow.SendResponse{ID: id, Chat: phoneJID(privatePeer), Timestamp: time.Unix(privateAt, 0)}}
	f.event(result)
	f.count(t, "private-sent", 1)
	f.count(t, "private-text", 2)
	if !flag(f.packets["private-text"][1], "outgoing") {
		t.Fatal("incorrect send echo")
	}
	f.actions.sending = id
	result.response.Chat = phoneJID(privateOther)
	f.event(result)
	f.count(t, "private-sent", 1)
	f.count(t, "private-command-error", 1)
}

func TestPrivateHistoryConflictingPhones(t *testing.T) {
	f := privateFixture(t)
	f.allow()
	alias := "311@lid"
	rooms := []*waHistorySync.Conversation{}
	for _, n := range []string{privatePeer, privateOther} {
		jid := phoneJID(n).String()
		rooms = append(rooms, &waHistorySync.Conversation{ID: &jid, LidJID: &alias, Messages: []*waHistorySync.HistorySyncMsg{privateHistorical(jid, "x", false)}})
	}
	f.event(privatePage(rooms...))
	f.count(t, "private-directory", 0)
	f.count(t, "private-batch", 0)
	if !f.history.conflict {
		t.Fatal("no dispute")
	}
}
func TestPrivateHistoryProgress(t *testing.T) {
	f := privateFixture(t)
	f.allow()
	f.history.request = "match"
	send := func(request string, progress uint32) {
		jid := phoneJID(privatePeer).String()
		m := privatePage(&waHistorySync.Conversation{ID: &jid, Messages: []*waHistorySync.HistorySyncMsg{privateHistorical(jid, fmt.Sprint(progress), false)}})
		m.Data.SyncType = waHistorySync.HistorySync_ON_DEMAND.Enum()
		m.Notification = &waE2E.HistorySyncNotification{SyncType: waE2E.HistorySyncType_ON_DEMAND.Enum(), Progress: &progress, FullHistorySyncOnDemandRequestMetadata: &waE2E.FullHistorySyncOnDemandRequestMetadata{RequestID: &request}}
		f.event(m)
	}
	send("other", 100)
	f.count(t, "private-batch", 0)
	send("match", 45)
	f.count(t, "private-batch", 1)
	if f.history.request != "match" || text(f.packets["private-sync"][0], "result") != "receiving" {
		t.Fatal("first page terminated current request")
	}
	send("match", 100)
	f.count(t, "private-batch", 2)
	if f.history.request != "" {
		t.Fatal("request not released")
	}
	send("match", 100)
	f.count(t, "private-batch", 2)
}

func TestPrivateHistoryAwaitingArchive(t *testing.T) {
	f := privateFixture(t)
	f.command(Object{"action": "sync-settings", "connectionId": "active", "includeArchived": true, "directory": true, "discover": true, "automatic": true})
	jid := phoneJID(privatePeer).String()
	f.event(privatePage(&waHistorySync.Conversation{ID: &jid, Archived: new(true), Messages: []*waHistorySync.HistorySyncMsg{privateHistorical(jid, "held", false)}}))
	f.count(t, "private-directory", 0)
	f.count(t, "private-batch", 0)
	f.event(privateTextEvent(privateOther, "ordinary", false))
	f.count(t, "private-text", 1)
	f.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow, Version: 1})
	f.count(t, "private-directory", 1)
	f.count(t, "private-batch", 1)
	if !flag(f.packets["private-batch"][0]["texts"].([]Object)[0], "archived") {
		t.Fatal("lost archive tag")
	}
}

func TestHistoryDownloadGapSurvivesFinalPage(t *testing.T) {
	f := privateFixture(t)
	f.allow()
	f.history.request = "match"
	send := func(progress uint32, failed bool) {
		jid := phoneJID(privatePeer).String()
		page := privatePage(&waHistorySync.Conversation{ID: &jid, Messages: []*waHistorySync.HistorySyncMsg{privateHistorical(jid, fmt.Sprint(progress), false)}})
		page.Data.SyncType = waHistorySync.HistorySync_ON_DEMAND.Enum()
		note := &waE2E.HistorySyncNotification{SyncType: waE2E.HistorySyncType_ON_DEMAND.Enum(), Progress: &progress, FullHistorySyncOnDemandRequestMetadata: &waE2E.FullHistorySyncOnDemandRequestMetadata{RequestID: new("match")}}
		if failed {
			page.Data = nil
		}
		f.history.downloading = true
		f.historyEvent(privateHistoryResult{generation: f.generation, note: note, data: page.Data})
	}
	send(25, false)
	send(50, true)
	send(100, false)
	f.count(t, "private-batch", 2)
	results := f.packets["private-sync"]
	last := results[len(results)-1]
	if !flag(last, "gap") || flag(last, "missingNumbers") || text(last, "result") != "partial" {
		t.Fatal(results)
	}
}
