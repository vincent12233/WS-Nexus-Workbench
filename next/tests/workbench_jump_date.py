"""Jump to the first message of a day in filed, unfiled and group chats. Synthetic devices and disposable data.

A day without messages leads to the next day that has some. Jumping never marks anything as read.
"""
from datetime import datetime, timedelta
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD
from device import OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, VIP, wait, watch
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
SIZE = 60
NOW = datetime.now().replace(microsecond=0)
# Nine in the morning, so that no daylight change or late run moves a message to another day.
START = {n: (NOW - timedelta(days=n)).replace(hour=9, minute=0, second=0) for n in (20, 10)}
day = lambda n: (NOW - timedelta(days=n)).strftime("%Y-%m-%d")


def fill(say):
    """The older day arrives last, as it does when a phone returns its history."""
    for n in (10, 20):
        for i in range(SIZE):
            say(f"{n}天前第{i}条", int((START[n] + timedelta(minutes=i)).timestamp()))
    say("刚刚的消息", int(time()))


def verify(call, runtime):
    target = seed_private(call)
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="all", includeArchived=True)
    ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, background=True, confirm=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    bind(call, "V", "vip")
    vip = Fixture(runtime)
    seat = open_seat(call, vip, "V", "vip", VIP)
    room, empty = watch(call, seat, FIRST), watch(call, seat, SECOND)
    pending = dict(account="A", phone=OTHER)

    fill(lambda text, at: device.private(text, at=at))
    fill(lambda text, at: device.private(text, at=at, phone=OTHER))
    fill(lambda text, at: vip.incoming(FIRST, text, at=at))
    total = 2 * SIZE + 1
    wait(lambda: call("assistant.pending", **pending)["total"], lambda n: n == total)
    wait(lambda: call("assistant.history", **target)["total"], lambda n: n == total)
    wait(lambda: call("assistant.room", **room, offset=100)["messages"], lambda rows: len(rows) == total - 100)

    def filed(value):
        found = call("assistant.history", **target, day=value)
        page = call("workspace.thread", **target, anchor=found["id"])["messages"]
        return found["day"], next(m["text"] for m in page if m["id"] == found["id"])

    def grouped(value):
        found = call("assistant.room", **room, op="day", day=value)
        page = call("assistant.room", **room, anchor=found["id"])["messages"]
        return found["day"], next(m["text"] for m in page if m["id"] == found["id"])

    def unfiled(value, **extra):
        found = call("assistant.pending", **pending, day=value, **extra)
        page = call("assistant.pending", **pending, offset=found["offset"], **extra)["rows"]
        return found["day"], next(m["body"] for m in page if m["id"] == found["id"])

    unread = call("assistant.room", **room)["unread"]
    for find in filed, grouped, unfiled:
        assert find(day(20)) == (day(20), "20天前第0条"), find
        assert find(day(10)) == (day(10), "10天前第0条")
        assert find(day(15)) == (day(10), "10天前第0条")
        assert find("2015-01-01") == (day(20), "20天前第0条")
        assert find("2099-01-01") == (datetime.now().strftime("%Y-%m-%d"), "刚刚的消息")
    # A page boundary frozen before the newest arrivals keeps its own offsets.
    boundary = call("assistant.pending", **pending)["latestPendingId"]
    device.private("后来的消息", phone=OTHER)
    wait(lambda: call("assistant.pending", **pending)["total"], lambda n: n == total + 1)
    assert unfiled(day(10), through=boundary) == (day(10), "10天前第0条")
    assert unfiled("2099-01-01", through=boundary)[1] == "刚刚的消息"
    assert unfiled("2099-01-01")[1] == "后来的消息"

    # Nothing to jump to, a damaged date and somebody else's conversation.
    assert call("assistant.room", **empty, op="day", day=day(10))["id"] == 0
    assert call("assistant.pending", account="A", phone="+12025550199", day=day(10))["id"] == 0
    for bad in "2026-02-30", "2026-1-1", "昨天":
        call("assistant.room", **room, op="day", day=bad, reject=True)
        call("assistant.history", **target, day=bad, reject=True)
        call("assistant.pending", **pending, day=bad, reject=True)
    call("assistant.room", **room, op="day", reject=True)
    call("assistant.room", **(room | dict(account="A", role="support")), op="day", day=day(10), reject=True)

    left = call("assistant.room", **room)["unread"]
    assert left == unread > 0, (left, unread, total)
    assert call("assistant.pending", **pending)["unread"]
    assert not device.commands("desktop-history")


def ui(home, binary, env):
    command = ["dotnet", str(binary), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], env=env, cwd=home, text=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
        html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
        with patch.object(desktop, "html", html):
            page, process, errors = desktop.connect(context, home, secure=True, test_command=[*command, "pipe"])
        page.set_default_timeout(15000)
        expect.set_options(timeout=12000)
        thread = page.locator(".direct-thread")
        rows = page.locator(".unified-list .live-row")
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        bubble = lambda text: thread.locator(".message").filter(has_text=text)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def jump(value, text):
            form = page.locator(".jump-date")
            form.get_by_label("跳到日期", exact=True).fill(value)
            button("跳到这天", form).click()
            expect(bubble(text)).to_be_in_viewport()

        def search():
            button("查找当前会话", thread).click()

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            button("解锁并进入").click()

            # Filed chat: the calendar is part of the history search.
            button("查看助理消息").click()
            rows.filter(has_text="测试联系人").click()
            expect(bubble("刚刚的消息")).to_be_in_viewport()
            expect(bubble("20天前第0条")).to_have_count(0)
            search()
            expect(button("跳到这天")).to_be_disabled()
            shot("day-private")
            jump(day(20), "20天前第0条")
            expect(page.locator("dialog[open]")).to_have_count(0)
            shot("day-private-found")
            thread.get_by_role("button", name="返回最新消息").click()
            expect(bubble("刚刚的消息")).to_be_in_viewport()

            # Unfiled chat: the page that holds the day is opened, and one click leads back.
            rows.filter(has_text=OTHER).click()
            expect(bubble("后来的消息")).to_be_in_viewport()
            search()
            thread.get_by_label("查找待关联消息", exact=True).fill("刚刚")
            expect(thread.locator(".message")).to_have_count(1)
            jump(day(15), "10天前第0条")
            expect(page.get_by_text("没有消息，已跳到之后最近的")).to_be_visible()
            expect(thread.get_by_label("查找待关联消息", exact=True)).to_have_value("")
            shot("day-unfiled")
            thread.get_by_role("button", name="返回最新消息").click()
            expect(bubble("后来的消息")).to_be_in_viewport()

            # Group chat, by keyboard.
            button("查看VIP消息").click()
            rows.filter(has_text="刚刚的消息").click()
            expect(bubble("刚刚的消息")).to_be_in_viewport()
            search()
            field = page.locator(".jump-date").get_by_label("跳到日期", exact=True)
            field.fill(day(20))
            field.press("Enter")
            expect(bubble("20天前第0条")).to_be_in_viewport()
            shot("day-group")
            page.set_viewport_size({"width": 760, "height": 640})
            expect(button("跳到这天", thread)).to_be_in_viewport(ratio=1)
            assert thread.evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("day-group-narrow")
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("day-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS jump to a day: filed, unfiled and group chats, missing days, boundaries, unread kept and keyboard")
