package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"testing"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

const groupPixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

func TestGroupPictures(t *testing.T) {
	for _, chat := range []bool{false, true} {
		h := groupTest(t, chat)
		h.archiveReady = true
		selectPictures := func(token string, enabled any) {
			h.command(Object{"action": "watch-groups", "connectionId": "socket", "pictures": enabled,
				"groups": []any{Object{"jid": groupA, "token": token}}})
		}
		selectPictures(groupGrantA, "true")
		h.event(&events.Picture{JID: groupJID(groupA), Remove: true})
		if h.picture != nil || len(h.out) != 0 {
			t.Fatal("a group grant alone disclosed a picture")
		}
		// The harness has no client. Supply synthetic results to the same
		// event loop as a real asynchronous read.
		selectPictures(groupGrantA, true)
		past := h.next(t).(groupPictureResult)
		past.data, past.known = groupPixel, true
		selectPictures(groupGrantB, true)
		h.event(past)
		h.event(&events.Picture{JID: groupJID(groupB), Remove: true})
		if len(h.out) != 0 {
			t.Fatal("revoked token or unselected group disclosed a picture")
		}
		fresh := h.next(t).(groupPictureResult)
		fresh.data, fresh.known = groupPixel, true
		h.event(fresh)
		if len(h.out) != 1 || len(h.out[0]) != 4 || h.out[0]["state"] != "group-picture" ||
			h.out[0]["jid"] != groupA || h.out[0]["token"] != groupGrantB || h.out[0]["data"] != groupPixel {
			t.Fatal("missing or overbroad group picture event")
		}
		selectPictures(groupGrantB, true)
		if h.picture != nil {
			t.Fatal("unchanged watch redundantly requested a picture")
		}
		h.event(&events.Picture{JID: groupJID(groupA)})
		h.event(h.next(t)) // unavailable, not evidence of deletion
		if len(h.out) != 1 {
			t.Fatal("a failed read cleared the cached picture")
		}
		h.event(&events.Picture{JID: groupJID(groupA)})
		old := h.next(t).(groupPictureResult)
		old.data, old.known = groupPixel, true
		h.event(&events.Picture{JID: groupJID(groupA), Remove: true})
		h.event(old)
		if len(h.out) != 2 || h.out[1]["data"] != "" {
			t.Fatal("a late result restored a removed picture")
		}
		h.event(&events.Picture{JID: groupJID(groupA)})
		old = h.next(t).(groupPictureResult)
		old.data, old.known = groupPixel, true
		watch := h.watches[groupA]
		selectPictures(groupGrantB, false)
		h.event(old)
		if len(h.out) != 2 || watch != h.watches[groupA] || h.picture != nil {
			t.Fatal("disabling pictures committed a result or disrupted the watch")
		}
	}
}

func TestGroupPictureQueue(t *testing.T) {
	h := groupTest(t, true)
	h.archiveReady = true
	h.command(Object{"action": "watch-groups", "connectionId": "socket", "pictures": true,
		"groups": []any{Object{"jid": groupA, "token": groupGrantA}, Object{"jid": groupB, "token": groupGrantB}}})
	first := h.next(t).(groupPictureResult)
	if first.query.watch.jid != groupA || len(h.pictureQueue) != 1 {
		t.Fatal("expected one active read and one waiting")
	}
	h.event(groupSample(groupA))
	if len(h.out) != 1 || h.out[0]["state"] != "group-text" {
		t.Fatal("picture request delayed live delivery")
	}
	h.directory = groupGrantA
	h.event(groupDirectory{groupGrantA, "catalog", map[string]string{groupB: "保留群"}})
	first.data, first.known = groupPixel, true
	h.event(first)
	second := h.next(t).(groupPictureResult)
	second.known = true
	h.event(second)
	if len(h.out) != 3 || h.out[1]["state"] != "directory" || h.out[2]["jid"] != groupB || h.out[2]["data"] != "" {
		t.Fatal("directory removal leaked a photo or blocked the remaining group")
	}
}

func TestGroupPreview(t *testing.T) {
	pixel, err := base64.StdEncoding.DecodeString(groupPixel)
	if err != nil || groupPreview(pixel) != groupPixel {
		t.Fatal("valid image rejected")
	}
	var photo bytes.Buffer
	if jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 1, 1)), nil) != nil ||
		groupPreview(photo.Bytes()) != base64.StdEncoding.EncodeToString(photo.Bytes()) {
		t.Fatal("valid JPEG rejected")
	}
	for _, bad := range [][]byte{nil, []byte("<svg/>"), pixel[:32], append(pixel, make([]byte, 512*1024)...)} {
		if groupPreview(bad) != "" {
			t.Fatal("invalid preview accepted")
		}
	}
	for _, err := range []error{whatsmeow.ErrProfilePictureNotSet, whatsmeow.ErrProfilePictureUnauthorized} {
		if data, known := groupPictureData(t.Context(), nil, err); !known || data != "" {
			t.Fatal("confirmed unavailable picture did not clear")
		}
	}
	if _, known := groupPictureData(t.Context(), nil, context.DeadlineExceeded); known {
		t.Fatal("timeout treated as a confirmed removal")
	}
}

type pictureTransport func(*http.Request) (*http.Response, error)

func (f pictureTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestGroupPictureDownload(t *testing.T) {
	original := http.DefaultTransport
	defer func() { http.DefaultTransport = original }()
	const allowed = "https://pps.whatsapp.net/photo"
	requests := 0
	status := http.StatusOK
	data, _ := base64.StdEncoding.DecodeString(groupPixel)
	http.DefaultTransport = pictureTransport(func(r *http.Request) (*http.Response, error) {
		requests++
		if r.Method != http.MethodGet || r.URL.String() != allowed || len(r.Header) != 0 {
			t.Fatal("untrusted or credentialed photo request")
		}
		return &http.Response{StatusCode: status, Header: http.Header{"Location": []string{"https://example.invalid/"}},
			Body: io.NopCloser(bytes.NewReader(data)), ContentLength: -1}, nil
	})
	read := func(raw string) (string, bool) {
		return groupPictureData(t.Context(), &types.ProfilePictureInfo{URL: raw}, nil)
	}
	for _, bad := range []string{"http://pps.whatsapp.net/photo", "https://pps.whatsapp.net.example.invalid/photo",
		"https://user@pps.whatsapp.net/photo", "https://pps.whatsapp.net:1234/photo", "https://127.0.0.1/photo"} {
		if _, known := read(bad); known {
			t.Fatal("invalid host accepted")
		}
	}
	if got, known := read(allowed); requests != 1 || !known || got != groupPixel {
		t.Fatal("trusted inline bytes missing")
	}
	status = http.StatusFound
	if _, known := read(allowed); requests != 2 || known {
		t.Fatal("followed a redirect or erased a cached image")
	}
	status = http.StatusOK
	data = append(data, make([]byte, groupPhotoLimit)...)
	if _, known := read(allowed); known {
		t.Fatal("accepted oversized stream without a declared length")
	}
}
