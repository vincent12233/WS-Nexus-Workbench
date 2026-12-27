"""Keep unseen pages, list positions and account-specific destinations across bursts."""
import shutil
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import connect, shots
from device import CONTACT, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, bind
from live_inbox import DAY, record, seed
from seat_online import wait
from waiting_send import pending, proof


def waiting_pages(call, runtime):
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True, media=True)
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="single", peer=CONTACT, media=True)
    ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, background=True, send=True, confirm=True)
    until(lambda: device.commands("add"))
    now = int(time())
    for i in range(56):
        device.private(str(i), key="BURST-" + str(i), at=now)
    read = lambda: call("chat.unread")["assistant"]
    wait(read, lambda n: n == 56, timeout=50)
    seen = [row["id"] for row in pending(call)["rows"] if row["unread"]]
    assert len(seen) == 50
    old = proof(call)
    device.private("Late", key="LATE", at=now-30)
    wait(read, lambda n: n == 57)
    assert call("assistant.waitingRead", **old, visible=seen)["stale"] and read() == 57
    assert not call("assistant.waitingRead", **proof(call), visible=seen)["stale"]
    assert read() == 7 and not any(row["unread"] for row in pending(call)["rows"])
    assert not call("assistant.waitingRead", **proof(call))["stale"] and read() == 7
    older = call("assistant.pending", account="A", phone=CONTACT, offset=50)
    assert len(older["rows"]) == 7 and all(row["unread"] for row in older["rows"])
    assert not call("assistant.waitingRead", **proof(call), visible=[r["id"] for r in older["rows"]])["stale"]
    assert read() == 0 and not pending(call)["unread"]
    group_customer(call, "延时附件", CONTACT)
    target, = call("workspace.snapshot")["contacts"]
    thread = dict(threadId=target["threadId"])
    # Older read messages alone must not satisfy the current unread count.
    device.emit("private-batch", texts=[dict(phone=CONTACT, key=f"HISTORY-{i}", at=now-200+i,
                                            outgoing=False, body=f"补收 {i}") for i in range(60)])
    wait(lambda: call("workspace.thread", **thread), lambda page: page["hasMore"])
    assert read() == 0
    device.emit("private-media", phone=CONTACT, key="FILE", outgoing=False, notify=True, at=now-500,
                mime="text/plain", name="late.txt", data="aGk=", caption="迟到附件")
    wait(read, lambda n: n == 1)
    device.private("又一条", key="LAST", at=now+1)
    wait(read, lambda n: n == 2)
    head = call("workspace.thread", **thread)
    assert head["messages"][-1]["id"] == head["latestInsert"]
    assert head["unreadAnchor"] and all(m["id"] != head["unreadAnchor"] for m in head["messages"])
    earlier = call("workspace.thread", **thread, before=head["messages"][0]["id"])
    assert any(m["id"] == head["unreadAnchor"] and m["filename"] == "late.txt" for m in earlier["messages"])
    call("workspace.read", **thread, lastId=head["lastId"], latestInsert=head["latestInsert"])
    assert read() == 0 and not call("workspace.thread", **thread)["unreadAnchor"]
    call("device.stop", ticket=ticket)


def sorted_columns(home, browser):
    seed(home)
    with workspace(home) as call:
        targets = []
        for i in range(30):
            key = dict(role="support", account="S", name=f"项目交流群 {i:02}")
            target = dict(**key, **call("assistant.room", op="create", **key))
            targets.append(target)
            record(call, target, "Neha", f"今天第 {i+1} 条")
        context = browser.new_context(offline=True, viewport=dict(width=1366, height=768))
        page, process, errors = connect(context, home)
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.get_by_role("button", name="解锁并进入", exact=True).click()
            page.locator("nav [data-page=chat]").click()
            page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
            col = page.locator(".live-column[data-role=support]")
            rows = col.locator(".live-row")
            expect(rows).to_have_count(36, timeout=15000)
            expect(rows.first).to_contain_text("项目交流群 29")
            pane = col.locator(".live-rows")
            pane.evaluate("el=>el.scrollTop=el.scrollHeight")
            expect(rows.last).to_be_in_viewport()
            current = rows.last.get_attribute("data-key")
            before = rows.last.bounding_box()["y"]
            record(call, targets[10], "Raj", "刚收到的新消息")
            expect(rows.first).to_contain_text("刚收到的新消息", timeout=15000)
            button = col.locator(".live-new")
            expect(button).to_be_visible()
            assert current == rows.last.get_attribute("data-key")
            assert abs(before-rows.last.bounding_box()["y"]) <= 1
            if shots:
                page.screenshot(path=shots/"live-burst.png")
            button.click()
            expect(rows.first).to_be_in_viewport()
            expect(button).to_have_count(0)
            rows.first.click()
            expect(page.locator(".messages")).to_contain_text("刚收到的新消息")
            # A manually pinned conversation in the detailed view must not displace
            # a new delivery from another contact in the overview.
            contact = call("workspace.snapshot", account="A")["contacts"][0]
            call("assistant.message", account="A", threadId=contact["threadId"], customerId=contact["id"], op="pinThread")
            page.get_by_text("四栏总览", exact=True).click()
            private = page.locator(".live-column[data-role=assistant] .live-row")
            expect(private.first).to_contain_text("Riya Shah")
            result = call("assistant.import", account="A", phone="0960010003", privateConfirmed=True,
                          rows=[dict(stamp=f"{DAY} 06:59", body=f"消息 {i}", direction="来信",
                                     external=f"QUEUE-{i}") for i in range(103)])
            assert result["linked"] == 103
            expect(private.first).to_contain_text("Aarav Patel", timeout=20000)
            expect(private.first.locator(".live-count")).to_have_text("103")
            expect(page.locator(".live-channels [data-role=assistant] .live-count")).to_have_text("107")
            private.first.click()
            more = page.get_by_text("还有未加载的未读消息 · 加载更早消息", exact=True)
            expect(more).to_be_visible()
            assert call("chat.unread")["assistant"] == 107
            more.click()
            expect(more).to_have_count(0)
            page.locator(".messages").evaluate("el=>el.scrollTop=el.scrollHeight")
            expect(page.locator(".live-channels [data-role=assistant] .live-count")).to_have_text("4", timeout=15000)
            assert call("chat.unread")["assistant"] == 4
            selected = call("workspace.snapshot", account="A")["contacts"]
            aarav = next(row for row in selected if row["name"] == "Aarav Patel")
            call("customers.archive", id=aarav["id"], version=aarav["version"], reason="并发封存")
            expect(page.locator(".chat-private .compose")).to_have_count(0, timeout=15000)
            expect(page.locator(".chat-private .person[aria-current=true]")).to_have_count(0)
            assert call("chat.unread")["assistant"] == 4
            assert not errors, errors
        finally:
            page.close()
            process.stdin.close()
            process.wait(timeout=10)
            context.close()


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call:
        waiting_pages(call, runtime)
    print("PASS stale read rejected, 50+7 pending messages acknowledged by visible page")
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        sorted_columns(home, browser)
        browser.close()
    print("PASS newest first, old rows reachable, scroll anchor and explicit return to top")
