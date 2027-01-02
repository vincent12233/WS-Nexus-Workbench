"""Star and pin on private messages, with and without a customer profile. Synthetic device and disposable data.

Both are marks of this workspace alone. Nothing is sent to the other person or to the phone.
"""
from base64 import b64encode
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD, group_chat
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice
from direct_groups import bind
from private_reactions import REACTION_DEVICE
from seat_online import wait
from workbench_media_core import run_fixture
from workbench_private_polls import card

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
LATER, OUTSIDE = "+12025550177", "+12025550178"
THIRD = "+12025550179"
IMAGE = b"\x89PNG\r\n\x1a\nimage"
OUTBOUND = ("send", "media-send", "desktop-react", "desktop-change")


def verify(call, runtime):
    for code, role in ("A", "assistant"), ("B", "assistant"), ("T", "third"):
        bind(call, code, role)
        call("assistant.authorize", account=code, role=role, archive=True, media=True)
    person = group_chat(call, "陈女士", OTHER)
    generation = grant(call, "A")["generation"]
    device = HistoryDevice(runtime).profile(SELF)
    scope = dict(scope="all", media=True)
    ticket = call("device.probe", **grant(call, "A"), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    at = int(time()) - 9000

    filed = dict(role="assistant", account="A", phone=OTHER, threadId=person["threadId"], customerId=person["id"], generation=generation)
    unfiled = dict(role="assistant", account="A", phone=CONTACT, waiting=True, generation=generation)

    def page(target, **extra):
        if not target.get("waiting"):
            return call("workspace.thread", **target, **extra)
        return call("assistant.pending", account=target["account"], phone=target["phone"], **extra)

    def rows(target):
        found = page(target)
        return {m.get("text", m.get("body")): m for m in found.get("messages", found.get("rows"))}

    pins = lambda target: [p["text"] for p in page(target)["pins"]]

    def found(target, kind):
        if target.get("waiting"):
            result = page(target, kind=kind)
            return [m["body"] for m in result["rows"]], result["total"]
        result = call("assistant.history", account="A", threadId=target["threadId"], kind=kind)
        return [m["text"] for m in result["rows"]], result["total"]

    def mark(message, op, value=True, target=None, **extra):
        return call("workbench.mark", **(target | dict(op=op, messageId=message["id"], value=value) | extra))

    def change(key, text="", phone=CONTACT):
        device.emit("desktop-change", phone=phone, id=key, outgoing=False, at=int(time()),
                    **(dict(change="edit", body=text) if text else dict(change="revoke")))

    texts = ["周五十点开会", "会议室改到三楼", "请带电脑", "收到"]
    for target, prefix in (filed, "F"), (unfiled, "U"):
        phone = target["phone"]
        for index, text in enumerate(texts):
            device.private(text, phone=phone, key=prefix + str(index), at=at + index)
        wait(lambda: rows(target), lambda r: set(texts) <= set(r))
        one, two, three, four = (rows(target)[text] for text in texts)
        assert not one["star"] and not one["pin"] and page(target)["pins"] == []

        # A repeated click changes nothing, and each mark is independent.
        assert mark(one, "star", target=target) == dict(id=one["id"], star=True, pin=False, pins=[])
        mark(one, "star", target=target)
        mark(two, "pin", target=target)
        mark(one, "pin", target=target)
        result = mark(one, "pin", target=target)
        assert result["star"] and result["pin"] and [p["text"] for p in result["pins"]] == texts[1::-1]
        assert pins(target) == texts[1::-1] and rows(target)[texts[0]]["star"] and not rows(target)[texts[1]]["star"]
        assert found(target, "star") == ([texts[0]], 1) and found(target, "pin") == (texts[1::-1], 2)

        # Three pins at most in one conversation.
        mark(three, "pin", target=target)
        mark(four, "pin", target=target, reject=True)
        mark(one, "pin", False, target=target)
        mark(four, "pin", target=target)
        assert pins(target) == texts[:0:-1] and rows(target)[texts[0]]["star"]

        # An edit keeps a mark and shows the new text. A recall removes it for good.
        change(prefix + "2", "请带电脑和证件", phone)
        wait(lambda: pins(target), lambda p: p == ["收到", "请带电脑和证件", "会议室改到三楼"])
        change(prefix + "3", phone=phone)
        wait(lambda: pins(target), lambda p: p == ["请带电脑和证件", "会议室改到三楼"])
        for op in ("star", "pin"):
            mark(four, op, target=target, reject=True)

    # Marks belong to a visible message of this very conversation and to the present account binding.
    own, other = rows(filed)[texts[0]], rows(unfiled)[texts[0]]
    for bad in (dict(generation=generation + 1), dict(generation=None), dict(role="third"), dict(role="support"), dict(role=None), dict(account="B"),
                dict(phone=OUTSIDE), dict(phone=SELF), dict(messageId=0), dict(value="yes"), dict(value=None)):
        for target, message in (filed, own), (unfiled, other):
            mark(message, "star", **(dict(target=target, value=False) | bad), reject=True)
    for op in ("reaction", "read", None):
        mark(own, op, target=filed, reject=True)
    mark(own, "star", False, target=filed, customerId=person["id"] + 1, reject=True)
    mark(own, "star", False, target=filed, waiting=True, reject=True)
    mark(other, "star", False, target=unfiled, waiting=False, reject=True)
    mark(other, "star", False, target=unfiled, threadId=person["threadId"], reject=True)
    device.private("另一个号码", phone=OUTSIDE, key="X")
    stranger = wait(lambda: rows(unfiled | dict(phone=OUTSIDE)), lambda r: r)["另一个号码"]
    mark(stranger, "star", target=unfiled, reject=True)
    assert found(filed, "star") == ([texts[0]], 1) and found(unfiled, "star") == ([texts[0]], 1)
    assert not rows(unfiled | dict(phone=OUTSIDE))["另一个号码"]["star"]

    # An old pin stays reachable by its page in an unfiled chat.
    for n in range(56):
        device.private(f"第{n}条", key=f"N{n}", at=at + 100 + n)
    wait(lambda: rows(unfiled), lambda r: "第55条" in r)
    second = next(p for p in page(unfiled)["pins"] if p["text"] == texts[1])
    place = page(unfiled, anchor=second["id"])
    assert place["offset"] == 50 and second["id"] in [m["id"] for m in page(unfiled, offset=place["offset"])["rows"]]
    for bad in (dict(anchor=stranger["id"]), dict(anchor=second["id"], phone=OUTSIDE), dict(anchor=99999)):
        call("assistant.pending", **(dict(account="A", phone=CONTACT) | bad), reject=True)

    # Filing the chat moves the marks with the messages, also next to a file.
    device.emit("private-media-offer", key="PIC", token="PIC", phone=CONTACT, outgoing=False)
    assert until(lambda: device.commands("media-fetch"))[0]["allow"]
    device.emit("private-media", phone=CONTACT, at=at + 400, outgoing=False, key="PIC", caption="", name="photo.png",
                data=b64encode(IMAGE).decode(), mime="image/png", notify=True)
    picture = wait(lambda: page(unfiled)["rows"][0], lambda m: m["filename"] == "photo.png")
    mark(picture, "star", target=unfiled)
    mark(picture, "pin", target=unfiled)
    assert page(unfiled)["pins"][0]["filename"] == "photo.png"
    customer = group_chat(call, "后来建档", CONTACT)
    linked = dict(unfiled, waiting=False, threadId=customer["threadId"], customerId=customer["id"])
    del linked["waiting"]
    assert [p["filename"] or p["text"] for p in page(linked)["pins"]] == ["photo.png", "请带电脑和证件", "会议室改到三楼"]
    assert found(linked, "star")[1] == 2
    mark(picture, "star", False, target=unfiled, reject=True)
    change("U1")
    wait(lambda: len(page(linked)["pins"]), lambda n: n == 2)

    # A third-party chat works alike, and no mark needs a connection.
    call("device.stop", ticket=ticket)
    moved = page(linked)["pins"][1]
    assert mark(moved, "pin", False, target=linked)["pins"][0]["filename"] == "photo.png"
    third, own = HistoryDevice(runtime).profile(THIRD), dict(scope="all", role="third")
    ticket = call("device.probe", **grant(call, "T"), **own, me=THIRD, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **own, ticket=ticket, confirm=True, background=True)
    until(lambda: third.commands("sync-settings"))
    third.emit("archive-ready")
    third.private("三方来信", phone=OTHER, key="T1")
    third.private("未建档的三方来信", phone=OUTSIDE, key="T2")
    base = dict(role="third", account="T", generation=grant(call, "T")["generation"])
    linked_row = lambda: [c for c in call("workspace.snapshot", role="third")["contacts"] if c["account"] == "T"]
    thread = wait(linked_row, lambda r: r)[0]["threadId"]
    chats = (dict(base, phone=OTHER, threadId=thread, customerId=person["id"]), "三方来信"), (dict(base, phone=OUTSIDE, waiting=True), "未建档的三方来信")
    for target, text in chats:
        message = wait(lambda: rows(target), lambda r: text in r)[text]
        assert mark(message, "pin", target=target)["pins"][0]["text"] == text
        mark(message, "pin", target=target, role="assistant", reject=True)
    call("device.stop", ticket=ticket)
    assert pins(filed) == ["请带电脑和证件", "会议室改到三楼"]
    assert not [c for c in OUTBOUND if device.commands(c) or third.commands(c)]
    assert call("maintenance.health")["integrity"]
    call("desk.save", revision=0, options={"start": "chat"})
    device = HistoryDevice(runtime).profile(SELF)
    ticket = call("device.probe", **grant(call, "A"), **scope, me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    wait(lambda: call("device.poll", ticket=ticket), lambda r: r["phase"] == "online")


def ui(home, binary, env):
    device = HistoryDevice(binary.parent / "Device").profile(SELF)
    command = ["dotnet", str(binary), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], env=env, cwd=home, text=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
        html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
        with patch.object(desktop, "html", html):
            page, process, errors = desktop.connect(context, home, secure=True, test_command=[*command, "pipe"])
        page.set_default_timeout(20000)
        expect.set_options(timeout=12000)
        desk = page.locator(".direct-desk")
        thread = desk.locator(".direct-thread")
        banner = thread.get_by_role("region", name="本机置顶消息", exact=True)
        draft = thread.get_by_label("回复草稿", exact=True)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        bubble = lambda text: thread.locator("[data-live-id]").filter(has_text=text).last

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def act(text, name):
            row = bubble(text)
            row.hover()
            button(name, row).click()

        def chat(phone, prefix, count, name):
            early = f"*{name}* 合同写好后发到邮箱，地址见名片"
            start = int(time()) - 3000
            device.private(early, phone=phone, key=prefix + "EARLY", at=start)
            for n in range(count):
                device.private(f"{name} {n}", phone=phone, key=f"{prefix}{n}", at=start + 1 + n)
            desk.locator(".live-row").filter(has_text=f"{name} {count - 1}").click()
            last = f"{name} {count - 1}"
            expect(bubble(last)).to_be_visible()
            return last

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            # A saved login only resumes while the network is up.
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            expect(desk).to_be_visible()
            for _ in range(300):
                if device.commands("sync-settings"):
                    break
                page.wait_for_timeout(50)
            device.emit("archive-ready")

            # An unfiled chat: mark, leave the newest page, and come back to an old pin.
            last = chat(LATER, "W", 54, "报价")
            expect(banner).to_have_count(0)
            act(last, "星标消息")
            expect(bubble(last).get_by_role("img", name="已星标", exact=True)).to_be_visible()
            bubble("报价 40").scroll_into_view_if_needed()
            pane = thread.locator(".messages")
            before = pane.evaluate("el => el.scrollTop")
            act("报价 40", "置顶消息")
            expect(banner).to_contain_text("Test 77")
            expect(banner).to_contain_text("报价 40")
            after = pane.evaluate("el => el.scrollTop")
            assert before > 0 and abs(after - before) < 60, (before, after)
            button("更早的消息", thread).click()
            act("合同写好后", "置顶消息")
            expect(banner).to_contain_text("1/2")
            shot("unfiled-older")
            button("返回最新消息", thread).or_(thread.locator(".chat-latest")).last.click()
            expect(bubble(last)).to_be_visible()
            if draft.count():
                draft.fill("稍后回复您")
            banner.locator(".pinned-open").click()
            expect(banner).to_contain_text("2/2")
            banner.locator(".pinned-open").click()
            expect(bubble("合同写好后")).to_be_in_viewport()
            shot("unfiled-jump")
            thread.locator(".chat-latest").last.click()
            expect(bubble(last)).to_be_visible()
            button("查找当前会话", thread).click()
            category = thread.get_by_label("历史类别", exact=True)
            category.select_option(label="星标")
            expect(thread.locator("[data-live-id]")).to_have_count(1)
            act(last, "取消星标")
            expect(thread.locator("[data-live-id]")).to_have_count(0)
            expect(thread.locator(".messages")).to_contain_text("没有匹配的消息")
            category.select_option(label="置顶")
            expect(thread.locator("[data-live-id]")).to_have_count(2)
            button("查找当前会话", thread).click()
            button("取消当前置顶", banner).click()
            expect(banner).to_contain_text("合同写好后")
            expect(banner.locator("small")).to_have_count(0)

            # A filed chat: the same marks, and an open draft stays.
            last = chat(OTHER, "C", 104, "进度")
            expect(banner).to_contain_text("陈女士")
            expect(banner).to_contain_text("请带电脑和证件")
            device.private("周六去哪里？", phone=OTHER, key="POLL", at=int(time()), poll=card("周六去哪里？"))
            act("周六去哪里？", "置顶消息")
            expect(banner).to_contain_text("投票：周六去哪里？")
            expect(banner).to_contain_text("1/3")
            act(last, "置顶消息")
            expect(page.get_by_text("每个会话最多置顶 3 条消息，请先取消一条。")).to_be_visible()
            act(last, "星标消息")
            expect(bubble(last).get_by_role("img", name="已星标", exact=True)).to_be_visible()
            shot("filed")
            for index in ("2/3", "3/3"):
                banner.locator(".pinned-open").click()
                expect(banner).to_contain_text(index)
            banner.locator(".pinned-open").click()
            expect(bubble("会议室改到三楼")).to_be_in_viewport()
            expect(banner).to_contain_text("1/3")
            shot("filed-jump")
            # A recall on the phone clears the banner of an open conversation.
            thread.locator(".chat-latest").last.click()
            expect(bubble(last)).to_be_visible()
            device.emit("desktop-change", phone=OTHER, id="POLL", outgoing=False, change="revoke", at=int(time()))
            expect(banner).not_to_contain_text("周六去哪里？")
            expect(banner).to_contain_text("1/2")
            page.set_viewport_size({"width": 760, "height": 620})
            bubble(last).hover()
            assert bubble(last).locator(".direct-actions").evaluate(
                "el => el.getBoundingClientRect().left >= el.closest('.messages').getBoundingClientRect().left")
            assert banner.evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("narrow")
            page.set_viewport_size({"width": 1440, "height": 900})
            button("切换至深色").click()
            shot("dark")
            for _ in range(2):
                button("取消当前置顶", banner).click()
                page.wait_for_timeout(300)
            expect(banner).to_have_count(0)
            assert not [c for c in OUTBOUND if device.commands(c)]
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1300:], errors)
            shot("error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, REACTION_DEVICE, after=ui)
    print("PASS private stars and pins: limit, categories, isolation, edit, recall, filing, older pages, offline use and banner")
