package main

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types/events"
)

type groupPeer struct {
	id, phone, name, waiting string
	at                       int64
	left, conflict           bool
}
type groupProfile struct {
	watch   *groupWatch
	peer    *groupPeer
	request string
	cancel  context.CancelFunc
	name    bool
}
type groupCard struct {
	query       *groupProfile
	name, photo string
	limited     bool
}

func (g *groupReceiver) cancelProfile() {
	if g.profile != nil {
		g.profile.cancel()
		g.profile = nil
	}
}

// Keep both known addresses on a departure so a delayed snapshot cannot
// silently grant access to a member who has already left.
func (g *groupReceiver) observe(w *groupWatch, id, number string, at int64, left bool) {
	if !g.profiles || w.people == nil {
		return
	}
	prior, alias := w.people[id], w.people[number]
	if prior == nil {
		prior = alias
	}
	if prior != nil {
		if prior.at > at || prior.at == at && prior.left && !left {
			return
		}
		if alias != nil && alias != prior || prior.phone != "" && number != "" && prior.phone != number ||
			groupLID.MatchString(id) && groupLID.MatchString(prior.id) && prior.id != id {
			prior.conflict = true
			if alias != nil {
				alias.conflict = true
			}
			if g.profile != nil && (g.profile.peer == prior || g.profile.peer == alias) {
				g.cancelProfile()
			}
			return
		}
		if prior.conflict {
			return
		}
		if prior.id == id && prior.phone == number && !prior.left && !left {
			prior.at = at
			return
		}
		if g.profile != nil && g.profile.peer == prior {
			g.cancelProfile()
		}
		if number == "" {
			number = prior.phone
		}
		if left && groupLID.MatchString(prior.id) {
			id = prior.id
		}
		delete(w.people, prior.id)
		delete(w.people, prior.phone)
		g.profileCount--
	}
	if g.profileCount >= 20000 || len(w.people) >= 8192 {
		return
	}
	p := &groupPeer{id: id, phone: number, at: at, left: left}
	g.profileCount++
	w.people[id] = p
	if number != "" {
		w.people[number] = p
	}
}

func (g *groupReceiver) lookup(cmd Object) {
	w := g.watches[text(cmd, "jid")]
	request, id, number := text(cmd, "request"), text(cmd, "identity"), text(cmd, "phone")
	if !g.profiles || w == nil || w.token != text(cmd, "token") || !groupToken.MatchString(request) {
		return
	}
	p := w.people[id]
	if flag(cmd, "cancel") {
		if p == nil || p.id != id || p.phone != number {
			return
		}
		if g.profile != nil && g.profile.request == request && g.profile.peer == p {
			g.cancelProfile()
		}
		if p.waiting == request {
			p.waiting = ""
		}
		return
	}
	_, nameOK := cmd["name"].(bool)
	_, photoOK := cmd["photo"].(bool)
	wantName, wantPhoto := flag(cmd, "name"), flag(cmd, "photo")
	original := flag(cmd, "customerPortrait")
	if p == nil || p.id != id || p.phone != number || !groupPhone.MatchString(number) || g.s.me == number ||
		p.left || p.conflict || !nameOK || !photoOK || !wantName && !wantPhoto || original && !wantPhoto {
		// Release the desktop lookup without echoing unverified addresses.
		g.s.emit("group-profile", Object{"request": request, "result": "unavailable"})
		return
	}
	g.cancelProfile()
	p.waiting = ""
	ctx, cancel := context.WithTimeout(g.ctx, 18*time.Second)
	q := &groupProfile{watch: w, peer: p, request: request, cancel: cancel, name: wantName}
	g.profile = q
	go func() {
		defer cancel()
		result := groupCard{query: q}
		if c := g.s.client; c != nil {
			jid := phoneJID(number)
			if wantName && c.Store != nil && c.Store.Contacts != nil {
				contact, err := c.Store.Contacts.GetContact(ctx, jid)
				if err == nil {
					for _, candidate := range []string{contact.PushName, contact.BusinessName} {
						if groupLabel(candidate) {
							result.name = candidate
							break
						}
					}
				}
			}
			if wantPhoto && ctx.Err() == nil {
				picture, err := c.GetProfilePictureInfo(ctx, jid, &whatsmeow.GetProfilePictureParams{Preview: !original, CommonGID: groupJID(w.jid)})
				result.limited = errors.Is(err, whatsmeow.ErrIQRateOverLimit)
				if err == nil && picture != nil {
					limit := groupPhotoLimit
					if original {
						limit = 4 * 1024 * 1024
					}
					data, limited := readGroupPhoto(ctx, picture.URL, limit)
					result.photo, result.limited = base64.StdEncoding.EncodeToString(data), limited
				}
			}
		}
		g.s.enqueue(result)
	}()
}

func (g *groupReceiver) profileDone(card groupCard) {
	q := card.query
	if q == nil || g.profile != q {
		return
	}
	g.cancelProfile()
	w, p := q.watch, q.peer
	if g.watches[w.jid] != w || !g.profiles || p.left || p.conflict || w.people[p.id] != p {
		return
	}
	if q.name && p.name != "" {
		card.name = p.name
	}
	if q.name && card.name == "" {
		p.waiting = q.request
	}
	reply := Object{"jid": w.jid, "token": w.token, "request": q.request, "identity": p.id,
		"phone": p.phone, "name": card.name, "data": card.photo, "result": "ok"}
	if card.limited {
		reply["retryPhoto"] = "limited"
	}
	g.s.emit("group-profile", reply)
}

// Use only the sender header for a previously verified member. Never forward
// message text from a monitor connection.
func (g *groupReceiver) pushName(e *events.Message) {
	w := g.watches[e.Info.Chat.String()]
	if w == nil || !e.Info.IsGroup || e.Info.IsFromMe || !groupLabel(e.Info.PushName) {
		return
	}
	id := e.Info.Sender.ToNonAD().String()
	p := w.people[id]
	if p == nil || p.left || p.conflict || p.phone == "" || g.s.phone(e.Info.Sender, e.Info.SenderAlt) != p.phone {
		return
	}
	p.name = e.Info.PushName
	if p.waiting != "" {
		p.waiting = ""
		g.s.emit("group-profile-name", Object{"jid": w.jid, "token": w.token, "identity": p.id, "phone": p.phone, "name": p.name})
	}
}

const groupPhotoLimit = 512 * 1024

func groupPhotoBytes(ctx context.Context, raw string) []byte {
	data, _ := readGroupPhoto(ctx, raw, groupPhotoLimit)
	return data
}

func readGroupPhoto(ctx context.Context, raw string, limit int) ([]byte, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return nil, false
	}
	host := strings.ToLower(u.Hostname())
	if !strings.HasSuffix(host, ".whatsapp.net") && !strings.HasSuffix(host, ".whatsapp.com") && !strings.HasSuffix(host, ".fbcdn.net") {
		return nil, false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, false
	}
	client := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength > int64(limit) {
		return nil, resp.StatusCode == http.StatusTooManyRequests
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, int64(limit)+1))
	if err != nil || len(data) > limit || !strings.HasPrefix(http.DetectContentType(data), "image/") {
		return nil, false
	}
	return data, false
}
