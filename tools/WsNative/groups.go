package main

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

var (
	groupID     = regexp.MustCompile(`^[0-9]{5,20}(-[0-9]{5,20})?@g\.us$`)
	groupToken  = regexp.MustCompile(`^[a-f0-9]{32}$`)
	groupSendID = regexp.MustCompile(`^[A-F0-9]{32}$`)
	groupPhone  = regexp.MustCompile(`^\+[1-9][0-9]{6,14}$`)
	groupLID    = regexp.MustCompile(`^[0-9]{1,22}@lid$`)
)

func groupJID(id string) types.JID {
	return types.NewJID(strings.TrimSuffix(id, "@g.us"), types.GroupServer)
}

func groupTime(at int64) bool {
	return at >= 1230768000 && at <= time.Now().Unix()+86400
}

func groupLabel(title string) bool {
	return title != "" && len(utf16.Encode([]rune(title))) <= 120 && strings.IndexFunc(title, unicode.IsControl) == -1
}

// A watch belongs to a single connection. Its address is also the epoch of
// any pending work, even if the desktop later reuses the same token.
type groupWatch struct {
	jid, token, queueID string
	people              map[string]*groupPeer
	nextPicture         time.Time
}

type groupReceiver struct {
	issued                                    int64
	gapReported                               bool
	s                                         *session
	ctx                                       context.Context
	directory                                 string
	catalog                                   map[string]string
	watches                                   map[string]*groupWatch
	members, changes, profiles                bool
	waiting                                   []*groupWatch
	reading                                   *groupWatch
	cancelRead                                context.CancelFunc
	profile                                   *groupProfile
	profileCount                              int
	pictures                                  bool
	pictureQueue                              []*groupWatch
	picture                                   *groupPictureJob
	sent                                      map[string]bool
	sending                                   *groupOutgoing
	recent                                    []string
	firstWatch, archiveReady, archiveChecking bool
	pending                                   []groupPacket
	archive                                   map[string]groupArchiveState
}

func newGroups(s *session) *groupReceiver {
	ctx := s.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	return &groupReceiver{s: s, ctx: ctx, watches: make(map[string]*groupWatch), sent: make(map[string]bool), archive: make(map[string]groupArchiveState)}
}

func (g *groupReceiver) command(cmd Object) bool {
	action := text(cmd, "action")
	switch action {
	case "groups-refresh", "watch-groups", "group-committed", "group-profile", "monitor-action", "group-send":
	default:
		return false
	}
	if g.ctx.Err() != nil || g.s.id == "" || text(cmd, "connectionId") != g.s.id {
		return true
	}
	switch action {
	case "groups-refresh":
		request := text(cmd, "request")
		if groupToken.MatchString(request) && request != g.directory {
			g.directory = request
			go g.refresh(request)
		}
	case "group-committed":
		g.committed(cmd)
	case "watch-groups":
		g.watch(cmd)
	case "group-profile":
		g.lookup(cmd)
	case "monitor-action", "group-send":
		g.submit(cmd)
	}
	return true
}

func (g *groupReceiver) event(ev any) {
	if g.ctx.Err() != nil {
		return
	}
	switch e := ev.(type) {
	case groupDirectory:
		g.acceptDirectory(e)
	case groupSnapshot:
		g.snapshot(e)
	case groupCard:
		g.profileDone(e)
	case groupPictureResult:
		g.pictureDone(e)
	case *events.Picture:
		g.pictureChanged(e)
	case groupArchive:
		g.archiveDone(e)
	case groupSubmission:
		g.submitDone(e)
	case *events.GroupInfo:
		g.change(e)
	case *events.Message:
		if g.s.cfg.GroupChat {
			g.message(e)
		} else if g.profiles {
			g.pushName(e)
		}
	case *events.Receipt:
		if g.s.cfg.GroupChat {
			g.receipt(e)
		}
	case *events.AppStateSyncError, *events.AppStateSyncComplete, *events.Archive, groupArchiveRetry:
		if g.s.cfg.GroupChat {
			g.archiveEvent(e)
		}
	}
}

type groupDirectory struct {
	request, result string
	rows            map[string]string
}

func (g *groupReceiver) refresh(request string) {
	ctx, cancel := context.WithTimeout(g.ctx, 20*time.Second)
	defer cancel()
	result := groupDirectory{request: request, result: "query-error"}
	// GetJoinedGroups explicitly asks for participants and descriptions.
	// The desktop grants only the headers here, even on a monitor connection.
	if g.s.client != nil {
		node, err := g.s.client.DangerousInternals().SendGroupIQ(ctx, "get", types.GroupServerJID, waBinary.Node{Tag: "participating"})
		if err == nil {
			result.rows, result.result = groupHeaders(node)
		}
	}
	g.s.enqueue(result)
}

func groupHeaders(node *waBinary.Node) (map[string]string, string) {
	if node == nil || node.Attrs["type"] == "error" || len(node.GetChildrenByTag("error")) != 0 {
		return nil, "invalid"
	}
	groups := node.GetChildrenByTag("groups")
	if len(groups) != 1 {
		return nil, "invalid"
	}
	children, ok := groups[0].Content.([]waBinary.Node)
	if groups[0].Content != nil && !ok {
		return nil, "invalid"
	}
	rows := make(map[string]string)
	for _, item := range children {
		raw, _ := item.Attrs["id"].(string)
		title, _ := item.Attrs["subject"].(string)
		title = strings.TrimSpace(title)
		id := strings.TrimSuffix(raw, "@g.us") + "@g.us"
		if item.Tag != "group" || !groupID.MatchString(id) || !groupLabel(title) || title == id ||
			rows[id] != "" && rows[id] != title {
			return nil, "invalid"
		}
		rows[id] = title
		if len(rows) > 5000 {
			return nil, "too-large"
		}
	}
	return rows, "catalog"
}

func (g *groupReceiver) acceptDirectory(e groupDirectory) {
	if e.request != g.directory || e.request == "" {
		return
	}
	g.catalog = e.rows
	if o := g.sending; o != nil && o.monitor && g.catalog[o.jid] == "" {
		o.cancel()
	}
	for id, w := range g.watches {
		if g.catalog[id] == "" {
			g.revoke(w)
		}
	}
	out := Object{"request": e.request, "result": e.result}
	if e.result == "catalog" {
		keys := make([]string, 0, len(g.catalog))
		for id := range g.catalog {
			keys = append(keys, id)
		}
		sort.Strings(keys)
		rows := make([]Object, 0, len(keys))
		for _, id := range keys {
			rows = append(rows, Object{"id": id, "title": g.catalog[id]})
		}
		out["groups"] = rows
	}
	g.s.emit("directory", out)
	g.nextPicture()
}

func (g *groupReceiver) revoke(w *groupWatch) {
	delete(g.watches, w.jid)
	g.discard(w.jid, w.queueID)
	for id, p := range w.people {
		if id == p.id {
			g.profileCount--
		}
	}
	w.people = nil
	if g.sending != nil && g.sending.watch == w {
		g.sending.cancel()
	}
	if g.reading == w {
		g.cancelRead()
	}
	if g.profile != nil && g.profile.watch == w {
		g.cancelProfile()
	}
	if g.picture != nil && g.picture.watch == w {
		g.cancelPicture()
	}
}

func (g *groupReceiver) selection(cmd Object) ([]*groupWatch, error) {
	bad := errors.New("invalid group watch")
	rows, ok := cmd["groups"].([]any)
	if !ok || len(rows) > 5000 || len(rows) > 0 && g.catalog == nil {
		return nil, bad
	}
	list := make([]*groupWatch, 0, len(rows))
	seen := make(map[string]bool)
	for _, r := range rows {
		row, ok := r.(Object)
		id, token := text(row, "jid"), text(row, "token")
		if !ok || !groupID.MatchString(id) || !groupToken.MatchString(token) || seen[id] || seen[token] {
			return nil, bad
		}
		seen[id], seen[token] = true, true
		scope := text(row, "queueId")
		if g.s.queueDB != nil && !groupToken.MatchString(scope) {
			return nil, bad
		}
		list = append(list, &groupWatch{jid: id, token: token, queueID: scope})
	}
	return list, nil
}

func (g *groupReceiver) watch(cmd Object) {
	list, err := g.selection(cmd)
	members, changes, profiles := flag(cmd, "members"), flag(cmd, "events"), flag(cmd, "profiles")
	if err != nil || g.s.cfg.GroupChat && (members || changes || profiles) || profiles && !members && !changes {
		list = nil
		members, changes, profiles = false, false, false
	}
	same := members == g.members && changes == g.changes && profiles == g.profiles
	next := make(map[string]*groupWatch)
	for _, w := range list {
		if g.catalog[w.jid] == "" {
			if !g.s.cfg.GroupChat {
				g.s.emit("member-unavailable", Object{"jid": w.jid, "token": w.token})
			}
			continue
		}
		if old := g.watches[w.jid]; same && old != nil && old.token == w.token && old.queueID == w.queueID {
			next[w.jid] = old
			continue
		}
		if profiles {
			w.people = make(map[string]*groupPeer)
		}
		next[w.jid] = w
		if members {
			g.waiting = append(g.waiting, w)
		}
	}
	for id, w := range g.watches {
		if next[id] != w {
			g.revoke(w)
		}
	}
	g.watches, g.members, g.changes, g.profiles = next, members, changes, profiles
	g.watchPictures(list, flag(cmd, "pictures"))
	if g.s.cfg.GroupChat {
		g.seatWatch()
		return
	}
	// Remove abandoned jobs even while an earlier network read is finishing.
	remaining := g.waiting[:0]
	for _, w := range g.waiting {
		if next[w.jid] == w {
			remaining = append(remaining, w)
		}
	}
	g.waiting = remaining
	g.nextRoster()
}
