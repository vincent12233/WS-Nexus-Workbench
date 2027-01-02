"""Direct workbench, isolated third-party inbox and synthetic Baileys device."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF, poll
from device_direct import temporary_device
from device_history import HistoryDevice
from private_reactions import REACTION_DEVICE
from third_online import configure
from workbench_modes import workbench


def check(context, home, runtime, shots):
    with workspace(home, create=True) as call:
        access = configure(call, "device")
        call("customers.save", phone=OTHER, name="已关联客户", channel="客户中心")
        HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="all", media=True, includeArchived=True)
        ticket = call("device.probe", **access, **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, role="third", ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat", "enterSends": True})

    device = HistoryDevice(runtime).profile(SELF)
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    draft = thread.get_by_label("回复草稿", exact=True)
    dialog = page.locator("dialog[open]").last

    def button(name, area=thread):
        return area.get_by_role("button", name=name, exact=True)

    def shot(name):
        if shots:
            page.screenshot(animations="disabled", path=str(shots / (name + ".png")))

    def command(action, number=1):
        for _ in range(300):
            rows = device.commands(action)
            if len(rows) >= number:
                return rows[number - 1]
            page.wait_for_timeout(50)
        raise AssertionError((action, number))

    def open_chat(text, phone):
        desk.locator(".live-row").filter(has_text=text).click()
        expect(thread.locator(".message").filter(has_text=text)).to_have_count(1)
        expect(thread.locator(".live-route")).to_contain_text("三方 T")
        expect(thread.locator(".live-route")).to_contain_text(SELF)
        expect(thread.locator(".live-route")).to_contain_text(phone)
        expect(draft).to_be_editable()
        for name in ["添加草稿图片", "本机双语翻译", "记录来信"]:
            expect(button(name)).to_have_count(0)

    def review(text, phone, sent):
        expect(dialog.get_by_label("待发送内容")).to_have_value(text)
        expect(dialog.locator(".chat-routing")).to_contain_text("三方账号 T")
        expect(dialog.locator(".chat-routing")).to_contain_text(SELF)
        expect(dialog.locator(".chat-routing")).to_contain_text(phone)
        assert len(device.commands("send")) == sent

    def submit(text, phone, number):
        review(text, phone, number-1)
        button("确认发送这一条", dialog).click()
        sent = command("send", number)
        assert sent["phone"] == phone and sent["text"] == text and not sent.get("quote"), sent
        device.private(text, phone=phone, key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])
        expect(draft).to_have_value("")
        expect(thread.locator(".message.outgoing").filter(has_text=text)).to_have_count(1)
        assert len(device.commands("send")) == number

    try:
        page.evaluate("""() => {
            const dispatch = window.dispatch
            window.privateOps = []
            window.dispatch = req => {
                if (['device.enableSend','send.prepare','send.start','send.resolve','workspace.read',
                     'assistant.waitingRead'].includes(req.action)) window.privateOps.push([req.action, req.args])
                return dispatch(req)
            }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        expect(desk).to_be_visible()
        command("sync-settings")
        device.emit("archive-ready")
        button("查看三方消息", desk).click()
        device.private("Only outgoing", phone="+12025550126", key="OUT", outgoing=True, ack=2)
        desk.locator(".live-row").filter(has_text="Only outgoing").click()
        expect(thread).to_contain_text("确认此三方账号已收到对方来信")
        expect(draft).to_have_count(0)
        expect(button("在线发送")).to_have_count(0)
        device.private("Pending question", key="PENDING")
        device.private("Linked question", key="LINKED", phone=OTHER)
        open_chat("Pending question", CONTACT)
        draft.fill("First reply")
        draft.dispatch_event("keydown", dict(key="Enter", isComposing=True, bubbles=True))
        expect(dialog).not_to_be_visible()
        button("在线发送").click()
        expect(dialog).to_contain_text("三方 T")
        expect(dialog).to_contain_text("已读跟随消息设置")
        expect(dialog.get_by_label("允许本次连接发送附件")).to_have_count(0)
        button("返回会话", dialog).click()
        assert not page.evaluate("window.privateOps.some(([name])=>name==='device.enableSend')")
        draft.press("Enter")
        button("开启本次回复并预览", dialog).click()
        review("First reply", CONTACT, 0)
        shot("third-waiting-review")
        button("保留草稿", dialog).click()
        open_chat("Linked question", OTHER)
        expect(draft).to_have_value("")
        draft.fill("Linked reply")
        button("在线发送").click()
        review("Linked reply", OTHER, 0)
        shot("third-linked-review")
        submit("Linked reply", OTHER, 1)

        # The same grant covers a reaction, an edit and a recall in a linked conversation.
        question, answer = (thread.locator(".message").filter(has_text=text) for text in ("Linked question", "Linked reply"))
        question.hover()
        button("回应", question).click()
        question.get_by_role("group", name="选择回应").get_by_role("button", name="回应 赞", exact=True).click()
        for label in (OTHER, SELF, "Linked question"):
            expect(dialog).to_contain_text(label)
        assert not device.commands("desktop-react")
        shot("third-react")
        button("确认在线回应", dialog).click()
        sent = command("desktop-react")
        assert sent["phone"] == OTHER and sent["originalId"] == "LINKED" and not sent["outgoing"]
        device.emit("private-reacted", phone=OTHER, id=sent["id"], originalId="LINKED", outgoing=False, emoji="👍", at=int(time()*1000))
        expect(question.get_by_label("我回应 👍")).to_be_visible()
        answer.click(button="right")
        button("在线编辑", dialog).click()
        dialog.get_by_label("修改后的消息").fill("Edited reply")
        button("核对修改", dialog).click()
        assert not device.commands("desktop-change")
        button("确认在线编辑", dialog).click()
        sent = command("desktop-change")
        assert sent["phone"] == OTHER and sent["text"] == "Edited reply"
        device.emit("private-changed", phone=OTHER, id=sent["id"], originalId=sent["originalId"], outgoing=True, change="edit",
                    body="Edited reply", at=int(time()))
        edited = thread.locator(".message").filter(has_text="Edited reply")
        expect(edited).to_be_visible()
        expect(dialog).not_to_be_visible()
        edited.click(button="right")
        button("在线撤回", dialog).click()
        button("确认在线撤回", dialog).click()
        sent = command("desktop-change", 2)
        assert sent["text"] == "" and sent["phone"] == OTHER
        device.emit("private-changed", phone=OTHER, id=sent["id"], originalId=sent["originalId"], outgoing=True, change="revoke",
                    body="", at=int(time()))
        expect(thread.locator(".message.revoked")).to_contain_text("消息已撤回")
        shot("third-changes")

        desk.locator(".live-row").filter(has_text=CONTACT).click()
        expect(draft).to_have_value("First reply")
        button("在线发送").click()
        submit("First reply", CONTACT, 2)

        # A reply shows the stored original, and says so when it is not here.
        device.private("Yes, this one", key="REPLY", replyTo="PENDING")
        device.private("And that one", key="REPLY2", replyTo="NOT-HERE")
        quoted = thread.locator(".message").filter(has_text="Yes, this one").locator(".reply-quote")
        expect(quoted).to_contain_text("Pending question")
        quoted.click()
        expect(thread.locator(".message").filter(has_text="And that one").locator(".reply-quote")).to_have_text("引用的原消息不在本机")
        shot("third-replies")

        # An uncertain result may only be reconciled, never resubmitted.
        draft.fill("Check this one")
        button("在线发送").click()
        review("Check this one", CONTACT, 2)
        button("确认发送这一条", dialog).click()
        uncertain = command("send", 3)
        device.emit("private-command-error", id=uncertain["id"], dispatched=True)
        expect(thread.locator(".seat-warning")).to_contain_text("未确认")
        expect(draft).not_to_be_editable()
        button("在线发送").click()
        review("Check this one", CONTACT, 3)
        confirm = button("登记结果", dialog)
        expect(confirm).to_be_disabled()
        dialog.get_by_label("手机确认未发出，保留草稿并解除重发限制").check()
        expect(confirm).to_be_disabled()
        dialog.get_by_label("我已核对发件账号、收件号码和内容").check()
        confirm.click()
        expect(dialog).not_to_be_visible()
        expect(draft).to_be_editable()
        expect(draft).to_have_value("Check this one")

        ops = page.evaluate("window.privateOps")
        grant, = [args for action, args in ops if action == "device.enableSend"]
        assert grant["waiting"] and grant["peer"] == CONTACT and grant["phone"] == SELF
        assert grant["confirm"] and not grant.get("sendFiles") and not grant.get("autoRead")
        assert {name for name, _ in ops} >= {"workspace.read", "assistant.waitingRead", "send.resolve"}
        for action, args in ops:
            assert args["role"] == "third" and args["account"] == "T" and "readTicket" not in args
            assert args["generation"] == grant["generation"]
            if not action.startswith("send."):
                continue
            assert args["connection"] == grant["ticket"] and args["approval"] == grant["approval"]
            assert args["expectedSender"] == SELF and not args.get("quoteId") and not args.get("expectedFile")
            assert "outgoingText" not in args
            if args.get("waiting"):
                assert args["phone"] == CONTACT and args["latestPendingId"] >= args["replyHead"] > 0
                assert not args.get("threadId")
            else:
                assert args["phone"] == OTHER and args["threadId"] and args["customerId"]
        assert len(device.commands("send")) == 3 and not device.commands("media-send")
        assert not device.commands("desktop-read") and not page.evaluate("window.testWebCalls")
        assert not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1150:])
        shot("third-error")
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("shots", type=Path, nargs="?")
    shots = parser.parse_args().shots
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    with temporary_device(REACTION_DEVICE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        # The receiver intentionally defers restoration while navigator.onLine
        # is false. All traffic here goes through the local synthetic device.
        check(browser.new_context(viewport={"width": 1440, "height": 900}), home, runtime, shots)
        browser.close()
    print("PASS third-party manual text grant, linked and waiting previews, phone reconciliation, changes, no read receipts")
