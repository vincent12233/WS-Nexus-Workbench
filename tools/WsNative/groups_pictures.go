package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"slices"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

type groupPictureJob struct {
	watch  *groupWatch
	cancel context.CancelFunc
}

type groupPictureResult struct {
	query *groupPictureJob
	data  string
	known bool
}

func (g *groupReceiver) cancelPicture() {
	if g.picture != nil {
		g.picture.cancel()
		g.picture = nil
	}
}

// Picture permission is independent of the member roster and message stream.
// Rebuild only the pending reads, preserving a live subscription and its queue.
func (g *groupReceiver) watchPictures(list []*groupWatch, enabled bool) {
	force := !g.pictures
	g.pictures = enabled
	g.pictureQueue = nil
	if !enabled {
		g.cancelPicture()
		return
	}
	now := time.Now()
	for _, item := range list {
		w := g.watches[item.jid]
		if w != nil && (g.picture == nil || g.picture.watch != w) && (force || !now.Before(w.nextPicture)) {
			w.nextPicture = time.Time{}
			g.pictureQueue = append(g.pictureQueue, w)
		}
	}
	g.nextPicture()
}

// At most one preview is in flight per connection. A stale completion cannot
// restore a picture after an unwatch, deletion or a change to the grant.
func (g *groupReceiver) nextPicture() {
	for g.pictures && g.picture == nil && len(g.pictureQueue) > 0 {
		w := g.pictureQueue[0]
		g.pictureQueue = g.pictureQueue[1:]
		if g.watches[w.jid] != w || g.catalog[w.jid] == "" {
			continue
		}
		ctx, cancel := context.WithTimeout(g.ctx, 15*time.Second)
		job := &groupPictureJob{watch: w, cancel: cancel}
		g.picture = job
		go func() {
			defer cancel()
			result := groupPictureResult{query: job}
			if client := g.s.client; client != nil && ctx.Err() == nil {
				picture, err := client.GetProfilePictureInfo(ctx, groupJID(w.jid), &whatsmeow.GetProfilePictureParams{Preview: true})
				result.data, result.known = groupPictureData(ctx, picture, err)
			}
			g.s.enqueue(result)
		}()
	}
}

func groupPictureData(ctx context.Context, picture *types.ProfilePictureInfo, err error) (string, bool) {
	if errors.Is(err, whatsmeow.ErrProfilePictureNotSet) || errors.Is(err, whatsmeow.ErrProfilePictureUnauthorized) {
		return "", true
	}
	if err != nil || picture == nil || ctx.Err() != nil {
		return "", false
	}
	data := groupPreview(groupPhotoBytes(ctx, picture.URL))
	return data, data != ""
}

func groupPreview(data []byte) string {
	if len(data) < 32 || len(data) > groupPhotoLimit {
		return ""
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 4096 || cfg.Height > 4096 {
		return ""
	}
	if format == "jpeg" && bytes.HasSuffix(data, []byte{0xff, 0xd9}) ||
		format == "png" && string(data[len(data)-8:len(data)-4]) == "IEND" {
		return base64.StdEncoding.EncodeToString(data)
	}
	return ""
}

func (g *groupReceiver) pictureDone(e groupPictureResult) {
	if e.query == nil || e.query != g.picture {
		return
	}
	g.cancelPicture()
	w := e.query.watch
	if g.pictures && g.watches[w.jid] == w && g.catalog[w.jid] != "" {
		w.nextPicture = time.Now().Add(time.Minute)
		if e.known {
			g.emitPicture(w, e.data)
		}
	}
	g.nextPicture()
}

func (g *groupReceiver) emitPicture(w *groupWatch, data string) {
	w.nextPicture = time.Now().Add(30 * time.Minute)
	g.s.emit("group-picture", Object{"jid": w.jid, "token": w.token, "data": data})
}

func (g *groupReceiver) pictureChanged(e *events.Picture) {
	w := g.watches[e.JID.String()]
	if !g.pictures || w == nil || g.catalog[w.jid] == "" {
		return
	}
	if g.picture != nil && g.picture.watch == w {
		g.cancelPicture()
	}
	g.pictureQueue = slices.DeleteFunc(g.pictureQueue, func(item *groupWatch) bool { return item == w })
	if e.Remove {
		g.emitPicture(w, "")
	} else {
		w.nextPicture = time.Time{}
		g.pictureQueue = append(g.pictureQueue, w)
	}
	g.nextPicture()
}
