"""A socket can close after validating a group message but before the next database tick."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device import solid_png
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, directory, wait, watch

# One pipe burst, without leaving a poll interval between the payloads and the outage.
BURST = FAKE.replace("    emit(state,fields)", """
    if(state==='burst'){
        for(const {kind,...row} of fields.rows)emit(kind,row)
        emit('reconnecting')
        if(fields.fast)emit('online')
    }else emit(state,fields)""")


def check(call, runtime, code, role, phone, fast):
    bind(call, code, role)
    device = Fixture(runtime)
    seat = open_seat(call, device, code, role, phone)
    first = call("seat.watch", **seat, id=0, jid=FIRST, title=TITLE, media=True, confirm=True)
    one = dict(seat, id=first["id"], jid=FIRST)
    two = watch(call, seat, SECOND)
    until(lambda: SECOND in device.watch())
    tokens = device.watch()
    previous = device.commands("watch-groups")[-1]["connectionId"]

    at = int(time())

    def text(jid, key):
        return dict(kind="group-text", id=key, token=tokens[jid], jid=jid, notify=True, at=at,
                    outgoing=False, author="12025550133@s.whatsapp.net", body=key)

    image = dict(text(FIRST, "file"), kind="group-media", name="课程.png", mime="image/png",
                 caption="已下载", data=solid_png())
    device.emit("burst", fast=fast, rows=[
        text(FIRST, "first"), image, text(SECOND, "second"), text(FIRST, "tail"),
        dict(text(FIRST, "wrong-grant"), token=tokens[SECOND]),
        dict(text(FIRST, "own"), outgoing=True, author="我")])
    if not fast:
        wait(lambda: call("device.poll", **seat), lambda r: r["phase"] == "reconnecting")
        assert not call("seat.directory", **seat)["ready"]
        device.emit("online")
    until(lambda: device.commands("groups-refresh")[-1]["connectionId"] != previous)
    directory(call, seat)
    until(lambda: device.watch().get(FIRST) not in (None, tokens[FIRST]))
    # A late packet from the old connection, a stale subscription and a replay.
    device.incoming(FIRST, "old connection", connectionId=previous)
    device.incoming(FIRST, "old grant", token=tokens[FIRST])
    device.incoming(FIRST, "first", id="first")
    device.incoming(FIRST, "key padded", id=" bad ")
    device.incoming(FIRST, "malformed author", author=123)
    device.incoming(FIRST, "malformed flag", notify="false")
    device.incoming(FIRST, "malformed submit", submitted="false")
    device.incoming(FIRST, "padded connection", connectionId=" "+device.commands("watch-groups")[-1]["connectionId"])
    device.incoming(FIRST, "current")
    page = wait(lambda: call("assistant.room", **one), lambda p: any(m["text"] == "current" for m in p["messages"]))
    messages = [m["text"] for m in page["messages"]]
    assert messages == ["first", "[附件] 课程.png\n已下载", "tail", "own", "current"], messages
    assert page["unread"] == 4 and page["messages"][3]["outgoing"]
    assert call("assistant.room", **one, op="file", messageId=page["messages"][1]["id"])["data"] == solid_png()
    other = call("assistant.room", **two)
    assert [m["text"] for m in other["messages"]] == ["second"] and other["unread"] == 1
    assert not call("device.list")["errors"] and not device.commands("group-send")
    if not fast:
        # Each attachment takes a separate transaction. Stop just one grant
        # while that queue drains. The other chat must retain its own token.
        tokens = device.watch()
        at = int(time())
        files = [dict(image, id=f"extra-{index}", token=tokens[FIRST], at=at) for index in range(6)]
        device.emit("burst", fast=False, rows=files + [text(SECOND, "still-authorized"), text(FIRST, "last")])
        wait(lambda: call("device.poll", **seat), lambda r: r["phase"] == "reconnecting")
        call("seat.unwatch", **one)
        stopped = call("assistant.room", **one)
        other = wait(lambda: call("assistant.room", **two), lambda r: r["unread"] == 2)
        assert [m["text"] for m in other["messages"]] == ["second", "still-authorized"]
        device.emit("online")
        directory(call, seat)
        until(lambda: SECOND in device.watch() and FIRST not in device.watch())
        assert call("assistant.room", **one)["through"] == stopped["through"]
        call("assistant.room", **one, op="read", last=stopped["through"])
    call("device.stop", **seat)


if __name__ == "__main__":
    with temporary_device(BURST) as runtime, TemporaryDirectory() as home:
        with workspace(home, create=True) as call:
            check(call, runtime, "S", "support", SELF, False)
            check(call, runtime, "V", "vip", VIP, True)
        with workspace(home) as call:
            assert call("chat.unread") == dict(support=2, vip=5, assistant=0, third=0)
    print("PASS buffered support and VIP text, echo and downloaded file before slow/fast reconnect")
