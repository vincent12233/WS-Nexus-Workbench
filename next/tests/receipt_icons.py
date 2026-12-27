"""Real desktop receipt labels and icons from an offline, synthetic linked phone."""
import re
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from device import SELF as MOBILE, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SELF, wait, watch


def seed(home, runtime):
    with workspace(home, create=True) as call:
        target = seed_private(call)
        phone = HistoryDevice(runtime).profile(MOBILE)
        ticket = call("device.probe", **grant(call), scope="all", me=MOBILE, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", ticket=ticket, scope="all", confirm=True, background=True)
        until(lambda: phone.commands("sync-settings"))
        at = int(time()) - 20
        for ack in range(-1, 5):
            phone.private(f"私聊 {ack}", outgoing=True, ack=ack, at=at + ack)
        wait(lambda: call("workspace.thread", **target), lambda page: len(page["messages"]) == 6)
        summary, = call("device.syncOverview", withFailures=True)["rows"]
        assert summary["failed"] == 1 and summary["unconfirmed"] == 0, summary
        args = {k: summary[k] for k in ("account", "role", "generation")}
        issue, = call("device.syncDetails", **args, failures=True)["rows"]
        assert issue["available"] and "私聊 -1" not in str(issue)
        nav = call("device.syncDetails", **args, failures=True, key=issue["key"], locate=True)
        messages = call("workspace.thread", **target)["messages"]
        assert nav["messageId"] == next(m["id"] for m in messages if m["text"] == "私聊 -1")
        call("device.stop", ticket=ticket)

        bind(call, "S", "support")
        group = Fixture(runtime)
        seat = open_seat(call, group, "S", "support", SELF)
        room = watch(call, seat, FIRST)
        group.incoming(FIRST, "无回执", outgoing=True, author="我", at=at)
        for ack in (2, 3, 4):
            group.incoming(FIRST, f"群聊 {ack}", outgoing=True, author="我", ack=ack, at=at + ack)
        wait(lambda: call("assistant.room", **room), lambda page: len(page["messages"]) == 4)
        call("device.stop", **seat)


def check(context, home):
    page, process, errors = connect(context, home)
    messages = page.locator(".messages .message")

    def icon(text, label, state):
        item = messages.filter(has_text=text).locator(".chat-receipt")
        expect(item).to_have_text(label)
        expect(item).to_have_attribute("data-state", state)
        return item.locator("svg").evaluate("el=>el.innerHTML")

    def color(state):
        return messages.locator(f".chat-receipt[data-state={state}]").first.evaluate(
            "el=>getComputedStyle(el).color")

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator("nav [data-page=chat]").click()
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        private = page.locator("[data-role=assistant] .live-row")
        group = page.locator("[data-role=support] .live-row")
        expect(private.locator(".chat-receipt")).to_have_attribute("aria-label", "已播放")
        expect(group.locator(".chat-receipt")).to_have_attribute("aria-label", "已有成员已读")
        expect(group.locator(".chat-receipt")).to_have_attribute("data-state", "member-read")
        expect(group.locator(".chat-receipt")).to_have_attribute("aria-description", re.compile("尚未确认全员已读"))
        private.click()
        failed = icon("私聊 -1", "平台报告失败", "failed")
        waiting = icon("私聊 0", "等待平台确认", "pending")
        sent = icon("私聊 1", "服务器已接收", "sent")
        received = icon("私聊 2", "已送达", "delivered")
        read = icon("私聊 3", "已读", "read")
        played = icon("私聊 4", "已播放", "played")
        assert received == read and len({failed, waiting, sent, read, played}) == 5
        for theme in ("切换至深色", "切换至浅色"):
            assert color("read") == color("played") != color("delivered")
            red, green, blue = map(int, re.findall(r"\d+", color("read")))
            assert blue > green > red
            assert color("failed") != color("pending")
            page.get_by_role("button", name=theme).click()
        page.get_by_role("button", name="四栏总览").click()
        group.click()
        unknown = icon("无回执", "已同步 · 无回执", "unknown")
        delivered = icon("群聊 2", "已有成员收到", "member-delivered")
        assert delivered == icon("群聊 3", "已有成员已读", "member-read")
        # A participant playback event is still only a partial group receipt.
        assert delivered == icon("群聊 4", "已有成员已读", "member-read")
        assert len({unknown, failed, read, delivered, played}) == 5
        assert color("member-delivered") != color("member-read")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=10)


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        seed(home, runtime)
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1366, height=800)), home)
        browser.close()
    print("PASS private, group participant and playback receipts, compact labels and both themes")
