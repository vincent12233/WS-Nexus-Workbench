// WS Nexus's second linked-device engine. One process, one local pairing,
// redirected stdin/stdout only. No listening socket, HTTP service or API keys.
package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"sync"
	"time"

	"github.com/google/uuid"
	_ "github.com/ncruces/go-sqlite3/driver"
	_ "github.com/ncruces/go-sqlite3/vfs/adiantum"
	"github.com/skip2/go-qrcode"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCompanionReg"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

type Object = map[string]any
type config struct {
	Key                                                                      []byte
	Me                                                                       string
	DesktopPrivate, DesktopGroups, GroupChat, MonitorActions, RequestHistory bool
	PrivateHistoryWindow                                                     int
}

type session struct {
	queueDB *sql.DB
	ctx     context.Context
	client  *whatsmeow.Client
	cfg     config
	me, id  string
	emit    func(string, Object)
	enqueue func(any)
}

// A reconnect revokes all pending operations and outstanding page grants.
type connection struct{ cancel context.CancelFunc }

func (c *connection) close() {
	if c.cancel != nil {
		c.cancel()
		c.cancel = nil
	}
}
func (c *connection) begin(parent context.Context) context.Context {
	c.close()
	ctx, cancel := context.WithCancel(parent)
	c.cancel = cancel
	return ctx
}

type receiver interface {
	event(any)
	command(Object) bool
}

func text(o Object, k string) string { v, _ := o[k].(string); return v }
func flag(o Object, k string) bool   { v, _ := o[k].(bool); return v }

var fullNumber = regexp.MustCompile("^[+][1-9][0-9]{6,14}$")

func phoneJID(phone string) types.JID {
	if !fullNumber.MatchString(phone) {
		return types.EmptyJID
	}
	return types.NewJID(phone[1:], types.DefaultUserServer)
}
func (s *session) self(jid types.JID) bool {
	if jid.IsEmpty() {
		return false
	}
	if jid.Server == types.DefaultUserServer {
		return jid.ToNonAD() == phoneJID(s.me)
	}
	return jid.Server == types.HiddenUserServer && s.client != nil && s.client.Store != nil &&
		jid.ToNonAD() == s.client.Store.GetLID().ToNonAD()
}

// Never treat LID digits as a phone number. A phone supplied on the same
// envelope is evidence only when it does not conflict with stored mappings.
func (s *session) phone(jid, alt types.JID) string {
	if jid.IsEmpty() {
		return ""
	}
	var pn, lid types.JID
	for _, j := range []types.JID{jid.ToNonAD(), alt.ToNonAD()} {
		if j.IsEmpty() {
			continue
		}
		switch j.Server {
		case types.DefaultUserServer:
			if !fullNumber.MatchString("+"+j.User) || (!pn.IsEmpty() && pn != j) {
				return ""
			}
			pn = j
		case types.HiddenUserServer:
			if j.User == "" || (!lid.IsEmpty() && lid != j) {
				return ""
			}
			lid = j
		default:
			return ""
		}
	}
	if !lid.IsEmpty() {
		if s.self(lid) {
			if !pn.IsEmpty() && !s.self(pn) {
				return ""
			}
			return s.me
		}
		if s.client != nil && s.client.Store != nil && s.client.Store.LIDs != nil {
			ctx := s.ctx
			if ctx == nil {
				ctx = context.Background()
			}
			db := s.client.Store.LIDs
			forward, err := db.GetPNForLID(ctx, lid)
			if err != nil {
				return ""
			}
			if !forward.IsEmpty() {
				if !pn.IsEmpty() && pn != forward.ToNonAD() {
					return ""
				}
				pn = forward.ToNonAD()
			}
			if pn.IsEmpty() || pn.Server != types.DefaultUserServer {
				return ""
			}
			reverse, err := db.GetLIDForPN(ctx, pn)
			if err != nil || (!reverse.IsEmpty() && reverse.ToNonAD() != lid) || (reverse.IsEmpty() && forward.IsEmpty() && alt.IsEmpty()) {
				return ""
			}
		}
		if s.self(pn) {
			return ""
		}
	}
	if !fullNumber.MatchString("+" + pn.User) {
		return ""
	}
	return "+" + pn.User
}

const pairedFile = "whatsmeow.paired"

// The SDK waits two seconds longer after every failed attempt, without a limit.
// Stay at half a minute, so that a linked session is back soon after an outage.
func keepRetrying(c *whatsmeow.Client) {
	c.AutoReconnectHook = func(error) bool {
		c.AutoReconnectErrors = min(c.AutoReconnectErrors, 15)
		return true
	}
}

// Compare the time of day, which goes on while the computer sleeps.
func stalled(v *events.KeepAliveTimeout, now time.Time) bool {
	return v.ErrorCount >= 3 || now.Round(0).Sub(v.LastSuccess.Round(0)) > 2*time.Minute
}

// Only "failed" may be temporary. The desktop does not retry the others.
func ending(event events.PermanentDisconnect) string {
	switch event.(type) {
	case *events.LoggedOut:
		return "revoked"
	case *events.StreamReplaced:
		return "replaced"
	case *events.TemporaryBan:
		return "banned"
	case *events.ClientOutdated:
		return "outdated"
	}
	return "failed"
}

type deviceStore struct {
	*sqlstore.Container
	db *sql.DB
}

func openStore(ctx context.Context, key []byte) (*deviceStore, error) {
	if len(key) != 32 {
		return nil, errors.New("invalid key length")
	}
	// The host supplies an independently derived key over the pipe. SQLite
	// journals and temporary pages also go through the encrypted VFS.
	db, err := sql.Open("sqlite3", "file:whatsmeow.sealed?vfs=adiantum&hexkey="+hex.EncodeToString(key)+
		"&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=temp_store(memory)&_pragma=secure_delete(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	c := sqlstore.NewWithDB(db, "sqlite3", nil)
	if err = c.Upgrade(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return &deviceStore{c, db}, nil
}

type packet struct {
	source *session
	value  any
}
type output struct {
	mu     sync.Mutex
	w      io.Writer
	cancel context.CancelFunc
}

func (o *output) send(kind string, fields Object) {
	if fields == nil {
		fields = Object{}
	}
	fields["state"] = kind
	data, err := json.Marshal(fields)
	if err != nil || len(data) > 12*1024*1024-6 {
		o.cancel()
		return
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if _, err = fmt.Fprintf(o.w, "WSN1 %s\n", data); err != nil {
		o.cancel()
	}
}
func (o *output) online(ctx context.Context, c *whatsmeow.Client, cfg config, queue chan<- packet) *session {
	s := &session{ctx: ctx, client: c, cfg: cfg, me: cfg.Me, id: uuid.NewString()}
	id := fmt.Sprintf("%x", sha256.Sum256([]byte("WSNexus/inbox/1/"+s.me[1:])))
	s.emit = func(kind string, fields Object) {
		if ctx.Err() != nil {
			return
		}
		payload := make(Object, len(fields)+2)
		for k, v := range fields {
			payload[k] = v
		}
		payload["sourceIdentity"] = id
		payload["connectionId"] = s.id
		o.send(kind, payload)
	}
	s.enqueue = func(v any) {
		select {
		case queue <- packet{s, v}:
		case <-ctx.Done():
		}
	}
	s.emit("online", nil)
	return s
}

func run(input io.Reader, writer io.Writer) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := output{w: writer, cancel: cancel}
	fail := func(kind string) { out.send(kind, nil) }
	in := bufio.NewScanner(input)
	in.Buffer(make([]byte, 4096), 12*1024*1024)
	var cfg config
	if !in.Scan() || json.Unmarshal(in.Bytes(), &cfg) != nil || len(cfg.Key) != 32 ||
		!fullNumber.MatchString(cfg.Me) || cfg.DesktopPrivate == cfg.DesktopGroups ||
		cfg.GroupChat && cfg.MonitorActions || cfg.DesktopPrivate && (cfg.GroupChat || cfg.MonitorActions) ||
		cfg.RequestHistory && !cfg.DesktopPrivate {
		fail("session-error")
		return
	}
	clear(in.Bytes())
	commands := make(chan Object, 8)
	go func() {
		defer cancel() // the host owns this process, including during QR login
		for in.Scan() {
			var cmd Object
			if json.Unmarshal(in.Bytes(), &cmd) != nil {
				return
			}
			select {
			case commands <- cmd:
			case <-ctx.Done():
				return
			}
		}
	}()
	container, err := openStore(ctx, cfg.Key)
	clear(cfg.Key)
	cfg.Key = nil
	if err != nil {
		fail("store-error")
		return
	}
	defer container.Close()
	devices, err := container.GetAllDevices(ctx)
	if err != nil || len(devices) > 1 {
		fail("store-error")
		return
	}
	var device *store.Device
	if len(devices) == 0 {
		if _, e := os.Stat(pairedFile); !errors.Is(e, os.ErrNotExist) {
			fail("store-error")
			return
		}
		device = container.NewDevice()
	} else {
		device = devices[0]
		if device.GetJID().ToNonAD() != phoneJID(cfg.Me) || cfg.RequestHistory {
			fail("identity-mismatch")
			return
		}
	}
	var abandoned bool
	if cfg.GroupChat {
		abandoned, err = prepareQueue(ctx, container.db)
		if err != nil {
			fail("store-error")
			return
		}
	}
	store.DeviceProps.PlatformType = waCompanionReg.DeviceProps_DESKTOP.Enum()
	store.DeviceProps.RequireFullSync = &cfg.RequestHistory
	c := whatsmeow.NewClient(device, nil)
	c.ManualHistorySyncDownload = true
	c.SynchronousAck = true
	c.EmitAppStateEventsOnFullSync = cfg.DesktopPrivate
	c.InitialAutoReconnect = device.ID != nil
	keepRetrying(c)
	c.PrePairCallback = func(j types.JID, _, _ string) bool {
		if j.ToNonAD() == phoneJID(cfg.Me) {
			return true
		}
		fail("identity-mismatch")
		cancel()
		return false
	}
	defer c.Disconnect()
	defer cancel() // release blocked event callbacks before disconnecting
	queue := make(chan packet, 64)
	c.AddEventHandlerWithSuccessStatus(func(evt any) bool {
		select {
		case queue <- packet{nil, evt}:
			return true
		case <-ctx.Done():
			return false
		}
	})
	var codes <-chan whatsmeow.QRChannelItem
	if device.ID == nil {
		codes, err = c.GetQRChannel(ctx)
		if err != nil {
			fail("session-error")
			return
		}
	}
	fail("connecting")
	if err = c.ConnectContext(ctx); err != nil {
		fail("offline")
		return
	}
	var active *session
	var r receiver
	var socket connection
	defer socket.close()
	for {
		select {
		case <-ctx.Done():
			return
		case item, ok := <-codes:
			if !ok {
				codes = nil
				continue
			}
			if active != nil {
				continue
			}
			switch item.Event {
			case whatsmeow.QRChannelEventCode:
				png, err := qrcode.Encode(item.Code, qrcode.Medium, 320)
				if err != nil {
					fail("failed")
					return
				}
				out.send("qr", Object{"image": png})
			case "success":
				fail("paired")
			default:
				fail("failed")
				return
			}
		case cmd := <-commands:
			if active == nil {
				continue
			}
			if id := text(cmd, "connectionId"); id != "" && id != active.id {
				continue
			}
			r.command(cmd)
		case p := <-queue:
			if p.source != nil && p.source != active {
				continue
			}
			switch v := p.value.(type) {
			case *events.Connected:
				if device.GetJID().ToNonAD() != phoneJID(cfg.Me) {
					fail("identity-mismatch")
					return
				}
				if err := os.WriteFile(pairedFile, []byte("1"), 0600); err != nil {
					fail("store-error")
					return
				}
				next := socket.begin(ctx)
				active = out.online(next, c, cfg, queue)
				if cfg.GroupChat {
					active.queueDB = container.db
					if abandoned {
						active.emit("group-gap", Object{})
						abandoned = false
					}
				}
				if cfg.DesktopPrivate {
					r = newPrivate(active)
				} else {
					r = newGroups(active)
				}
			case events.PermanentDisconnect:
				kind := ending(v)
				if kind == "revoked" {
					os.Remove(pairedFile)
				}
				fail(kind)
				return
			case *events.Disconnected:
				socket.close()
				active = nil
				r = nil
				fail("reconnecting")
			case *events.KeepAliveTimeout:
				if active != nil && stalled(v, time.Now()) {
					c.ResetConnection()
				}
			default:
				if active != nil {
					r.event(v)
				}
			}
		}
	}
}
func main() {
	defer func() {
		if recover() != nil {
			fmt.Println("WSN1 {\"state\":\"failed\"}")
		}
	}()
	run(os.Stdin, os.Stdout)
}
