package main

import (
	"fmt"
	"testing"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waSyncAction"
	"go.mau.fi/whatsmeow/types/events"
)

func TestSealedGroupDelivery(t *testing.T) {
	t.Chdir(t.TempDir())
	db, err := openStore(t.Context(), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if stale, err := prepareQueue(t.Context(), db.db); stale || err != nil {
		t.Fatal(stale, err)
	}
	socket := func(id, token, scope string) *groupHarness {
		h := groupTest(t, true)
		h.s.queueDB = db.db
		h.s.id = id
		h.event(&events.Archive{JID: groupJID(groupA), Action: &waSyncAction.ArchiveChatAction{Archived: new(true)}})
		h.command(Object{"action": "watch-groups", "connectionId": id, "groups": []any{Object{"jid": groupA, "token": token, "queueId": scope}}})
		return h
	}
	count := func(n int) {
		t.Helper()
		var got int
		if err := db.db.QueryRow("SELECT COUNT(*) FROM nexus_queue").Scan(&got); err != nil || got != n {
			t.Fatal(got, n, err)
		}
	}
	a := socket("first", groupGrantA, groupGrantA)
	for i := 0; i < 150; i++ {
		event := groupSample(groupA)
		event.Info.ID = fmt.Sprintf("msg-%d", i)
		a.event(event)
	}
	a.event(groupSample(groupB))
	count(150)
	if len(a.out) != 150 {
		t.Fatal("stalled live delivery", len(a.out))
	}
	b := socket("next", groupGrantB, groupGrantA)
	b.replay()
	if len(b.out) != 150 {
		t.Fatal(len(b.out))
	}
	var ids []any
	for i, p := range b.out {
		if p["id"] != fmt.Sprintf("msg-%d", i) || p["token"] != groupGrantB || p["jid"] != groupA || p["body"] != "合成文字" ||
			a.out[i]["id"] != p["id"] || a.out[i]["token"] != groupGrantA || a.out[i]["receipt"] != p["receipt"] {
			t.Fatal(i)
		}
		ids = append(ids, p["receipt"])
	}
	ack := func(connection string, receipts []any) {
		b.command(Object{"action": "group-committed", "connectionId": connection, "ids": receipts})
	}
	ack("first", ids)
	count(150)
	ack("next", append(ids[:1:1], "invalid"))
	count(150)
	ack("next", ids[:149])
	count(1)
	c := socket("third", groupGrantA, groupGrantA)
	if len(c.out) != 1 || c.out[0]["receipt"] != ids[149] {
		t.Fatal("replayed committed row")
	}
	c.command(Object{"action": "group-committed", "connectionId": "third", "ids": ids[149:]})
	count(0)
	c.event(groupSample(groupA))
	count(1)
	d := socket("different-grant", groupGrantB, groupGrantB)
	count(0)
	if len(d.out) != 0 {
		t.Fatal("replayed to a different grant")
	}
	d.event(groupSample(groupA))
	count(1)
	d.command(Object{"action": "watch-groups", "connectionId": "different-grant", "groups": []any{}})
	count(0)
	e := socket("last", groupGrantA, groupGrantA)
	e.s.client = &whatsmeow.Client{} // Settings are temporarily unavailable.
	e.event(groupSample(groupA))
	count(1)
	if len(e.out) != 1 || e.out[0]["state"] != "group-text" || e.issued == 0 {
		t.Fatal("queued message waited for chat settings")
	}
	// On reconnect the old sealed row must arrive before live messages
	// that were waiting for the first explicit selection.
	f := groupTest(t, true)
	f.s.queueDB = db.db
	m := groupSample(groupA)
	m.Info.ID = "new"
	f.event(m)
	f.event(groupSample(groupB))
	count(1)
	f.command(Object{"action": "watch-groups", "connectionId": "socket", "groups": []any{
		Object{"jid": groupA, "token": groupGrantB, "queueId": groupGrantA},
	}})
	count(2)
	if len(f.out) != 2 || f.out[0]["receipt"] != e.out[0]["receipt"] || f.out[1]["id"] != "new" ||
		f.out[0]["token"] != groupGrantB || f.out[1]["token"] != groupGrantB {
		t.Fatal("lost or reordered delivery during reconnect", f.out)
	}
	if stale, err := prepareQueue(t.Context(), db.db); !stale || err != nil {
		t.Fatal(stale, err)
	}
	count(0)
}
