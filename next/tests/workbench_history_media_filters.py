"""Synthetic attachment categories for unfiled assistant and support room history.

Uses only disposable Bridge copies and in-process fake devices; no real account,
WhatsApp connection or external service is involved.
"""
from base64 import b64encode
from tempfile import TemporaryDirectory
from time import time
from uuid import uuid4

from capture import workspace
from device import OTHER, SELF, grant, poll, solid_png
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import Fixture, bind, open_seat
from quick_pairing import SCRIPT
from seat_online import FIRST, TITLE, wait


def unfiled_media(call, runtime):
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True, media=True)
    device = HistoryDevice(runtime).profile(SELF)
    ticket = call("device.probe", **grant(call, "A"), role="assistant", scope="all",
                  me=SELF, consent=True, media=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, role="assistant", scope="all", background=True,
         confirm=True, media=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    wait(lambda: call("device.list")["rows"][0], lambda row: not row["archiveWaiting"])

    device.private("待关联链接 https://example.com/unfiled/media", phone=OTHER, key="WAIT-LINK")
    for index, (name, mime, data) in enumerate([
        ("待关联图片.png", "image/png", solid_png()),
        ("待关联资料.txt", "text/plain", b64encode(b"unfiled file").decode()),
    ]):
        key = f"WAIT-FILE-{index}"
        token = f"wait-media-{index}"
        device.emit("private-media-offer", phone=OTHER, key=key, token=token, outgoing=False)
        until(lambda: any(q["token"] == token for q in device.commands("media-fetch")))
        device.emit("private-media", phone=OTHER, key=key, outgoing=False, at=int(time()), notify=True,
                    caption="附件说明", mime=mime, name=name, data=data)
    state = wait(lambda: call("assistant.pending", account="A", phone=OTHER),
                 lambda page: sum(bool(row["filename"]) for row in page["rows"]) == 2 and
                 any("unfiled/media" in row["body"] for row in page["rows"]))
    assert state["total"] == 3, state["total"]
    assert call("assistant.pending", account="A", phone=OTHER, kind="image")["total"] == 1
    assert call("assistant.pending", account="A", phone=OTHER, kind="document")["total"] == 1
    assert call("assistant.pending", account="A", phone=OTHER, kind="file")["total"] == 2
    assert call("assistant.pending", account="A", phone=OTHER, kind="link")["total"] == 1
    image = call("assistant.pending", account="A", phone=OTHER, kind="image")["rows"][0]
    assert image["filename"] == "待关联图片.png"
    assert call("assistant.pending", account="A", phone=OTHER, kind="link")["rows"][0]["body"].startswith("待关联链接")
    # Other role/source queries must not see these rows.
    assert call("assistant.pending", account="A", phone="+12025550125")["total"] == 0
    assert call("assistant.pending", account="A", phone=OTHER, kind="star")["total"] == 0


def room_media(call, runtime):
    bind(call, "S", "support")
    device = Fixture(runtime)
    seat = open_seat(call, device, "S", "support", SELF)
    first = call("seat.watch", **seat, id=0, jid=FIRST, title=TITLE, expectedName="",
                 confirm=True, media=True)
    room = dict(seat, id=first["id"], jid=FIRST)
    until(lambda: FIRST in device.watch())
    token = device.watch()[FIRST]
    for index, (name, mime, data) in enumerate([
        ("群图片.png", "image/png", solid_png()),
        ("群资料.txt", "text/plain", b64encode(b"room file").decode()),
    ]):
        data_row = dict(jid=FIRST, token=token, author="12025550133@s.whatsapp.net", outgoing=False,
                        notify=True, at=int(time()), name=name, mime=mime, id=f"ROOM-FILE-{index}")
        request = uuid4().hex
        device.emit("group-media-offer", request=request, **data_row)
        until(lambda: any(q["request"] == request for q in device.commands("group-media-fetch")))
        device.emit("group-media", **data_row, data=data, caption="群附件说明")
    device.incoming(FIRST, "群链接 https://example.com/room/media")
    page = wait(lambda: call("assistant.room", **room),
                lambda p: sum(bool(row["filename"]) for row in p["messages"]) == 2 and
                any("room/media" in row["text"] for row in p["messages"]))
    assert call("assistant.room", **room, kind="image")["total"] == 1
    assert call("assistant.room", **room, kind="document")["total"] == 1
    assert call("assistant.room", **room, kind="file")["total"] == 2
    assert call("assistant.room", **room, kind="link")["total"] == 1
    assert call("assistant.room", **room, kind="image")["messages"][0]["filename"] == "群图片.png"
    assert call("assistant.room", **room, kind="link")["messages"][0]["text"].startswith("群链接")
    # An unrelated support/vip room is empty and cannot leak these files.
    other = call("assistant.rooms", role="support", account="S")["rooms"]
    assert len(other) == 1 and other[0]["id"] == room["id"]
    assert call("assistant.room", **room, kind="star")["total"] == 0


def main():
    with temporary_device(SCRIPT) as runtime:
        with TemporaryDirectory() as home, workspace(home, create=True) as call:
            unfiled_media(call, runtime)
            assert call("maintenance.health")["integrity"]
        with TemporaryDirectory() as home, workspace(home, create=True) as call:
            room_media(call, runtime)
            assert call("maintenance.health")["integrity"]
    print("PASS attachment categories: unfiled assistant image/document/file/link and support room image/document/file/link")


if __name__ == "__main__":
    main()
