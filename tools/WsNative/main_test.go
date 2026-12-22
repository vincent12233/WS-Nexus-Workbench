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
