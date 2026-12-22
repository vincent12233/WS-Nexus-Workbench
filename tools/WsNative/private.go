package main

import (
	"context"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"github.com/google/uuid"
	"go.mau.fi/whatsmeow/appstate"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

var privateLID = regexp.MustCompile(`^[0-9]{1,22}$`)
var privateCommandID = regexp.MustCompile(`^[0-9A-F]{32}$`)

func privateID(id string) bool {
	return id != "" && len(id) <= 160 && strings.IndexFunc(id, func(r rune) bool { return r == '@' || unicode.IsControl(r) || unicode.IsSpace(r) }) < 0
}
func privateBody(body string) bool {
	return len(body) <= 64000 && strings.TrimSpace(body) != "" && !strings.ContainsRune(body, 0) && len(utf16.Encode([]rune(body))) <= 16000
}
func privateStamp(at int64) bool {
	return at >= 1230768000 && at <= time.Now().Unix()+86400
}
func privateUser(j types.JID) bool {
	return j.Server == types.DefaultUserServer && fullNumber.MatchString("+"+j.User) || j.Server == types.HiddenUserServer && privateLID.MatchString(j.User)
}

type privateArch struct {
	archived bool
	after    int64
}
type privateArchiveResult struct{ ok bool }
type privateArchiveRetry struct{}
type privateExpiry struct{ generation uint64 }

// This state is owned by the connection's serial consumer. Network completions
// go back through enqueue; no goroutine reuses an authorization on a new socket.
type privateReceiver struct {
	s                                             *session
	ctx                                           context.Context
	grant                                         context.Context
	revoke                                        context.CancelFunc
	generation                                    uint64
	all, follow, includeArchived, ready, fetching bool
	single, refresh                               string
	known                                         map[string]bool
	archive                                       map[types.JID]privateArch
	aliases                                       map[types.JID]string
	disputed                                      map[types.JID]bool
	pending                                       []*events.Message
	delayed                                       bool
	history                                       privateHistory
	actions                                       privateActions
}

func newPrivate(s *session) *privateReceiver {
	ctx := s.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	return &privateReceiver{s: s, ctx: ctx, archive: make(map[types.JID]privateArch), aliases: make(map[types.JID]string), disputed: make(map[types.JID]bool)}
}
func (p *privateReceiver) includes(phone string) bool {
	return p.ctx.Err() == nil && p.grant != nil && p.grant.Err() == nil && fullNumber.MatchString(phone) && phone != p.s.me && (p.all || p.known[phone] || phone == p.single)
}
func (p *privateReceiver) clear() {
	if p.revoke != nil {
		p.revoke()
	}
	p.generation++
	p.grant = nil
	p.single, p.refresh = "", ""
	p.known = nil
	p.all, p.follow, p.includeArchived = false, false, false
	p.pending = nil
	p.delayed = false
	p.actions = privateActions{}
	p.history = privateHistory{}
}
func (p *privateReceiver) configure(cmd Object, single bool) {
	_, hasKnown := cmd["known"]
	all := !single && !hasKnown && flag(cmd, "directory") && flag(cmd, "discover")
	include, ok := cmd["includeArchived"].(bool)
	// An "add" preceding a send has no includeArchived field and is never a grant.
	if !ok || p.s.cfg.RequestHistory && (!all || !include) {
		p.clear()
		return
	}
	var known map[string]bool
	var phone string
	switch {
	case single:
		phone = text(cmd, "phone")
		if !fullNumber.MatchString(phone) || phone == p.s.me {
			p.clear()
			return
		}
	case all:
	case hasKnown && !flag(cmd, "directory") && !flag(cmd, "discover"):
		list, valid := cmd["known"].([]any)
		if !valid || len(list) > 10000 {
			p.clear()
			return
		}
		known = make(map[string]bool, len(list))
		for _, value := range list {
			n, ok := value.(string)
			if !ok || !fullNumber.MatchString(n) {
				p.clear()
				return
			}
			if n != p.s.me {
				known[n] = true
			}
		}
		if p.known != nil {
			// A roster update cannot expand a grant into archive or history access.
			p.known = known
			if p.includeArchived && !include {
				p.includeArchived = false
				p.archiveStatus()
			}
			p.follow = p.follow && flag(cmd, "followCustomers")
			if text(cmd, "request") == p.refresh {
				p.refresh = ""
			}
			p.resumePending()
			return
		}
	default:
		p.clear()
		return
	}
	if p.grant != nil {
		p.clear()
	}
	p.grant, p.revoke = context.WithCancel(p.ctx)
	p.all, p.single, p.known, p.includeArchived = all, phone, known, include
	p.follow = known != nil && flag(cmd, "followCustomers")
	p.archiveStatus()
	p.checkArchive()
	p.resumePending()
	if all {
		p.startHistory(cmd)
	}
}

func (p *privateReceiver) archiveStatus() {
	if p.grant == nil {
		return
	}
	switch {
	case p.ready:
		p.s.emit("archive-ready", Object{})
	case p.includeArchived:
		p.s.emit("archive-limited", Object{})
	default:
		p.s.emit("archive-wait", Object{})
	}
}
func (p *privateReceiver) checkArchive() {
	if p.fetching || p.ready || p.s.client == nil || p.grant == nil {
		return
	}
	p.fetching = true
	s := p.s
	go func() {
		ctx, cancel := context.WithTimeout(p.ctx, 20*time.Second)
		defer cancel()
		err := s.client.FetchAppState(ctx, appstate.WAPatchRegularLow, false, false)
		s.enqueue(privateArchiveResult{err == nil})
	}()
}
func (p *privateReceiver) archiveReady(ok bool) {
	if p.ready == ok {
		return
	}
	p.ready = ok
	p.archiveStatus()
	if ok {
		p.resumePending()
		p.drainHistory()
		if p.history.waiting {
			p.history.waiting = false
			p.requestHistory(true)
		}
	}
}

// Check both forms of the address. An unknown snapshot is usable only with
// explicit consent covering archived AND ordinary private conversations.
func (p *privateReceiver) permission(phone string, jid, alt types.JID, at int64) (archived, ok bool) {
	if !p.includes(phone) || !p.ready && !p.includeArchived {
		return false, false
	}
	pn := phoneJID(phone)
	lid := types.EmptyJID
	for _, j := range []types.JID{jid, alt} {
		if j.IsEmpty() {
			continue
		}
		j = j.ToNonAD()
		if !privateUser(j) || p.disputed[j] || p.s.self(j) {
			return false, false
		}
		if j.Server == types.HiddenUserServer {
			lid = j
		} else if j != pn {
			return false, false
		}
	}
	client := p.s.client
	if client != nil {
		mapped, err := client.Store.LIDs.GetLIDForPN(p.ctx, pn)
		if err != nil {
			return false, false
		}
		if !mapped.IsEmpty() {
			mapped = mapped.ToNonAD()
			if !lid.IsEmpty() && lid != mapped || p.disputed[mapped] || p.s.self(mapped) {
				return false, false
			}
			lid = mapped
		}
	}
	if !lid.IsEmpty() && (p.disputed[lid] || p.aliases[lid] != "" && p.aliases[lid] != phone) {
		return false, false
	}
	for _, j := range []types.JID{pn, lid} {
		if j.IsEmpty() {
			continue
		}
		state := p.archive[j]
		if state.after > 0 && at > 0 && at <= state.after {
			return false, false
		}
		if state.archived {
			archived = true
		}
		if client != nil {
			setting, err := client.Store.ChatSettings.GetChatSettings(p.ctx, j)
			if err != nil {
				return false, false
			}
			if setting.Archived {
				archived = true
			}
		}
	}
	if archived && (!p.ready || !p.includeArchived) {
		return true, false
	}
	return archived, true
}

func (p *privateReceiver) command(cmd Object) bool {
	action := text(cmd, "action")
	switch action {
	case "media-setting", "media-fetch":
		return true // this engine only handles text
	case "sync-settings", "add", "customer-checked", "desktop-retry-sync", "desktop-history-drained",
		"send", "media-send", "desktop-read", "desktop-cancel-read", "desktop-change", "desktop-react":
	default:
		return false
	}
	if text(cmd, "connectionId") != p.s.id || p.ctx.Err() != nil {
		return true
	}
	switch action {
	case "sync-settings":
		p.configure(cmd, false)
	case "add":
		if _, grant := cmd["includeArchived"]; grant {
			p.configure(cmd, true)
		}
	case "customer-checked":
		if p.refresh != "" && text(cmd, "request") == p.refresh {
			p.refresh = ""
			p.resumePending()
		}
	case "desktop-history-drained":
		if p.history.outstanding > 0 {
			p.history.outstanding--
			p.drainHistory()
		}
	case "desktop-retry-sync":
		if p.all {
			p.requestHistory(false)
		}
	default:
		p.action(cmd)
	}
	return true
}
func (p *privateReceiver) event(ev any) {
	if p.ctx.Err() != nil {
		return
	}
	switch e := ev.(type) {
	case *events.Message:
		if p.historyControl(e) {
			return
		}
		p.receive(e, true)
	case *events.HistorySync:
		if p.all {
			p.historyPage(e)
		}
	case *events.Receipt:
		p.receipt(e)
	case *events.Archive:
		if !privateUser(e.JID) || e.Action == nil {
			return
		}
		j := e.JID.ToNonAD()
		state := p.archive[j]
		if state.archived && !e.Action.GetArchived() && !e.FromFullSync {
			state.after = e.Timestamp.Unix()
		}
		state.archived = e.Action.GetArchived()
		p.archive[j] = state
	case privateArchiveResult:
		p.fetching = false
		if e.ok {
			p.archiveReady(true)
		} else if !p.ready {
			p.later(p.ctx, 30*time.Second, privateArchiveRetry{})
		}
	case privateArchiveRetry:
		p.checkArchive()
	case *events.AppStateSyncComplete:
		if e.Name == appstate.WAPatchRegularLow {
			p.archiveReady(true)
		}
	case *events.AppStateSyncError:
		if e.Name == appstate.WAPatchRegularLow {
			p.archiveReady(false)
			p.checkArchive()
		}
	case privateExpiry:
		if e.generation == p.generation {
			p.resumePending()
			p.delayed = false
			if len(p.pending) > 0 && p.all {
				p.gap(false)
			}
			p.pending = nil
			p.refresh = ""
		}
	case privateActionResult:
		p.actionResult(e)
	default:
		p.historyEvent(ev)
	}
}

func (p *privateReceiver) later(ctx context.Context, delay time.Duration, ev any) {
	timer := time.NewTimer(delay)
	go func() {
		defer timer.Stop()
		select {
		case <-ctx.Done():
		case <-timer.C:
			p.s.enqueue(ev)
		}
	}()
}
func (p *privateReceiver) deferLive(evt *events.Message) {
	if len(p.pending) >= 128 {
		if p.all {
			p.gap(false)
		}
		return
	}
	p.pending = append(p.pending, evt)
	if p.delayed {
		return
	}
	p.delayed = true
	p.later(p.grant, 8*time.Second, privateExpiry{p.generation})
}
func (p *privateReceiver) resumePending() {
	pending := p.pending
	p.pending = nil
	for _, msg := range pending {
		p.receive(msg, false)
	}
}
func (p *privateReceiver) source(src types.MessageSource) string {
	if src.IsGroup || !privateUser(src.Chat) || !privateUser(src.Sender) || p.s.self(src.Chat) || !src.BroadcastListOwner.IsEmpty() {
		return ""
	}
	if src.IsFromMe != p.s.self(src.Sender) {
		return ""
	}
	alt := src.SenderAlt
	if src.IsFromMe {
		alt = src.RecipientAlt
	} else if src.Chat.ToNonAD() != src.Sender.ToNonAD() {
		return ""
	}
	return p.resolve(src.Chat, alt)
}
func (p *privateReceiver) resolve(jid, alt types.JID) string {
	if !privateUser(jid) || p.s.self(jid) || !alt.IsEmpty() && (!privateUser(alt) || p.s.self(alt)) {
		return ""
	}
	j, a := jid.ToNonAD(), alt.ToNonAD()
	if p.disputed[j] || p.disputed[a] {
		return ""
	}
	if a.IsEmpty() && j.Server == types.HiddenUserServer && p.aliases[j] != "" {
		a = phoneJID(p.aliases[j])
	}
	if !a.IsEmpty() && a.Server == j.Server && a != j {
		return ""
	}
	// A conflicting envelope remains disputed even if the SDK refuses
	// the new mapping because it still has the original PN in its cache.
	if j.Server == types.HiddenUserServer && a.Server == types.DefaultUserServer && p.aliases[j] != "" {
		p.link(j, "+"+a.User)
	} else if a.Server == types.HiddenUserServer && j.Server == types.DefaultUserServer && p.aliases[a] != "" {
		p.link(a, "+"+j.User)
	}
	phone := p.s.phone(j, a)
	if phone == "" || phone == p.s.me {
		return ""
	}
	if j.Server == types.HiddenUserServer {
		p.link(j, phone)
	}
	if a.Server == types.HiddenUserServer {
		p.link(a, phone)
	}
	if p.disputed[j] || p.disputed[a] {
		return ""
	}
	return phone
}
func (p *privateReceiver) link(lid types.JID, phone string) {
	lid = lid.ToNonAD()
	if lid.Server != types.HiddenUserServer || !privateUser(lid) || !fullNumber.MatchString(phone) || p.s.self(lid) || phone == p.s.me {
		return
	}
	if other := p.aliases[lid]; other != "" && other != phone {
		p.disputed[lid] = true
		if p.all {
			p.gap(true)
		}
		return
	}
	p.aliases[lid] = phone
}
func privateMessageText(e *events.Message) string {
	if e == nil || e.Message == nil || e.IsViewOnce || e.IsViewOnceV2 || e.IsViewOnceV2Extension || e.IsEdit || e.IsBotInvoke || e.Message.ProtocolMessage != nil {
		return ""
	}
	msg := e.Message
	if msg.Conversation != nil {
		return msg.GetConversation()
	}
	if msg.ExtendedTextMessage != nil {
		return msg.GetExtendedTextMessage().GetText()
	}
	if msg.ButtonsResponseMessage != nil {
		return msg.GetButtonsResponseMessage().GetSelectedDisplayText()
	}
	if msg.ListResponseMessage != nil {
		return msg.GetListResponseMessage().GetTitle()
	}
	return ""
}
func (p *privateReceiver) receive(evt *events.Message, fresh bool) {
	if p.grant == nil || evt == nil || !privateID(evt.Info.ID) || !privateStamp(evt.Info.Timestamp.Unix()) {
		return
	}
	content := privateMessageText(evt)
	if !privateBody(content) {
		return
	}
	info := evt.Info
	phone := p.source(info.MessageSource)
	if phone == "" {
		if p.all && !info.IsGroup && info.Chat.Server == types.HiddenUserServer && !p.disputed[info.Chat.ToNonAD()] {
			p.deferLive(evt)
		}
		return
	}
	if !p.includes(phone) {
		if p.follow && fresh && p.refresh == "" {
			p.refresh = uuid.NewString()
			p.s.emit("customer-refresh", Object{"request": p.refresh})
		}
		if p.follow && p.refresh != "" {
			p.deferLive(evt)
		}
		return
	}
	if meta := info.DeviceSentMeta; meta != nil {
		dest, err := types.ParseJID(meta.DestinationJID)
		if err != nil || !info.IsFromMe || p.resolve(dest, types.EmptyJID) != phone {
			return
		}
	}
	if !p.ready && !p.includeArchived {
		p.deferLive(evt)
		return
	}
	alt := info.SenderAlt
	if info.IsFromMe {
		alt = info.RecipientAlt
	}
	archived, ok := p.permission(phone, info.Chat, alt, info.Timestamp.Unix())
	if !ok {
		if archived && !p.ready && p.includeArchived {
			p.deferLive(evt)
		}
		return
	}
	if fresh && len(p.pending) > 0 {
		p.resumePending()
	}
	row := Object{"phone": phone, "key": info.ID, "body": content, "outgoing": info.IsFromMe, "at": info.Timestamp.Unix(), "notify": true, "archived": archived}
	if !info.IsFromMe {
		p.remember(phone, info.ID, info.Chat, info.Timestamp.Unix())
	}
	p.s.emit("private-text", row)
}
