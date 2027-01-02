"""Start a private chat by typing a number. Synthetic device and disposable data.

WhatsApp is asked once about the one number. Opening a chat files no customer and sends nothing.
"""
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD, group_customer
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice
from direct_groups import bind
from private_reactions import REACTION_DEVICE
from seat_online import wait
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
THIRD = "+12025550179"
NEW, TYPO, FILED, MOVED, LATER = (f"+120255501{n}" for n in (60, 61, 62, 63, 64))
SENDS = ("send", "media-send", "desktop-read", "desktop-presence")


def asked(device):
    return device.commands("desktop-number")


def answer(device, command, registered=True, number=None, **fields):
    device.emit("desktop-number", **(dict(request=command["request"], phone=command["phone"], result="ok", registered=registered,
                                          number=(number or command["phone"]) if registered else "") | fields))


def online(call, runtime, code, role, phone, **extra):
    device = HistoryDevice(runtime).profile(phone)
    scope = dict(scope="all", role=role) | extra
    ticket = call("device.probe", **grant(call, code), **scope, me=phone, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=role == "assistant")
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    wait(lambda: call("device.poll", ticket=ticket), lambda r: r["phase"] == "online" and not r.get("archiveWaiting"))
    return device


def verify(call, runtime):
    for code, role in ("A", "assistant"), ("T", "third"):
        bind(call, code, role)
        call("assistant.authorize", account=code, role=role, archive=True, media=True)
    customers = lambda: call("workspace.snapshot")["customerCount"]
    filed = group_customer(call, "已有客户", FILED)
    phones = {"A": SELF, "T": THIRD}

    def scenario(code, role, device):
        def base(phone):
            row = next(r for r in call("device.list")["rows"] if r["account"] == code)
            return dict(account=code, role=role, phone=phone, generation=row["generation"],
                        connection=row["ticket"], approval=row["approval"])

        def begin(phone, **change):
            before = len(asked(device))
            args = base(phone) | change
            request = call("workbench.newChat", **args)["request"]
            command = until(lambda: asked(device)[before:])[0]
            assert command["phone"] == phone and "text" not in command
            return dict(args, request=request), command

        def finish(args):
            return wait(lambda: call("workbench.newChat", **args), lambda r: "request" not in r)

        page = lambda phone, **extra: call("assistant.pending", account=code, role=role, phone=phone, **extra)
        listed = lambda **extra: [r["phone"] for r in call("assistant.coverage", kind="inbox", account=code, role=role,
                                                            query="", offset=0, draftPreview=True, **extra)["rows"]]
        known = customers()

        # Nothing is asked for an unsafe number or a changed connection.
        for bad in (dict(phone=phones[code]), dict(phone=SELF), dict(phone=NEW[1:]), dict(phone="+0" + NEW[1:]),
                    dict(phone=NEW + "x"), dict(phone=""), dict(connection="0" * 32), dict(approval=99), dict(generation=0),
                    dict(role="third" if role == "assistant" else "assistant"), dict(role="support"), dict(account="B"), dict(request="0" * 32)):
            call("workbench.newChat", **(base(NEW) | bad), reject=True)
        call("maintenance.exclude", phone=TYPO)
        call("workbench.newChat", **base(TYPO), reject=True)
        call("maintenance.exclude", phone=TYPO, remove=True)
        assert not asked(device)

        # No account, another spelling, and answers that are unclear open nothing.
        args, command = begin(NEW)
        answer(device, command, registered=False)
        assert finish(args) == dict(missing=True)
        args, command = begin(NEW)
        answer(device, command, number=TYPO)
        assert finish(args) == dict(number=TYPO)
        for fields in (dict(result="unavailable"), dict(registered="yes"), dict(number="someone"), dict(phone=TYPO)):
            args, command = begin(NEW)
            answer(device, command, **fields)
            wait_error(call, args)
        args, command = begin(NEW)
        call("workbench.newChat", request=args["request"], cancel=True)
        answer(device, command)
        call("workbench.newChat", **args, reject=True)
        sender = dict(ticket=base(NEW)["connection"], account=code, role=role, phone=phones[code], peer=NEW, confirm=True, waiting=True,
                      approval=base(NEW)["approval"], generation=base(NEW)["generation"], latestPendingId=0, replyHead=0)
        call("device.enableSend", **sender, reject=True)
        assert not page(NEW)["newChat"] and page(NEW)["composer"] is None

        # A confirmed number opens an empty chat. Only a draft or a message keeps it.
        args, command = begin(TYPO)
        answer(device, command)
        assert finish(args)["waiting"] and page(TYPO)["newChat"]
        args, command = begin(NEW)
        answer(device, command)
        opened = finish(args)
        assert opened == dict(waiting=True, phone=NEW, generation=args["generation"])
        assert call("workbench.newChat", **base(NEW)) == opened
        assert not page(TYPO)["newChat"] and page(TYPO)["composer"] is None
        state = page(NEW)
        assert state["newChat"] and state["total"] == 0 and state["composer"]["canReplyText"]
        assert NEW not in listed() and customers() == known

        # The usual grant and the one-by-one review still stand before the first message.
        draft = dict(account=code, role=role, phone=NEW, generation=args["generation"])
        call("assistant.waitingDraft", **draft, text="您好，这是报价单", expectedDraft="", expectedFile="")
        assert listed() == [NEW] and NEW in listed(draftOnly=True)
        count, = [r for r in call("workspace.snapshot", role=role)["privateCounts"] if r["account"] == code]
        assert count["directory"] == 1 and count["waiting"] == 0, count
        proof = dict(draft, waiting=True, connection=args["connection"], approval=args["approval"], latestPendingId=0, replyHead=0,
                     expectedDraft="您好，这是报价单", expectedFile="", expectedSender=phones[code])
        call("send.prepare", **proof, reject=True)
        for bad in (dict(peer=TYPO), dict(peer=CONTACT), dict(replyHead=1), dict(generation=0), dict(confirm=False)):
            call("device.enableSend", **(sender | bad), reject=True)
        call("device.enableSend", **sender)
        proof["approval"] = base(NEW)["approval"]
        for bad in (dict(phone=TYPO), dict(latestPendingId=1), dict(expectedDraft="别的内容"), dict(expectedSender=NEW)):
            call("send.prepare", **(proof | bad), reject=True)
        review = call("send.prepare", **proof)
        assert review["phone"] == NEW and not device.commands("send")
        call("send.start", **proof, operation=review["operation"], confirm=True)
        sent, = until(lambda: device.commands("send"))
        assert sent["phone"] == NEW and sent["text"] == "您好，这是报价单"
        device.private(sent["text"], phone=NEW, key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])
        state = wait(lambda: page(NEW), lambda p: p["total"] == 1 and not p["composer"]["draft"])
        assert not state["newChat"] and state["composer"]["canReplyText"] and customers() == known
        return base, begin, finish, page

    device = online(call, runtime, "A", "assistant", SELF, media=True)
    base, begin, finish, page = scenario("A", "assistant", device)

    # A filed customer without a chat on this account gets one. No second profile appears.
    args, command = begin(FILED)
    answer(device, command)
    thread = finish(args)["threadId"]
    opened, = [c for c in call("workspace.snapshot", role="assistant")["contacts"] if c["threadId"] == thread]
    assert opened["id"] == filed["id"] and opened["account"] == "A" and customers() == 1
    before = len(asked(device))
    assert call("workbench.newChat", **base(FILED)) == dict(threadId=thread) and len(asked(device)) == before

    # Filing the number later moves the draft, and an open chat follows.
    args, command = begin(MOVED)
    answer(device, command)
    generation = finish(args)["generation"]
    call("assistant.waitingDraft", account="A", role="assistant", phone=MOVED, generation=generation, text="稍后发送", expectedDraft="", expectedFile="")
    group_customer(call, "新建客户", MOVED)
    moved = page(MOVED, lastPendingId=0, directoryGeneration=generation)
    linked = moved["linkedThread"]
    assert linked and call("workspace.thread", threadId=linked)["draft"] == "稍后发送" and not moved["newChat"]
    assert not page(MOVED, lastPendingId=0, directoryGeneration=generation - 1)["linkedThread"]

    # Withdrawing the archive permission closes an unused start.
    args, command = begin(LATER)
    answer(device, command)
    assert finish(args)["waiting"] and page(LATER)["newChat"]
    logs = str(call("workspace.snapshot").get("logs", ""))
    assert LATER not in logs
    call("assistant.authorize", account="A", role="assistant", archive=False, media=False)
    call("workbench.newChat", **args, reject=True)
    call("assistant.authorize", account="A", role="assistant", archive=True, media=True)
    assert not page(LATER)["newChat"]
    for row in call("device.list")["rows"]:
        call("device.stop", ticket=row["ticket"])

    third = online(call, runtime, "T", "third", THIRD)
    scenario("T", "third", third)
    for row in call("device.list")["rows"]:
        call("device.stop", ticket=row["ticket"])
    assert not device.commands("desktop-read") and not third.commands("desktop-read")
    assert call("maintenance.health")["integrity"]
    call("desk.save", revision=0, options={"start": "chat"})
    online(call, runtime, "A", "assistant", SELF, media=True)


def wait_error(call, args):
    """Poll until the lookup fails. An opened chat is a failure of the test."""
    for _ in range(200):
        try:
            result = call("workbench.newChat", **args)
        except AssertionError as error:
            assert "暂时无法核实" in str(error), error
            return
        assert list(result) == ["request"], result
    raise AssertionError("the lookup never failed")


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
        modal = page.locator("dialog[open]").last
        draft = thread.get_by_label("回复草稿", exact=True)
        number = modal.get_by_label("对方号码", exact=True)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        check = lambda: button("核实并打开聊天", modal)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def lookup(before):
            for _ in range(200):
                if found := asked(device)[before:]:
                    return found[0]
                page.wait_for_timeout(50)
            raise AssertionError("no lookup")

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

            button("发起新聊天", desk).click()
            expect(number).to_be_focused()
            expect(check()).to_be_disabled()
            number.fill("(202) 555-0170")
            check().click()
            expect(modal.get_by_role("alert")).to_contain_text("国家区号")
            assert not asked(device)
            # A number that is not on WhatsApp stays in the field for correction.
            number.fill("+1 (202) 555-0171")
            number.press("Enter")
            expect(button("正在核实…", modal)).to_be_disabled()
            shot("checking")
            answer(device, lookup(0), registered=False)
            expect(modal.get_by_role("alert")).to_contain_text("没有使用 WhatsApp")
            # An edit during a lookup drops the late answer.
            number.fill("+12025550172")
            check().click()
            late = lookup(1)
            number.fill("+1 202 555 0170")
            answer(device, late)
            expect(check()).to_be_enabled()
            expect(modal).to_be_visible()
            check().click()
            answer(device, lookup(2), number="+12025550173")
            expect(number).to_have_value("+12025550173")
            expect(modal.get_by_role("alert")).to_contain_text("核对")
            expect(modal).to_be_visible()
            shot("other-number")
            check().click()
            answer(device, lookup(3))
            expect(modal).not_to_be_visible()
            expect(thread).to_contain_text("+12025550173")
            expect(thread).to_contain_text("还没有消息")
            expect(draft).to_be_editable()
            shot("opened")
            assert not device.commands("send")

            # The first message takes the usual grant and the one-by-one review.
            draft.fill("您好，报价单已准备好")
            expect(desk.locator(".live-row").filter(has_text="+12025550173")).to_be_visible()
            shot("draft")
            button("在线发送", thread).click()
            button("开启本次回复并预览", modal).click()
            expect(modal.locator(".chat-routing")).to_contain_text("+12025550173")
            expect(modal.get_by_label("待发送内容")).to_have_value("您好，报价单已准备好")
            shot("review")
            assert not device.commands("send")
            button("确认发送这一条", modal).click()
            sent, = until(lambda: device.commands("send"))
            assert sent["phone"] == "+12025550173"
            device.private(sent["text"], phone=sent["phone"], key=sent["id"], outgoing=True, ack=2)
            device.emit("private-sent", id=sent["id"])
            expect(draft).to_have_value("")
            expect(thread.locator(".message").filter(has_text="报价单已准备好")).to_have_count(1)
            expect(thread).not_to_contain_text("还没有消息")

            # A chat with only outgoing messages opens for replies after the same lookup.
            device.private("手机发出的消息", phone=OTHER, key="OUT", outgoing=True, ack=2, at=int(time()))
            desk.locator(".live-row").filter(has_text="手机发出的消息").click()
            expect(thread).to_contain_text("收到对方来信后即可回复")
            expect(button("在线发送", thread)).to_have_count(0)
            notice = thread.get_by_text("收到对方来信后即可回复")
            assert notice.evaluate("el => el.offsetWidth > 200 && el.offsetHeight < 80")
            shot("outbound-only")
            button("核实号码后发消息", thread).click()
            expect(number).to_have_value(OTHER)
            check().click()
            answer(device, lookup(4))
            expect(modal).not_to_be_visible()
            expect(draft).to_be_editable()
            expect(thread).to_contain_text("手机发出的消息")
            expect(button("核实号码后发消息", thread)).to_have_count(0)

            # So does a chat the phone listed without any message yet.
            device.emit("private-directory", chats=[dict(phone="+12025550175", at=int(time()))])
            desk.locator(".live-row").filter(has_text="+12025550175").click()
            expect(draft).to_have_count(0)
            button("核实号码后发消息", thread).click()
            check().click()
            answer(device, lookup(5))
            draft.fill("第一条消息")
            button("在线发送", thread).click()
            expect(modal.get_by_label("待发送内容")).to_have_value("第一条消息")
            expect(modal.locator(".chat-routing")).to_contain_text("+12025550175")
            shot("directory-review")
            button("确认发送这一条", modal).click()
            until(lambda: len(device.commands("send")) == 2)
            first = device.commands("send")[1]
            assert first["phone"] == "+12025550175"
            device.private(first["text"], phone=first["phone"], key=first["id"], outgoing=True, ack=2)
            device.emit("private-sent", id=first["id"])
            expect(draft).to_have_value("")

            # A full number in the list search offers the same check, and a listed chat needs none.
            search = desk.get_by_label("搜索全部会话", exact=True)
            offer = desk.locator(".chat-with")
            search.fill("(202) 555-0176")
            expect(desk.get_by_text("请在号码前加上 + 和国家区号")).to_be_visible()
            expect(offer).to_have_count(0)
            search.fill("+1 202-555-0175")
            expect(desk.locator(".live-row").filter(has_text="第一条消息")).to_be_visible()
            expect(offer).to_have_count(0)
            search.fill("+1 (202) 555-0176")
            expect(offer).to_contain_text("+12025550176")
            expect(desk.locator(".live-row")).to_have_count(1)
            shot("search")
            search.press("Enter")
            page.wait_for_timeout(300)
            expect(modal).not_to_be_visible()
            assert len(asked(device)) == 6
            search.press("ArrowDown")
            expect(offer).to_be_focused()
            page.keyboard.press("Enter")
            expect(number).to_have_value("+12025550176")
            answer(device, lookup(6), registered=False)
            expect(modal.get_by_role("alert")).to_contain_text("没有使用 WhatsApp")
            shot("search-missing")
            page.keyboard.press("Escape")
            expect(modal).not_to_be_visible()
            expect(search).to_have_value("+1 (202) 555-0176")
            offer.click()
            answer(device, lookup(7))
            expect(modal).not_to_be_visible()
            expect(thread).to_contain_text("+12025550176")
            expect(thread).to_contain_text("还没有消息")
            expect(draft).to_be_editable()
            expect(search).to_have_value("")
            expect(desk.locator(".live-row").filter(has_text="第一条消息")).to_be_visible()
            shot("search-opened")

            # Closing the dialog drops the lookup, and a narrow or dark window keeps it usable.
            page.set_viewport_size({"width": 760, "height": 620})
            button("切换至深色").click()
            button("发起新聊天", desk).click()
            number.fill("+12025550174")
            assert modal.evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("narrow-dark")
            check().click()
            last = lookup(8)
            page.keyboard.press("Escape")
            expect(modal).not_to_be_visible()
            answer(device, last)
            page.wait_for_timeout(500)
            expect(thread).not_to_contain_text("+12025550174")
            assert len(device.commands("send")) == 2 and not device.commands("media-send")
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
    print("PASS new chat by number: one lookup, no profile, draft, grant, review, filing, third account and dialog")
