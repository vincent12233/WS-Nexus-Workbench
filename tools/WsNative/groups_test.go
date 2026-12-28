package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waSyncAction"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

const (
	groupA      = "12345678@g.us"
	groupB      = "12349999@g.us"
	groupGrantA = "aabbccddeeff00112233445566778899"
	groupGrantB = "99887766554433221100ffeeddccbbaa"
	groupSelf   = "+12025550111"
	groupMember = "+12025550122"
)

type groupHarness struct {
	*groupReceiver
	out   []Object
	queue chan any
}

func groupTest(t *testing.T, chat bool) *groupHarness {
	t.Helper()
	h := &groupHarness{queue: make(chan any, 16)}
	s := &session{ctx: t.Context(), id: "socket", me: groupSelf, cfg: config{DesktopGroups: true, GroupChat: chat}}
	s.enqueue = func(v any) { h.queue <- v }
	s.emit = func(kind string, row Object) {
		if row == nil {
			row = Object{}
		}
		row["state"] = kind
		h.out = append(h.out, row)
	}
	h.groupReceiver = newGroups(s)
	h.catalog = map[string]string{groupA: "同名群", groupB: "同名群"}
	return h
}

func (h *groupHarness) selectGroup(jid, token string, members, changes, profiles bool) {
	var list []any
	if jid != "" {
		list = []any{Object{"jid": jid, "token": token}}
	}
	h.command(Object{"action": "watch-groups", "connectionId": "socket", "groups": list,
		"members": members, "events": changes, "profiles": profiles})
}

func (h *groupHarness) next(t *testing.T) any {
	t.Helper()
	select {
	case e := <-h.queue:
		return e
	case <-time.After(2 * time.Second):
		t.Fatal("no queued response")
		return nil
	}
}

func groupSample(jid string) *events.Message {
	return &events.Message{Info: types.MessageInfo{MessageSource: types.MessageSource{Chat: groupJID(jid),
		IsGroup: true, Sender: phoneJID(groupMember)}, Timestamp: time.Now(), ID: "msg-1", PushName: "成员昵称"},
		Message: &waE2E.Message{Conversation: new("合成文字")}}
}

func TestGroupDirectory(t *testing.T) {
	header := func(jid, title string) waBinary.Node {
		return waBinary.Node{Tag: "group", Attrs: waBinary.Attrs{"id": jid, "subject": title}}
	}
	result := func(rows ...waBinary.Node) *waBinary.Node {
		return &waBinary.Node{Content: []waBinary.Node{{Tag: "groups", Content: rows}}}
	}
	a, b := header("12345678", "同名群"), header(groupB, "同名群")
	rows, state := groupHeaders(result(a, b))
	if state != "catalog" || len(rows) != 2 || rows[groupA] != "同名群" {
		t.Fatal(state, rows)
	}
	for _, bad := range []*waBinary.Node{nil, {}, result(a, header(groupA, "冲突")), result(a, header("12345@lid", "错误")),
		result(b, header(groupA, strings.Repeat("名", 121))), result(a, waBinary.Node{Tag: "error"})} {
		if got, state := groupHeaders(bad); state != "invalid" || got != nil {
			t.Fatal("partial directory accepted")
		}
	}
	h := groupTest(t, false)
	h.command(Object{"action": "groups-refresh", "connectionId": "other", "request": groupGrantA})
	if h.directory != "" {
		t.Fatal("foreign socket accepted")
	}
	h.command(Object{"action": "groups-refresh", "connectionId": "socket", "request": groupGrantB})
	h.event(groupDirectory{groupGrantA, "catalog", nil})
	if len(h.out) != 0 {
		t.Fatal("stale directory accepted")
	}
	h.event(h.next(t))
	if len(h.out) != 1 || h.out[0]["result"] != "query-error" || len(h.catalog) != 0 {
		t.Fatal(h.out)
	}
}

func TestGroupRoster(t *testing.T) {
	h := groupTest(t, false)
	h.selectGroup(groupA, groupGrantA, true, true, true)
	old := h.next(t).(groupSnapshot)
	h.selectGroup(groupA, groupGrantB, true, true, true)
	lid := types.NewJID("9988123456", types.HiddenUserServer)
	old.info = &types.GroupInfo{JID: groupJID(groupA), ParticipantCount: 3, Participants: []types.GroupParticipant{
		{JID: phoneJID(groupSelf)}, {JID: phoneJID(groupMember), IsAdmin: true}, {JID: lid},
	}}
	h.event(old)
	if len(h.out) != 0 {
		t.Fatal("revoked roster committed")
	}
	fresh := h.next(t).(groupSnapshot)
	fresh.info = old.info
	h.event(fresh)
	if len(h.out) != 1 || h.out[0]["state"] != "roster" || h.out[0]["token"] != groupGrantB || flag(h.out[0], "complete") {
		t.Fatal(h.out)
	}
	people := h.out[0]["people"].([]Object)
	if len(people) != 2 || people[0]["role"] != "admin" || people[0]["phone"] != groupMember || people[1]["phone"] != "" {
		t.Fatal(people)
	}
	h.selectGroup(groupA, groupGrantB, true, true, true)
	if h.reading != nil {
		t.Fatal("unchanged watch caused another roster read")
	}
	old.info.Participants = append(old.info.Participants, types.GroupParticipant{JID: lid})
	if rows, _ := h.roster(old.info); rows != nil {
		t.Fatal("duplicate member accepted")
	}
	h.selectGroup(groupB, groupGrantA, true, true, true)
	wrong := h.next(t).(groupSnapshot)
	wrong.info = fresh.info
	h.event(wrong)
	if h.out[1]["state"] != "member-error" || h.out[1]["jid"] != groupB {
		t.Fatal(h.out)
	}
}

func TestGroupRosterSelfAndRawCount(t *testing.T) {
	h := groupTest(t, false)
	info := &types.GroupInfo{JID: groupJID(groupA), ParticipantCount: 2, Participants: []types.GroupParticipant{
		{JID: phoneJID(groupSelf)}, {JID: phoneJID(groupMember)},
	}}
	if rows, complete := h.roster(info); !complete || len(rows) != 1 || rows[0]["phone"] != groupMember {
		t.Fatal("own row must count toward the verified size but not reach CRM", rows)
	}
	for _, count := range []int{0, 1, 3} {
		info.ParticipantCount = count
		if _, complete := h.roster(info); complete {
			t.Fatal("size mismatch was treated as a complete roster", count)
		}
	}
	info.ParticipantCount = 2
	info.Participants[1].JID = types.NewJID("9911223344", types.HiddenUserServer)
	if _, complete := h.roster(info); complete {
		t.Fatal("unresolved participant must not prove an absence")
	}
	info.Participants[1].JID = phoneJID(groupSelf)
	if _, complete := h.roster(info); complete {
		t.Fatal("duplicate own participant must not prove an absence")
	}
}

func TestGroupChangesAndProfiles(t *testing.T) {
	h := groupTest(t, false)
	h.selectGroup(groupA, groupGrantA, false, true, true)
	event := &events.GroupInfo{JID: groupJID(groupB), Timestamp: time.Now(), Join: []types.JID{phoneJID(groupSelf), phoneJID(groupMember)}}
	h.event(event)
	h.event(groupSample(groupA))
	if len(h.out) != 0 {
		t.Fatal("unwatched event or monitor text disclosed")
	}
	event.JID = groupJID(groupA)
	h.event(event)
	if len(h.out) != 1 || h.out[0]["phone"] != groupMember || h.out[0]["kind"] != "进群" || h.out[0]["body"] != nil {
		t.Fatal(h.out)
	}
	lookup := Object{"action": "group-profile", "request": groupGrantB, "connectionId": "socket", "jid": groupA,
		"identity": phoneJID(groupMember).String(), "phone": groupMember, "token": groupGrantB, "name": true, "photo": false}
	h.command(lookup)
	if h.profile != nil {
		t.Fatal("profile under unrelated grant")
	}
	lookup["token"] = groupGrantA
	h.command(lookup)
	h.event(h.next(t))
	h.event(groupSample(groupA))
	if len(h.out) != 3 || h.out[2]["state"] != "group-profile-name" || h.out[2]["name"] != "成员昵称" || h.out[2]["body"] != nil {
		t.Fatal(h.out)
	}
	h.command(lookup)
	card := h.next(t).(groupCard)
	card.name = "迟到的回复"
	actor := phoneJID("+12025550123")
	h.event(&events.GroupInfo{JID: event.JID, Timestamp: event.Timestamp, Sender: &actor, Leave: []types.JID{phoneJID(groupMember)}})
	h.event(card)
	h.command(lookup)
	if len(h.out) != 5 || !flag(h.out[3], "removed") || h.profile != nil || h.out[4]["result"] != "unavailable" ||
		h.out[4]["phone"] != nil || h.profileCount != 1 {
		t.Fatal(h.out)
	}
	h.event(&events.GroupInfo{JID: event.JID, Timestamp: event.Timestamp, Leave: []types.JID{phoneJID(groupSelf)}})
	if h.watches[groupA] != nil || h.catalog[groupA] != "" || h.profileCount != 0 {
		t.Fatal("membership not revoked")
	}
}

func TestGroupDepartureCause(t *testing.T) {
	member, other := phoneJID(groupMember), phoneJID("+12025550123")
	lid := types.NewJID("9988123456", types.HiddenUserServer)
	otherLID := types.NewJID("9988123457", types.HiddenUserServer)
	for i, sample := range []struct {
		sender, pn       *types.JID
		target           types.JID
		removed, unknown bool
	}{
		{nil, nil, member, false, true},
		{&other, &member, member, false, true},
		{&other, nil, lid, false, true},
		{&member, nil, member, false, false},
		{nil, &member, member, false, false},
		{&lid, nil, lid, false, false},
		{&lid, &member, member, false, false},
		{&other, nil, member, true, false},
		{&otherLID, nil, lid, true, false},
	} {
		h := groupTest(t, false)
		h.selectGroup(groupA, groupGrantA, false, true, false)
		h.event(&events.GroupInfo{JID: groupJID(groupA), Timestamp: time.Now(), Sender: sample.sender,
			SenderPN: sample.pn, Leave: []types.JID{sample.target}})
		if len(h.out) != 1 || h.out[0]["kind"] != "退群" || flag(h.out[0], "removed") != sample.removed ||
			flag(h.out[0], "unknown") != sample.unknown {
			t.Fatalf("departure %d: %v", i, h.out)
		}
	}
}

func TestGroupTrafficWithoutArchiveSettings(t *testing.T) {
	h := groupTest(t, true)
	h.selectGroup(groupA, groupGrantA, false, false, false)
	// App state may be missing entirely, or an older message may arrive
	// after a phone-side archive change. Neither affects a room grant.
	h.event(&events.AppStateSyncError{Name: appstate.WAPatchRegularLow})
	h.s.client = &whatsmeow.Client{}
	h.event(&events.Archive{JID: groupJID(groupA), Action: &waSyncAction.ArchiveChatAction{Archived: new(true)}})
	msg := groupSample(groupA)
	msg.Info.Timestamp = time.Now().Add(-time.Hour)
	h.event(msg)
	r := &events.Receipt{MessageSource: msg.Info.MessageSource, MessageIDs: []string{msg.Info.ID}, Timestamp: time.Now(), Type: types.ReceiptTypeDelivered}
	h.event(r)
	r.Sender, r.IsFromMe = phoneJID(groupSelf), true
	r.Type, r.MessageSender = types.ReceiptTypeReadSelf, phoneJID(groupMember)
	h.event(r)
	if len(h.pending) != 0 || len(h.out) != 3 || h.out[0]["state"] != "group-text" ||
		h.out[1]["state"] != "desktop-ack" || h.out[1]["ack"] != 2 || h.out[2]["state"] != "desktop-self-read" {
		t.Fatal("group traffic waited for archive sync", h.out)
	}
	for _, row := range h.out {
		if row["token"] != groupGrantA || row["jid"] != groupA || row["id"] != msg.Info.ID {
			t.Fatal("wrong room or grant", row)
		}
	}
	h.selectGroup(groupA, groupGrantB, false, false, false)
	h.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow})
	if len(h.pending) != 0 || len(h.out) != 3 {
		t.Fatal("old message released after watch changed", h.out)
	}
	msg.Info.ID = "msg-2"
	h.event(msg)
	if len(h.out) != 4 || h.out[3]["state"] != "group-text" || h.out[3]["token"] != groupGrantB {
		t.Fatal("new grant failed", h.out)
	}
	h.selectGroup("", "", false, false, false)
	h.event(r)
	h.event(msg)
	if len(h.out) != 4 {
		t.Fatal("traffic released after revocation", h.out)
	}
}

func TestGroupSelectionAndArchive(t *testing.T) {
	h := groupTest(t, true)
	h.event(groupSample(groupA))
	h.event(groupSample(groupB))
	if len(h.out) != 0 {
		t.Fatal("group text before approval")
	}
	h.selectGroup(groupA, groupGrantA, false, false, false)
	if len(h.pending) != 0 || len(h.out) != 1 || h.out[0]["state"] != "group-text" || h.out[0]["jid"] != groupA || h.out[0]["token"] != groupGrantA {
		t.Fatal(h.out)
	}
	h.selectGroup(groupB, groupGrantB, false, false, false)
	h.event(groupSample(groupA))
	h.event(&events.Archive{JID: groupJID(groupB), Action: &waSyncAction.ArchiveChatAction{Archived: new(true)}})
	m := groupSample(groupB)
	m.Info.ID = "archived"
	h.event(m)
	h.event(&events.Archive{JID: groupJID(groupB), Timestamp: time.Now(), Action: &waSyncAction.ArchiveChatAction{Archived: new(false)}})
	m.Info.ID = "late"
	m.Info.Timestamp = m.Info.Timestamp.Add(-time.Hour)
	h.event(m)
	if len(h.out) != 3 || h.out[1]["id"] != "archived" || h.out[2]["id"] != "late" ||
		h.out[1]["token"] != groupGrantB || h.out[2]["token"] != groupGrantB {
		t.Fatal("archive affected selection or delivery", h.out)
	}
	m = groupSample(groupB)
	h.event(m)
	h.selectGroup("", "", false, false, false)
	h.event(m)
	h.selectGroup(groupB, groupGrantA, false, false, false)
	if len(h.out) != 4 || h.out[3]["token"] != groupGrantB {
		t.Fatal(h.out)
	}
	h.selectGroup(groupA, groupGrantA, true, true, true)
	if len(h.watches) != 0 {
		t.Fatal("seat granted monitor scope")
	}
}

func TestGroupInitialCatalogAndIdentity(t *testing.T) {
	h := groupTest(t, true)
	h.catalog = nil
	h.directory = groupGrantA
	h.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow})
	m := groupSample(groupA)
	m.Info.Sender = types.NewJID("98765432101", types.HiddenUserServer)
	h.event(m) // An opaque LID alone is not a phone.
	m.Info.SenderAlt = phoneJID(groupSelf)
	h.event(m) // Conflicting direction.
	m.Info.SenderAlt = phoneJID(groupMember)
	h.event(m)
	h.event(groupSample(groupB))
	if len(h.pending) != 2 || len(h.out) != 0 {
		t.Fatal("unverified sender accepted or early message released", h.out)
	}
	h.event(groupDirectory{groupGrantA, "catalog", map[string]string{groupA: "同名群", groupB: "同名群"}})
	h.command(Object{"action": "watch-groups", "connectionId": "other", "groups": []any{Object{"jid": groupB, "token": groupGrantB}}})
	if len(h.out) != 1 || h.firstWatch {
		t.Fatal("cross-connection grant", h.out)
	}
	h.selectGroup(groupA, groupGrantA, false, false, false)
	if len(h.out) != 2 || h.out[1]["author"] != phoneJID(groupMember).String() || h.out[1]["jid"] != groupA ||
		h.out[1]["token"] != groupGrantA || len(h.pending) != 0 {
		t.Fatal(h.out)
	}
	h.selectGroup(groupB, groupGrantB, false, false, false)
	h.event(m)
	if len(h.out) != 2 {
		t.Fatal("pre-grant packet disclosed on later watch", h.out)
	}
}

func TestGroupFirstSelectionBounds(t *testing.T) {
	h := groupTest(t, true)
	// The room list is still loading. Keep a bounded window and report
	// loss once, without releasing any text or receipts.
	for i := range 129 {
		m := groupSample(groupB)
		if i == 0 || i == 1 {
			m = groupSample(groupA)
		}
		m.Info.ID = fmt.Sprintf("early-%d", i)
		h.event(m)
	}
	if len(h.pending) != 128 || len(h.out) != 1 || h.out[0]["state"] != "group-gap" ||
		h.pending[0].fields["id"] != "early-1" {
		t.Fatal("invalid preselection window", len(h.pending), h.out)
	}
	// Let the first selected message expire; neither the excluded room
	// nor the expired entry may surface on a future change of selection.
	h.pending[0].expires = time.Now().Add(-time.Second)
	h.selectGroup(groupA, groupGrantA, false, false, false)
	h.selectGroup(groupB, groupGrantB, false, false, false)
	if len(h.pending) != 0 || len(h.out) != 1 {
		t.Fatal("old content escaped its selection window", h.out)
	}

	h = groupTest(t, true)
	for _, id := range []string{groupA, groupB} {
		h.event(&events.Receipt{MessageSource: groupSample(id).Info.MessageSource, MessageIDs: []string{"msg-1"},
			Timestamp: time.Now(), Type: types.ReceiptTypeRead})
	}
	if len(h.out) != 0 || len(h.pending) != 2 {
		t.Fatal("receipt released before selection", h.out)
	}
	h.selectGroup(groupA, groupGrantA, false, false, false)
	h.selectGroup(groupB, groupGrantB, false, false, false)
	if len(h.pending) != 0 || len(h.out) != 1 || h.out[0]["state"] != "desktop-ack" ||
		h.out[0]["jid"] != groupA || h.out[0]["token"] != groupGrantA {
		t.Fatal("wrong preselection receipt", h.out)
	}
}

func TestGroupReceiptsAndSend(t *testing.T) {
	h := groupTest(t, true)
	h.selectGroup(groupA, groupGrantA, false, false, false)
	h.event(&events.Archive{JID: groupJID(groupA), Action: &waSyncAction.ArchiveChatAction{Archived: new(true)}})
	e := &events.Receipt{MessageSource: groupSample(groupA).Info.MessageSource, MessageIDs: []string{"msg-1"}, Timestamp: time.Now(), Type: types.ReceiptTypeRead}
	h.event(e)
	e.Sender, e.IsFromMe = phoneJID(groupSelf), true
	h.event(e) // No original author, cannot establish a self-read.
	e.MessageSender = phoneJID(groupMember)
	h.event(e)
	if len(h.out) != 2 || h.out[0]["ack"] != 3 || h.out[1]["state"] != "desktop-self-read" || h.out[1]["outgoing"] != false {
		t.Fatal(h.out)
	}
	quote := Object{"id": "msg-1", "outgoing": false, "sender": groupMember, "text": "原文"}
	cmd := Object{"action": "group-send", "connectionId": "socket", "jid": groupB, "token": groupGrantA,
		"id": strings.ToUpper(groupGrantB), "text": "回复", "quote": quote}
	msg := groupOutgoingText(cmd, groupSelf)
	if msg.GetExtendedTextMessage().GetContextInfo().GetParticipant() != phoneJID(groupMember).String() {
		t.Fatal("unverified quote")
	}
	quote["outgoing"] = true
	if groupOutgoingText(cmd, groupSelf) != nil {
		t.Fatal("invalid author accepted")
	}
	h.command(cmd)
	if h.out[2]["state"] != "group-send-error" || flag(h.out[2], "dispatched") {
		t.Fatal(h.out)
	}
	o := &groupOutgoing{watch: h.watches[groupA], jid: groupA, id: "msg-2", body: "合成回复", token: groupGrantA, cancel: context.CancelFunc(func() {})}
	h.sending = o
	h.selectGroup(groupA, groupGrantB, false, false, false)
	h.event(groupSubmission{job: o, ok: true, at: time.Now().Unix()})
	if h.out[3]["state"] != "group-send-error" || !flag(h.out[3], "dispatched") {
		t.Fatal(h.out)
	}
	o = &groupOutgoing{watch: h.watches[groupA], jid: groupA, id: "msg-3", body: "合成回复", token: groupGrantB, cancel: func() {}}
	h.sending = o
	done := groupSubmission{job: o, ok: true, at: time.Now().Unix()}
	h.event(done)
	h.event(done)
	if len(h.out) != 5 || h.out[4]["state"] != "group-text" || h.out[4]["token"] != groupGrantB ||
		!flag(h.out[4], "submitted") || h.out[4]["body"] != o.body || h.out[4]["author"] != "我" {
		t.Fatal(h.out)
	}
}

func TestGroupMonitorPermissions(t *testing.T) {
	h := groupTest(t, false)
	// No connected client. Every command below must be rejected before dispatch.
	h.s.client = &whatsmeow.Client{}
	cmd := Object{"action": "monitor-action", "connectionId": "socket", "jid": groupA, "operation": "admins",
		"id": strings.ToUpper(groupGrantB), "text": ""}
	h.command(cmd)
	h.s.cfg.MonitorActions = true
	cmd["jid"] = "10000000@g.us"
	h.command(cmd)
	cmd["jid"], cmd["operation"] = groupA, "leave"
	h.command(cmd)
	cmd["operation"], cmd["text"] = "all", "unexpected"
	h.command(cmd)
	if len(h.out) != 4 || h.sending != nil {
		t.Fatal(h.out)
	}
	for _, row := range h.out {
		if row["state"] != "monitor-result" || row["dispatched"] != false {
			t.Fatal(row)
		}
	}
	o := &groupOutgoing{monitor: true, jid: groupA, op: "admins", id: "msg-4", cancel: func() {}}
	h.sending = o
	h.event(groupSubmission{job: o, ok: true})
	if len(h.out) != 5 || !flag(h.out[4], "ok") || h.out[4]["operation"] != "admins" || h.out[4]["jid"] != groupA {
		t.Fatal(h.out)
	}
}

func TestGroupArchiveBurst(t *testing.T) {
	h := groupTest(t, true)
	h.selectGroup(groupA, groupGrantA, false, false, false)
	h.event(&events.AppStateSyncError{Name: appstate.WAPatchRegularLow})
	for i := 0; i < 150; i++ {
		m := groupSample(groupA)
		m.Info.ID = fmt.Sprintf("MSG%04d", i)
		h.event(m)
	}
	if len(h.out) != 150 || len(h.pending) != 0 {
		t.Fatal("delivery stalled on app-state sync", len(h.out), len(h.pending))
	}
	h.event(&events.AppStateSyncComplete{Name: appstate.WAPatchRegularLow})
	n := 0
	for _, row := range h.out {
		if row["state"] == "group-text" {
			if row["id"] != fmt.Sprintf("MSG%04d", n) || row["token"] != groupGrantA {
				t.Fatalf("wrong delivery at %d", n)
			}
			n++
		}
	}
	if n != 150 {
		t.Fatalf("delivered %d", n)
	}
}
