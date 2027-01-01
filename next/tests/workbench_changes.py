"""React to, edit and revoke verified private messages in the message workbench.

Every change is previewed first. Nothing leaves before the confirmation, and a result
the platform has not confirmed blocks a second attempt until the phone was checked.
"""
import re
import sys
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from device import CONTACT, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from private_reactions import REACTION_DEVICE
from workbench_modes import workbench

QUESTION, ANSWER, LATE = "那就周五三点？", "好的，到时见。", "一小时前的回复"


def check(context, home, runtime, shots=None):
    with workspace(home, create=True) as call:
        target = seed_private(call)
        HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat"})
    device = HistoryDevice(runtime).profile(SELF)
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(13000)
    expect.set_options(timeout=13000)
    thread = page.locator(".direct-desk .direct-thread")
    modal = page.locator("dialog[open]").last
    draft = thread.get_by_label("回复草稿", exact=True)
    reactions = lambda: device.commands("desktop-react")
    changes = lambda: device.commands("desktop-change")

    def button(label, area=thread):
        return area.get_by_role("button", name=label, exact=True)

    def bubble(text):
        return thread.locator(".message").filter(has_text=text)

    def rpc(action, reject=False, **args):
        result = page.evaluate("req => window.changeRpc(req)", dict(action=action, args=args))
        assert bool(result.get("error")) == reject, (action, args, result)
        return result.get("result")

    def read():
        return rpc("workspace.thread", **target)

    def source(original, **extra):
        state = read()
        row, = (m for m in state["messages"] if m["text"] == original)
        return dict(target, generation=state["generation"], messageId=row["id"], expectedText=row["text"], **extra)

    def react(text, name):
        bubble(text).hover()
        button("回应", bubble(text)).click()
        bubble(text).get_by_role("group", name="选择回应").get_by_role("button", name=name, exact=True).click()

    def confirmed(command, emoji):
        device.emit("private-reacted", phone=CONTACT, id=command["id"], originalId=command["originalId"],
                    outgoing=command["outgoing"], emoji=emoji, at=int(time()*1000))
        expect(modal).not_to_be_visible()

    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          let session, id = 940000
          window.dispatch = async req => {
            const result = await dispatch(req)
            if(req.action==='session.unlock')session=result.result.session
            return result
          }
          window.changeRpc = req => dispatch({...req, id:++id, session})
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        page.locator(".direct-desk").get_by_title("测试联系人 · 助理 A", exact=True).click()
        until(lambda: device.commands("add"))
        now = int(time())
        device.private(LATE, key="LATE", outgoing=True, ack=3, at=now-3600)
        device.private(QUESTION, key="ASK", at=now-62)
        device.private(ANSWER, key="PLAN", outgoing=True, ack=3, at=now-60)
        expect(bubble(ANSWER)).to_be_visible()
        expect(draft).to_be_editable()

        # Receiving alone never allows a change, in the page or in the core.
        bubble(QUESTION).hover()
        expect(button("回应", bubble(QUESTION))).to_have_count(0)
        rpc("send.changeStatus", reject=True, **source(QUESTION))
        draft.fill("稍等x")
        draft.press("Enter")
        button("开启本次回复并预览", modal).click()
        button("保留草稿", modal).click()
        expect(modal).not_to_be_visible()
        # The cursor comes back with the focus. Keys work without another click.
        page.keyboard.press("Backspace")
        expect(draft).to_have_value("稍等")
        assert rpc("send.changeStatus", **source(QUESTION))["react"]
        # Phone reads stay under the single switch in settings.
        connection = rpc("device.list")["rows"][0]
        rpc("send.changePrepare", reject=True, **source(QUESTION, change="read", text="",
            connection=connection["ticket"], approval=connection["approval"]))
        rpc("send.changePrepare", reject=True, **source(QUESTION, change="react", text="👍", waiting=True))
        rpc("send.changePrepare", reject=True, **(source(QUESTION, change="react", text="👍") | dict(role="third")))
        rpc("send.changePrepare", reject=True, **(source(QUESTION, change="react", text="👍") | dict(account="B")))
        rpc("send.changePrepare", reject=True, **source(QUESTION, change="revoke", text=""))
        rpc("send.changePrepare", reject=True, **source(LATE, change="edit", text="改写"))

        # Emoji go to the cursor like typing. Choosing one only edits the draft.
        draft.press("End")
        draft.press("ArrowLeft")
        button("插入表情").click()
        panel = thread.get_by_role("group", name="选择表情")
        expect(panel).to_be_in_viewport(ratio=1)
        button("🙏", panel).click()
        button("👍", panel).click()
        expect(draft).to_have_value("稍🙏👍等")
        expect(draft).to_be_focused()
        if shots:
            page.screenshot(path=shots / "changes-emoji.png", animations="disabled")
        page.keyboard.press("Escape")
        expect(panel).to_have_count(0)
        expect(modal).not_to_be_visible()
        draft.press("Control+z")
        expect(draft).not_to_have_value("稍🙏👍等")
        draft.fill("稍等")
        # Keyboard users stay in the panel until they leave it.
        button("插入表情").focus()
        page.keyboard.press("Enter")
        button("✅", panel).focus()
        page.keyboard.press("Enter")
        expect(draft).to_have_value(re.compile("^.*✅.*$"))
        expect(button("✅", panel)).to_be_focused()
        page.keyboard.press("Escape")
        expect(draft).to_be_focused()
        draft.fill("稍等")
        assert not device.commands("send")

        # A reaction is chosen beside the bubble and confirmed in the usual preview.
        bubble(QUESTION).hover()
        button("回应", bubble(QUESTION)).click()
        choices = bubble(QUESTION).get_by_role("group", name="选择回应")
        expect(choices.get_by_role("button")).to_have_count(6)
        expect(choices).to_be_in_viewport(ratio=1)
        if shots:
            page.screenshot(path=shots / "changes-choose.png", animations="disabled")
        page.keyboard.press("Escape")
        expect(choices).to_have_count(0)
        react(QUESTION, "回应 赞")
        expect(modal).to_contain_text(QUESTION)
        expect(modal).to_contain_text(CONTACT)
        button("取消", modal).click()
        assert not reactions()
        react(QUESTION, "回应 赞")
        button("确认在线回应", modal).click()
        command, = until(reactions)
        assert (command["phone"], command["originalId"], command["outgoing"], command["emoji"]) == (CONTACT, "ASK", False, "👍")
        confirmed(command, "👍")
        expect(bubble(QUESTION).get_by_label("我回应 👍")).to_be_visible()
        device.emit("desktop-reaction", phone=CONTACT, id="PLAN", outgoing=True, mine=False, emoji="❤️", at=int(time()*1000))
        expect(bubble(ANSWER).get_by_label("对方回应 ❤️")).to_be_visible()
        # Choosing the same one again takes it back, as on the phone.
        react(QUESTION, "移除回应 赞")
        button("确认移除回应", modal).click()
        command = until(lambda: reactions()[1:])[0]
        assert command["emoji"] == ""
        confirmed(command, "")
        expect(bubble(QUESTION).get_by_label("我回应 👍")).to_have_count(0)

        # Editing keeps the original until the platform confirms.
        bubble(ANSWER).click(button="right")
        expect(button("在线撤回", modal)).to_be_visible()
        expect(button("回传已读", modal)).to_have_count(0)
        button("在线编辑", modal).click()
        modal.get_by_label("修改后的消息").fill("好的，周五见。")
        button("核对修改", modal).click()
        expect(modal).to_contain_text(ANSWER)
        assert not changes()
        button("确认在线编辑", modal).click()
        command, = until(changes)
        assert (command["originalId"], command["text"]) == ("PLAN", "好的，周五见。")
        assert ANSWER in [m["text"] for m in read()["messages"]]
        device.emit("private-changed", phone=CONTACT, id=command["id"], originalId="PLAN", outgoing=True, change="edit",
                    body=command["text"], at=int(time()))
        expect(modal).not_to_be_visible()
        expect(bubble("好的，周五见。")).to_be_visible()
        if shots:
            page.mouse.move(1, 1)
            page.screenshot(path=shots / "changes-thread.png", animations="disabled")

        # An unconfirmed revocation is never repeated on its own.
        bubble("好的，周五见。").click(button="right")
        button("在线撤回", modal).click()
        expect(modal).to_contain_text("撤回后无法恢复")
        button("确认在线撤回", modal).click()
        command = until(lambda: changes()[1:])[0]
        assert command["originalId"] == "PLAN" and command["text"] == ""
        device.emit("private-command-error", id=command["id"], dispatched=True)
        expect(modal).to_contain_text("结果尚未确认")
        button("返回会话", modal).click()
        rpc("send.changePrepare", reject=True, **source("好的，周五见。", change="revoke", text=""))
        assert len(changes()) == 2
        # The phone's own notice settles it.
        device.emit("desktop-change", phone=CONTACT, id="PLAN", outgoing=True, change="revoke", body="", at=int(time()))
        expect(thread.locator(".message.revoked")).to_contain_text("消息已撤回")
        expect(draft).to_have_value("稍等")
        assert not device.commands("send") and not device.commands("desktop-read")
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-900:], errors)
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    with temporary_device(REACTION_DEVICE) as runtime, sync_playwright() as p, TemporaryDirectory() as home:
        browser = p.chromium.launch(executable_path=which("google-chrome") or which("chromium"))
        check(browser.new_context(viewport={"width": 1500, "height": 950}), home, runtime, shots)
        browser.close()
    print("PASS workbench reactions, edits and revocations: preview, confirmation, uncertainty and limits")
