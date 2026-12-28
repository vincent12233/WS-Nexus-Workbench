"""Continuous direct traffic, repeated keys, late arrivals and stable pagination after reopen."""
from tempfile import TemporaryDirectory
from time import monotonic, time

from capture import group_customer, workspace
from third_online import THIRD, configure
from device import CONTACT, SELF as MOBILE, grant, poll
from device_direct import temporary_device, until
from device_history import AUTHOR, HistoryDevice, seed_private
from direct_groups import FAKE, bind, open_seat
from seat_online import FIRST, SELF, VIP, wait, watch


# No per-message timer or command/response handshake. Keep the real bounded
# stdout reader, authenticated packet validation and SQLite writer under load.
BURST = FAKE.replace("emit(state,fields)", """
    if(state==='burst'){
        for(const row of fields.rows)emit(assistant?'private-text':'group-text',row)
    }else emit(state,fields)
""")


def verify(call, role, target, ordered):
    group = role in ("support", "vip")
    seen, cursor = [], {}
    while True:
        page = call("assistant.room" if group else "workspace.thread", **target, **cursor)
        assert page["messages"] and len(seen) < len(ordered)
        seen[:0] = page["messages"]
        if not page["more" if group else "hasMore"]:
            break
        cursor = dict(through=page["through"], offset=len(seen)) if group else dict(before=seen[0]["id"])
    assert len({m["id"] for m in seen}) == len(seen) == len(ordered)
    assert all(not m["outgoing"] for m in seen)
    # The device has second-resolution timestamps. IDs break ties within a second.
    assert [m["text"] for m in seen] == ordered
    assert call("chat.unread")[role] == len(ordered)


def burst(home, role, runtime):
    with workspace(home, create=True) as call:
        device = HistoryDevice(runtime)
        if role == "assistant":
            target = seed_private(call)
            device.profile(MOBILE)
            scope = dict(scope="single", peer=CONTACT)
            ticket = call("device.probe", **grant(call), **scope, me=MOBILE, consent=True)["ticket"]
            assert poll(call, ticket)["phase"] == "ready"
            call("device.start", **scope, ticket=ticket, background=True, confirm=True)
            until(lambda: device.commands("add"))
            peer, field = dict(phone=CONTACT), "key"
        elif role == "third":
            access = configure(call, "device")
            customer = group_customer(call, "三方测试", CONTACT)
            device.profile(MOBILE)
            ticket = call("device.probe", **access, scope="all", me=MOBILE, consent=True)["ticket"]
            assert poll(call, ticket)["phase"] == "ready"
            call("device.start", role="third", scope="all", ticket=ticket, background=True, confirm=True)
            until(lambda: device.commands("sync-settings"))
            device.emit("archive-ready")
            peer, field = dict(phone=CONTACT), "key"
        else:
            bind(call, "S", role)
            seat = open_seat(call, device, "S", role, SELF if role == "support" else VIP)
            ticket = seat["ticket"]
            target = watch(call, seat, FIRST)
            peer, field = dict(jid=FIRST, author=AUTHOR, token=until(lambda: device.watch().get(FIRST))), "id"
        start = int(time()) + 1
        # Deliberately non-monotonic times, with many distinct keys in each second.
        rows = [dict(peer, body=f"连续来信 {i}", at=start+(i*37)%83, notify=True,
                     outgoing=False, **{field: f"BURST-{i}"}) for i in range(1000)]
        ordered = [r["body"] for r in sorted(rows, key=lambda r: r["at"])]
        packets = rows + rows[::-10]
        began = monotonic()
        device.emit("burst", rows=packets)
        progress = wait(lambda: call("device.poll", ticket=ticket),
                        lambda r: r["linked"] + r["duplicate"] >= len(packets), timeout=120)
        elapsed = monotonic() - began
        assert (progress["linked"], progress["duplicate"], progress["liveReceived"]) == (1000, 100, 1000)
        assert not progress["invalid"] and not progress["skipped"] and not call("device.list")["errors"]
        if role == "third":
            contact, = call("workspace.snapshot", inboxPage=True, role=role)["contacts"]
            assert contact["id"] == customer["id"]
            target = dict(THIRD, customerId=customer["id"], threadId=contact["threadId"])
        verify(call, role, target, ordered)
        assert not any(device.commands(name) for name in ("group-read", "desktop-read", "send", "group-send"))
        call("device.stop", ticket=ticket)
    with workspace(home) as call:
        verify(call, role, target, ordered)
    print(f"PASS {role}: 1000 live + 100 duplicate, {elapsed:.2f}s, all pages verified after restart", flush=True)


if __name__ == "__main__":
    with temporary_device(BURST) as runtime:
        for role in ("assistant", "third", "support", "vip"):
            with TemporaryDirectory() as home:
                burst(home, role, runtime)
