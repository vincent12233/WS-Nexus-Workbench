"""Synthetic support/VIP devices and a disposable encrypted group reply queue."""
from tempfile import TemporaryDirectory
from time import time

from capture import workspace
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, wait, watch


ACTION = "assistant.groupReplies"


def key(row):
    return {k: row[k] for k in ("role", "account", "id", "generation", "messageId", "version")}


def exercise(call, runtime):
    assert call(ACTION, limit=0)["open"] == 0
    rooms = []
    for account, role, phone in (("S", "support", SELF), ("V", "vip", VIP)):
        bind(call, account, role)
        dev = Fixture(runtime)
        seat = open_seat(call, dev, account, role, phone)
        room = watch(call, seat, FIRST)
        watch(call, seat, SECOND)
        until(lambda: SECOND in dev.watch())
        rooms.append(room)
        # Same title and external IDs across seats and rooms are intentional.
        dev.incoming(FIRST, "hello @someone", id="chat")
        dev.incoming(SECOND, "other room", id="wrong", outgoing=True, author="我")
        dev.incoming(FIRST, "not this group", id="foreign", quotedOwnId="wrong")
        dev.incoming(FIRST, "quote", id="quote", quotedOwnId="mine")
        dev.incoming(FIRST, "mention", id="mention", mentionsMe=True)
        dev.incoming(FIRST, "mention", id="mention", mentionsMe=True)
        dev.incoming(FIRST, "old history", id="old", mentionsMe=True, notify=False, at=int(time())-90000)
        snapshot = wait(lambda: call("assistant.room", **room), lambda page: len(page["messages"]) == 5)
        assert snapshot["generation"] == 1
        task, = call(ACTION, role=role)["rows"]
        assert task["reason"] == "mention" and task["id"] == room["id"]
        dev.incoming(FIRST, "own", id="mine", outgoing=True, author="我")
        page = wait(lambda: call(ACTION, role=role), lambda page: page["open"] == 2)
        assert sorted(r["reason"] for r in page["rows"]) == ["mention", "quote"]
        call("device.stop", **seat)
    summary = call(ACTION, limit=0)
    assert summary["rows"] == [] and summary["open"] == summary["total"] == 4
    assert sorted(c["count"] for c in summary["counts"]) == [2, 2]
    assert len(summary["accounts"]) == 2
    first = call(ACTION, limit=2)
    assert first["more"] and [r["role"] for r in first["rows"]] == ["vip", "vip"]
    second = call(ACTION, offset=2, limit=2)
    assert not second["more"] and [r["role"] for r in second["rows"]] == ["support", "support"]
    assert call(ACTION, filter="mention", query=TITLE)["total"] == 2
    assert call(ACTION, filter="quote", query="12025550133")["total"] == 2
    assert call(ACTION, query="#" + str(rooms[0]["id"]))["total"] == 2
    room = rooms[0]
    page = call("assistant.room", **room)
    assert page["unread"] > 0
    messages = {m["text"]: m for m in page["messages"]}
    assert not messages["own"]["canMarkReply"]
    assert messages["mention"]["groupReply"]["reason"] == "mention"
    assert messages["hello @someone"]["groupReply"] is None
    assert messages["old history"]["canMarkReply"]
    call("assistant.room", **room, op="read", last=page["through"])
    assert call("assistant.room", **room)["unread"] == 0
    assert call(ACTION)["open"] == 4
    mark = dict(account="S", role="support", id=room["id"], generation=1, version=0)
    call(ACTION, **mark, op="mark", messageId=messages["own"]["id"], expect_error="变化")
    call(ACTION, **mark, op="mark", messageId=messages["old history"]["id"])
    old, = call(ACTION, filter="overdue")["rows"]
    assert old["reason"] == "manual" and old["ageMinutes"] >= 1440
    assert call(ACTION, limit=1)["rows"][0]["messageId"] == old["messageId"]
    call(ACTION, op="assign", owner="Alice", **key(old))
    call(ACTION, op="done", **key(old), expect_error="变化")
    task, = call(ACTION, query="alice")["rows"]
    call(ACTION, op="assign", owner="Bob", **key(task))
    task, = call(ACTION, owner="Bob")["rows"]
    call(ACTION, op="done", **key(task))
    task, = call(ACTION, filter="done")["rows"]
    assert task["done"] and not task["overdue"]
    call(ACTION, op="reopen", **key(task))
    assert call(ACTION)["overdue"] == 1 and call("assistant.room", **room)["unread"] == 0
    assert call("assistant.room", **rooms[1])["unread"] > 0


if __name__ == "__main__":
    with TemporaryDirectory() as home:
        with temporary_device(FAKE) as runtime, workspace(home, create=True) as call:
            exercise(call, runtime)
        with workspace(home) as call:
            assert call(ACTION)["open"] == 5
            task, = call(ACTION, filter="manual")["rows"]
            assert task["owner"] == "Bob"
            for attrs in (dict(account="V", role="vip"), dict(generation=2), dict(role="third")):
                call(ACTION, op="done", **(key(task) | attrs), expect_error="变化")
            call("maintenance.exclude", phone="12025550133", reason="test")
            assert call(ACTION)["open"] == 0
            call(ACTION, op="done", **key(task), expect_error="变化")
    print("PASS group reply verification, handoff, read separation, restart and exclusions")
