"""Phone archive state -> scoped Core storage -> archived list, without a real account.

Only disposable encrypted workspaces and the synthetic linked-device helper are
used. No network, real phone, browser overlay or customer data is involved.
"""
from tempfile import TemporaryDirectory
from time import time

from capture import group_customer, workspace
from device import CONTACT, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT
from seat_online import wait

FIRST = "+12025550101"
SECOND = "+12025550102"
PENDING = "+12025550151"
OUTSIDE = "+12025550199"
THIRD_DEVICE = "+12025550122"
DIRECTORY = "+12025550150"
DIRECTORY_BARRIER = "+12025550192"
UNARCHIVE_BARRIER = "+12025550193"


def progress(call):
    state = call("device.list")
    assert not state["errors"], state
    return state["rows"][0]


def archived(call, role="assistant", **args):
    # Exercise the two production feeds, with archive filtering before paging.
    args.update(role=role, phoneArchive="archived")
    linked = call("workspace.snapshot", inboxPage=True, recentFirst=True, **args)
    waiting = call("assistant.coverage", kind="inbox", **args)
    rows = linked["contacts"] + waiting["rows"]
    return dict(rows=rows, total=len(rows))


def linked(call, name, phone, account="A"):
    customer = group_customer(call, name, phone)
    thread = call("workspace.start", account=account, customerId=customer["id"])["threadId"]
    return customer, thread


def start(call, device, scope="known", account="A", role="assistant", include_archived=True, peer="",
          me=SELF):
    action = "add" if scope == "single" else "sync-settings"
    before = len(device.commands(action))
    args = dict(role=role, scope=scope, includeArchived=include_archived)
    if peer:
        args["peer"] = peer
    access = grant(call, account)
    ticket = call("device.probe", **access, me=me, consent=True, **args)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **access, ticket=ticket, background=True, confirm=True, **args)
    until(lambda: device.commands(action)[before:] or None)
    return ticket


def ready(call, device, ticket):
    device.emit("archive-ready")
    return wait(lambda: progress(call), lambda row: not row["archiveWaiting"])


def check_list(call, runtime):
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True)
    first, thread = linked(call, "甲客户", FIRST)
    call("workspace.record", threadId=thread, text="归档里的来信", outgoing=False)
    call("workspace.draft", account="A", threadId=thread, customerId=first["id"], text="保留的草稿")
    second, other_thread = linked(call, "乙客户", SECOND)
    call("assistant.import", account="A", phone=PENDING, privateConfirmed=True,
         rows=[dict(stamp="2026-02-01 10:00:00", external="archive-pending",
                    direction="来信", body="待归档消息")])
    device = HistoryDevice(runtime).profile(SELF)
    ticket = start(call, device, scope="known")

    # A state packet received before the archive index is verified is not stored.
    assert progress(call)["includeArchived"] and not progress(call)["archiveWaiting"]
    device.emit("private-archive", snapshot=True, chats=[{"phone": FIRST, "archived": True}])
    device.private("门控来信", phone=FIRST, key="ARCHIVE-GATE")
    wait(lambda: call("assistant.pending", account="A", all=True)["rows"],
         lambda rows: any(r["body"] == "门控来信" for r in rows))
    assert archived(call, role="assistant")["total"] == 0
    device.emit("archive-ready")
    row = wait(lambda: progress(call), lambda state: not state["archiveWaiting"])
    assert row["includeArchived"] and not row["archiveWaiting"] and not row["archiveLimited"]

    device.emit("private-archive", snapshot=False, chats=[{"phone": FIRST, "archived": True}])
    device.emit("private-archive", snapshot=True, chats=[
        {"phone": FIRST, "archived": True},
        {"phone": SECOND, "archived": True},
        {"phone": PENDING, "archived": True},
        {"phone": OUTSIDE, "archived": True},
    ])
    data = wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 2)
    rows = {r["phone"]: r for r in data["rows"]}
    assert set(rows) == {FIRST, SECOND}, data
    linked_row = rows[FIRST]
    assert linked_row["account"] == "A" and linked_row["role"] == "assistant"
    assert linked_row["id"] == first["id"] and linked_row["name"] == "甲客户"
    assert linked_row["threadId"] == thread and linked_row["lastId"] > 0
    assert linked_row["unread"] and linked_row["unreadMessages"] >= 1
    assert linked_row["hasDraft"] and "门控来信" in linked_row["preview"]
    idle = rows[SECOND]
    assert idle["threadId"] == other_thread and idle["id"] == second["id"]
    assert idle["lastId"] == 0 and not idle["unread"] and not idle["hasDraft"]
    assert not call("workspace.snapshot", inboxPage=True, account="A", phoneArchive="active")["contacts"]

    # Query filters and paging stay inside the same account/role scope.
    assert archived(call)["total"] == 2
    assert archived(call, role="assistant", account="A")["total"] == 2
    assert archived(call, role="assistant", account="Z")["total"] == 0
    assert archived(call, role="third")["total"] == 0
    assert archived(call, account="A", query="甲客户")["rows"][0]["phone"] == FIRST
    assert archived(call, account="A", query=FIRST)["total"] == 1
    def page(offset):
        return call("workspace.snapshot", role="assistant", account="A", phoneArchive="archived",
                    inboxPage=True, recentFirst=True, limit=1, offset=offset)

    first_page, second_page = page(0), page(1)
    assert first_page["more"] and not second_page["more"]
    assert [r["phone"] for r in first_page["contacts"]] == [FIRST]
    assert [r["phone"] for r in second_page["contacts"]] == [SECOND]

    # Deltas and an authoritative snapshot update or clear only the current list.
    device.emit("private-archive", snapshot=False, chats=[{"phone": FIRST, "archived": False}])
    data = wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 1)
    assert [r["phone"] for r in data["rows"]] == [SECOND]
    device.emit("private-archive", snapshot=False, chats=[{"phone": FIRST, "archived": True}])
    wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 2)
    device.emit("private-archive", snapshot=False, chats=[{"phone": PENDING, "archived": True}])
    device.emit("private-archive", snapshot=False, chats=[{"phone": OUTSIDE, "archived": True}])
    device.emit("private-archive", snapshot=False, chats=[{"phone": SECOND, "archived": False}])
    data = wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 1)
    assert [r["phone"] for r in data["rows"]] == [FIRST]
    device.emit("private-archive", snapshot=True, chats=[{"phone": SECOND, "archived": True}])
    data = wait(lambda: archived(call, role="assistant"),
                lambda result: [r["phone"] for r in result["rows"]] == [SECOND])
    assert [r["phone"] for r in data["rows"]] == [SECOND]
    device.emit("private-archive", snapshot=True, chats=[])
    wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 0)
    assert call("maintenance.health")["integrity"]
    call("device.stop", ticket=ticket)


def check_single_and_consent(call, runtime):
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True)
    call("assistant.import", account="A", phone=PENDING, privateConfirmed=True,
         rows=[dict(stamp="2026-02-01 10:00:00", external="single-pending",
                    direction="来信", body="待归档消息")])
    device = HistoryDevice(runtime).profile(SELF)
    ticket = start(call, device, scope="single", peer=PENDING)
    ready(call, device, ticket)
    device.emit("private-archive", snapshot=True, chats=[
        {"phone": PENDING, "archived": True},
        {"phone": FIRST, "archived": True},
    ])
    data = wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 1)
    row, = data["rows"]
    assert row["phone"] == PENDING and row["lastPendingId"] > 0 and row["waiting"] == 1
    assert row["preview"] == "待归档消息"
    assert not call("assistant.coverage", kind="inbox", account="A", phoneArchive="active")["rows"]
    call("device.stop", ticket=ticket)

    # Revocation hides and removes the list. A later consent without a new phone
    # snapshot must not revive the old rows.
    call("assistant.authorize", account="A", archive=False)
    assert archived(call, role="assistant")["total"] == 0
    call("assistant.authorize", account="A", archive=True)
    assert archived(call, role="assistant")["total"] == 0

    # includeArchived=false clears the prior session and rejects archive packets.
    ticket = start(call, device, scope="single", peer=PENDING, include_archived=False)
    assert progress(call)["includeArchived"] is False
    assert archived(call, role="assistant")["total"] == 0
    device.emit("archive-ready")
    device.emit("private-archive", snapshot=True, chats=[{"phone": PENDING, "archived": True}])
    # A later ordinary message is the ordering barrier after the rejected packet.
    device.private("无归档授权", phone=PENDING, key="NO-ARCHIVE-GRANT")
    wait(lambda: call("assistant.pending", account="A", all=True)["rows"],
         lambda rows: any(r["body"] == "无归档授权" for r in rows))
    assert archived(call, role="assistant")["total"] == 0
    call("device.stop", ticket=ticket)
    assert call("maintenance.health")["integrity"]


def check_third_and_roles(call, runtime):
    bind(call, "A", "assistant")
    bind(call, "T", "third")
    call("assistant.authorize", account="A", archive=True)
    call("assistant.authorize", account="T", role="third", archive=True)
    customer, thread = linked(call, "共享客户", FIRST)
    imported = call("assistant.import", account="T", phone=FIRST, privateConfirmed=True,
                    rows=[dict(stamp="2026-02-01 10:00:00", external="third-link",
                               direction="来信", body="三方会话")])
    assert imported["linked"] == 1
    first_device = HistoryDevice(runtime).profile(SELF)
    ticket = start(call, first_device, scope="all")
    ready(call, first_device, ticket)
    first_device.emit("private-archive", snapshot=True, chats=[{"phone": FIRST, "archived": True}])
    data = wait(lambda: archived(call, role="assistant"), lambda result: result["total"] == 1)
    assert data["rows"][0]["account"] == "A" and data["rows"][0]["threadId"] == thread
    call("device.stop", ticket=ticket)

    # A different mobile identity is needed: the first phone is still bound to
    # account A's stored login, even though that job is now stopped.
    second_device = HistoryDevice(runtime).profile(THIRD_DEVICE)
    ticket = start(call, second_device, scope="all", account="T", role="third", me=THIRD_DEVICE)
    ready(call, second_device, ticket)
    assert archived(call, role="assistant")["total"] == 1
    second_device.emit("private-archive", snapshot=True, chats=[{"phone": FIRST, "archived": True}])
    third = wait(lambda: archived(call, role="third"), lambda result: result["total"] == 1)
    assert third["rows"][0]["account"] == "T" and third["rows"][0]["threadId"] > 0
    assert third["rows"][0]["id"] == customer["id"]
    assert archived(call, role="assistant")["total"] == 1
    assert archived(call, role="third", account="T")["total"] == 1
    assert archived(call, role="assistant", account="T")["total"] == 0
    assert archived(call, role="third", account="A")["total"] == 0

    call("assistant.authorize", account="T", role="third", archive=False)
    assert archived(call, role="third")["total"] == 0
    assert archived(call, role="assistant")["total"] == 1
    call("assistant.authorize", account="T", role="third", archive=True)
    assert archived(call, role="third")["total"] == 0
    assert call("maintenance.health")["integrity"]


def check_directory_only(call, runtime):
    """A chat known only from the phone directory still honors archive filters."""
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True)
    device = HistoryDevice(runtime).profile(SELF)
    ticket = start(call, device, scope="all")
    device.emit("archive-ready")
    at = int(time()) - 60
    device.emit("private-directory", chats=[dict(phone=DIRECTORY, at=at)])
    device.emit("private-archive", snapshot=True, chats=[dict(phone=DIRECTORY, archived=True)])
    # A plain message after the metadata is an ordering barrier: both earlier
    # packets must have been processed before the feeds are compared.
    device.private("directory barrier", phone=DIRECTORY_BARRIER, key="DIRECTORY-BARRIER")
    wait(lambda: call("assistant.pending", account="A", all=True)["rows"],
         lambda rows: any(r["body"] == "directory barrier" for r in rows))
    state = wait(lambda: call("workspace.snapshot"), lambda result: result["directoryOnlyCount"] == 1)
    assert state["customerCount"] == 0 and state["waitingCount"] == 1
    data = archived(call, role="assistant", account="A")
    assert [r["phone"] for r in data["rows"]] == [DIRECTORY], data
    row, = data["rows"]
    assert row["directoryOnly"] and row["waiting"] == 0 and row["lastPendingId"] == 0
    assert row["last"] and not row["preview"] and not row["unread"] and not row["hasDraft"]
    identity = dict(account="A", role="assistant", phone=DIRECTORY, lastPendingId=0,
                    generation=row["chatGeneration"], directoryGeneration=row["directoryGeneration"])
    for wrong in (dict(directoryGeneration=-1), dict(phone=UNARCHIVE_BARRIER)):
        call("workspace.manageChat", op="pin", expect_error="已变化", **{**identity, **wrong})
    for op in ("pin", "mark", "mute"):
        call("workspace.manageChat", op=op, **identity)
    marked, = call("assistant.coverage", kind="inbox", role="assistant", account="A",
                   phoneArchive="archived", privateFlags=True, pinnedOnly=True,
                   unreadOnly=True, markedToo=True)["rows"]
    assert marked["phone"] == DIRECTORY and marked["marked"] and marked["muteUntil"] == -1
    assert not marked["unread"] and not marked["unreadMessages"]
    active = dict(
        contacts=call("workspace.snapshot", inboxPage=True, recentFirst=True, role="assistant",
                      account="A", phoneArchive="active")["contacts"],
        rows=call("assistant.coverage", kind="inbox", role="assistant", account="A",
                  phoneArchive="active")["rows"],
    )
    assert DIRECTORY not in [r["phone"] for r in active["contacts"] + active["rows"]]
    # It is present in the unfiltered production feed, proving the filter rather
    # than missing data caused its absence.
    unfiltered = call("assistant.coverage", kind="inbox", role="assistant", account="A")["rows"]
    assert any(r["phone"] == DIRECTORY and r["directoryOnly"] for r in unfiltered)

    device.emit("private-archive", snapshot=False, chats=[dict(phone=DIRECTORY, archived=False)])
    device.private("unarchive barrier", phone=UNARCHIVE_BARRIER, key="UNARCHIVE-BARRIER")
    wait(lambda: call("assistant.pending", account="A", all=True)["rows"],
         lambda rows: any(r["body"] == "unarchive barrier" for r in rows))
    assert archived(call, role="assistant", account="A")["total"] == 0
    active_rows = call("assistant.coverage", kind="inbox", role="assistant", account="A",
                       phoneArchive="active")["rows"]
    unarchived, = [r for r in active_rows if r["phone"] == DIRECTORY]
    assert unarchived["directoryOnly"] and not unarchived["waiting"]
    assert unarchived["pinned"] and unarchived["marked"] and unarchived["muteUntil"] == -1
    call("device.stop", ticket=ticket)
    assert call("maintenance.health")["integrity"]


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime:
        for scenario in (check_list, check_single_and_consent, check_third_and_roles, check_directory_only):
            with TemporaryDirectory() as home, workspace(home, create=True) as call:
                scenario(call, runtime)
        print("Archived snapshots, deltas, paging, pending and directory-only rows, consent and account isolation passed.")
