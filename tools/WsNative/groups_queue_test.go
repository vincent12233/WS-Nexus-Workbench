package main

import (
	"fmt"
	"testing"

	"go.mau.fi/whatsmeow"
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
	socket := func(id, token, scope string, ready bool) *groupHarness {
		h := groupTest(t, true)
		h.s.queueDB = db.db
		h.s.id = id
		h.archiveReady = ready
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
	a := socket("first", groupGrantA, groupGrantA, false)
	for i := 0; i < 150; i++ {
		event := groupSample(groupA)
		event.Info.ID = fmt.Sprintf("msg-%d", i)
		a.event(event)
	}
	a.event(groupSample(groupB))
	count(150)
	if len(a.out) != 1 || a.out[0]["state"] != "archive-wait" {
		t.Fatal("early delivery")
	}
	b := socket("next", groupGrantB, groupGrantA, true)
	b.flush()
	if len(b.out) != 150 {
		t.Fatal(len(b.out))
	}
	var ids []any
	for i, p := range b.out {
		if p["id"] != fmt.Sprintf("msg-%d", i) || p["token"] != groupGrantB || p["jid"] != groupA || p["body"] != "合成文字" {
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
	c := socket("third", groupGrantA, groupGrantA, true)
	if len(c.out) != 1 || c.out[0]["receipt"] != ids[149] {
		t.Fatal("replayed committed row")
	}
	c.command(Object{"action": "group-committed", "connectionId": "third", "ids": ids[149:]})
	count(0)
	c.event(groupSample(groupA))
	count(1)
	d := socket("different-grant", groupGrantB, groupGrantB, true)
	count(0)
	if len(d.out) != 0 {
		t.Fatal("replayed to a different grant")
	}
	d.event(groupSample(groupA))
	count(1)
	d.command(Object{"action": "watch-groups", "connectionId": "different-grant", "groups": []any{}})
	count(0)
	e := socket("last", groupGrantA, groupGrantA, false)
	e.event(groupSample(groupA))
	e.s.client = &whatsmeow.Client{} // Settings are temporarily unavailable.
	e.archiveDone(groupArchive{true})
	count(1)
	if e.archiveReady || e.issued != 0 {
		t.Fatal("mistook failed lookup for an archived message")
	}
	e.s.client = nil
	e.out = nil
	e.archive[groupA] = groupArchiveState{archived: true}
	e.archiveDone(groupArchive{true})
	count(0)
	if len(e.out) != 1 || e.out[0]["state"] != "archive-ready" {
		t.Fatal("archived row released")
	}
	e.archive[groupA] = groupArchiveState{}
	e.event(groupSample(groupA))
	if stale, err := prepareQueue(t.Context(), db.db); !stale || err != nil {
		t.Fatal(stale, err)
	}
	count(0)
}
