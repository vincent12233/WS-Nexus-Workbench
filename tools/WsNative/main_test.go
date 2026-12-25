package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waAdv"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

func TestEncryptedPairingAndIsolation(t *testing.T) {
	t.Chdir(t.TempDir())
	key := make([]byte, 32)
	rand.Read(key)
	ctx := t.Context()
	c, err := openStore(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	device := c.NewDevice()
	me := phoneJID("+12025550120")
	device.ID = &me
	device.Account = &waAdv.ADVSignedDeviceIdentity{
		Details: []byte("WS-Nexus-synthetic-only"), AccountSignature: make([]byte, 64), AccountSignatureKey: make([]byte, 32), DeviceSignature: make([]byte, 64),
	}
	if err := device.Save(ctx); err != nil {
		t.Fatal(err)
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("whatsmeow.sealed")
	if err != nil || len(data) < 4096 || bytes.Contains(data, []byte("SQLite format")) || bytes.Contains(data, []byte(me.User)) || bytes.Contains(data, device.Account.Details) {
		t.Fatal("unexpected pairing storage")
	}
	other := make([]byte, 32)
	rand.Read(other)
	if wrong, e := openStore(ctx, other); e == nil {
		wrong.Close()
		t.Fatal("unrelated workspace accepted")
	}
	c, err = openStore(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	devices, err := c.GetAllDevices(ctx)
	if err != nil || len(devices) != 1 || devices[0].GetJID() != me {
		t.Fatal("could not restore own pairing", err)
	}
	peer := phoneJID("+12025550121")
	lid := types.NewJID("8550000000001", types.HiddenUserServer)
	s := session{ctx: ctx, me: "+" + me.User, client: whatsmeow.NewClient(devices[0], nil)}
	if s.phone(lid, types.EmptyJID) != "" {
		t.Fatal("guessed a number from LID")
	}
	if err = c.LIDMap.PutLIDMapping(ctx, lid, peer); err != nil {
		t.Fatal(err)
	}
	if s.phone(lid, types.EmptyJID) != "+"+peer.User || s.phone(lid, me) != "" || s.phone(lid, phoneJID("+12025550122")) != "" {
		t.Fatal("ambiguous mapping was accepted or valid mapping lost")
	}
}

func TestOutputBoundToConnection(t *testing.T) {
	var buf bytes.Buffer
	ctx, stop := context.WithCancel(t.Context())
	out := output{w: &buf, cancel: stop}
	cfg := config{Me: "+12025550120"}
	q := make(chan packet, 1)
	s := out.online(ctx, nil, cfg, q)
	if _, err := uuid.Parse(s.id); err != nil {
		t.Fatal(err)
	}
	s.emit("test", Object{"connectionId": "other", "sourceIdentity": "other"})
	stop()
	s.emit("stale", nil)
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 2 {
		t.Fatal("unexpected late packet")
	}
	for _, line := range lines {
		var obj Object
		if !strings.HasPrefix(line, "WSN1 ") || json.Unmarshal([]byte(line[5:]), &obj) != nil || text(obj, "connectionId") != s.id || len(text(obj, "sourceIdentity")) != 64 || strings.Contains(line, cfg.Me) {
			t.Fatal("missing session identity")
		}
	}
}

func TestNoImplicitConnection(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, cfg := range []config{{}, {Me: "+12025550120", Key: make([]byte, 32), DesktopGroups: true, DesktopPrivate: true},
		{Me: "+12025550120", Key: make([]byte, 32), DesktopGroups: true, RequestHistory: true}} {
		raw, _ := json.Marshal(cfg)
		var b bytes.Buffer
		run(bytes.NewReader(raw), &b)
		if !strings.Contains(b.String(), "session-error") {
			t.Fatal("invalid configuration reached transport")
		}
	}
	if _, err := os.Stat("whatsmeow.sealed"); !os.IsNotExist(err) {
		t.Fatal("unapproved pairing store created")
	}
}

func TestStdinCloseStopsWorker(t *testing.T) {
	t.Chdir(t.TempDir())
	cfg := config{Me: "+12025550120", Key: make([]byte, 32), DesktopPrivate: true}
	raw, _ := json.Marshal(cfg)
	stopped := make(chan bool)
	go func() {
		var b bytes.Buffer
		run(bytes.NewReader(raw), &b)
		stopped <- true
	}()
	select {
	case <-stopped:
	case <-time.After(4 * time.Second):
		t.Fatal("worker outlived the host")
	}
}

// The SDK adds two seconds per failed attempt without a limit. After a night
// offline the next attempt would be minutes away when the network is back.
func TestLongOutageKeepsRetryingSoon(t *testing.T) {
	c := new(whatsmeow.Client)
	keepRetrying(c)
	for _, failures := range []int{1, 10, 500} {
		c.AutoReconnectErrors = failures
		if c.AutoReconnectHook == nil || !c.AutoReconnectHook(nil) {
			t.Fatal("gave up on a linked session")
		}
		if want := min(failures, 15); c.AutoReconnectErrors != want {
			t.Fatalf("%d failures wait for %d steps", failures, c.AutoReconnectErrors)
		}
	}
}

func TestSilentConnectionIsReplaced(t *testing.T) {
	now := time.Now()
	for _, c := range []struct {
		errors int
		silent time.Duration
		want   bool
	}{{1, 35 * time.Second, false}, {2, 75 * time.Second, false}, {3, 110 * time.Second, true},
		{1, 8 * time.Hour, true}} { // The computer slept. The old connection cannot be alive.
		if stalled(&events.KeepAliveTimeout{ErrorCount: c.errors, LastSuccess: now.Add(-c.silent)}, now) != c.want {
			t.Fatal(c)
		}
	}
}

// The desktop may start this process again after "failed", but not after a final answer.
func TestFinalAnswersAreNamed(t *testing.T) {
	for want, event := range map[string]events.PermanentDisconnect{
		"revoked": &events.LoggedOut{}, "replaced": &events.StreamReplaced{},
		"banned": &events.TemporaryBan{}, "outdated": &events.ClientOutdated{},
		"failed": &events.ConnectFailure{Reason: events.ConnectFailureGeneric},
	} {
		if got := ending(event); got != want {
			t.Fatalf("%T: %s", event, got)
		}
	}
}
