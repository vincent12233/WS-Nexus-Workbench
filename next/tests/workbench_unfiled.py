"""Reply to real-shaped private inbound events without creating a CRM customer. Offline only."""
from base64 import b64decode
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time
import sys

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from workbench_media import HELD
from workbench_modes import workbench


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True, media=True)
        call("desk.save", revision=0, options={"start": "chat"})
    device = HistoryDevice(runtime).profile(SELF, qr=True)
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(13000)
    expect.set_options(timeout=13000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    modal = page.locator("dialog[open]").last
    draft = thread.get_by_label("回复草稿", exact=True)

    def button(label, area=thread):
        return area.get_by_role("button", name=label, exact=True)

    def rpc(action, reject=False, **args):
        result = page.evaluate("req => window.unfiledRpc(req)", dict(action=action, args=args))
        if reject:
            assert result.get("error"), action
        else:
            assert "result" in result, result
            return result["result"]

    def assert_no_profile():
        assert rpc("workspace.snapshot")["customerCount"] == 0
        assert not page.evaluate("window.profileWrites")

    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          let session, id = 930000
          window.profileWrites = 0
          window.dispatch = async req => {
            if (['workbench.fileContact','customers.save'].includes(req.action)) window.profileWrites++
            const result = await dispatch(req)
            if(req.action==='session.unlock')session=result.result.session
            return result
          }
          window.unfiledRpc=req=>dispatch({...req,id:++id,session})
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        button("关联设备", desk).click()
        page.locator('[data-connect-account="A"]').click()
        modal.get_by_label("接收私聊附件").check()
        button("扫码登录 WhatsApp", modal).click()
        expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(modal).not_to_be_visible()
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        device.private("Outbound only", phone=OTHER, key="OUT", outgoing=True, ack=2)
        desk.locator(".live-row").filter(has_text="Outbound only").click()
        expect(thread).to_contain_text("收到对方来信后即可回复")
        expect(button("在线发送")).to_have_count(0)
        device.private("[限时消息未保存]", key="LIMITED", at=int(time())-30)
        device.private("First inbound", key="FIRST")
        desk.locator(".live-row").filter(has_text="First inbound").click()
        notice = thread.locator(".message").filter(has_text="[限时消息未保存]")
        expect(notice.locator(".privacy-notice")).to_be_visible()
        expect(button("引用回复", notice)).to_have_count(0)
        expect(draft).to_be_editable()
        assert_no_profile()
        row, = rpc("device.list")["rows"]
        chat = dict(role="assistant", account="A", phone=CONTACT)
        expect(thread.locator('.chat-portrait img')).to_be_visible()
        expect(desk.locator(".live-row[aria-current=true] img.avatar")).to_be_visible()
        button("联系人资料").click()
        expect(modal).to_contain_text("Test "+CONTACT[-2:])
        expect(modal).to_contain_text(CONTACT)
        expect(modal).to_contain_text("未建档")
        if len(sys.argv)>1:
            page.screenshot(path=str(Path(sys.argv[1]) / "contact-card.png"),animations="disabled")
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()
        view=dict(chat,connection=row["ticket"],approval=row["approval"],generation=row["generation"])
        for wrong in (dict(phone=OTHER),dict(account="B"),dict(role="third"),dict(generation=0),dict(phone=SELF)):
            rpc("workbench.card",reject=True,**(view|wrong))
        assert_no_profile()
        pending = rpc("assistant.pending", **chat)
        scope = dict(waiting=True, generation=row["generation"], approval=row["approval"],
                     latestPendingId=pending["latestPendingId"], replyHead=pending["replyHead"])
        grant = dict(chat, **scope, ticket=row["ticket"], peer=CONTACT, confirm=True)
        grant["phone"] = SELF
        for bad in [dict(peer=OTHER), dict(role="third"), dict(waiting=False), dict(ticket="stale"),
                    dict(account="B"), dict(approval=-1), dict(generation=-1), dict(replyHead=0),
                    dict(latestPendingId=0), dict(confirm=False), dict(threadId=1)]:
            rpc("device.enableSend", reject=True, **(grant | bad))
        button("插入表情").click()
        button("👍", thread.get_by_role("group", name="选择表情")).click()
        expect(draft).to_have_value("👍")
        page.keyboard.press("Escape")
        draft.fill("Reply without a profile")
        draft.press("Enter")
        button("开启本次回复并预览", modal).click()
        expect(modal.get_by_label("待发送内容")).to_have_value("Reply without a profile")
        expect(modal.locator(".chat-routing")).to_contain_text(CONTACT)
        assert not device.commands("send")
        button("保留草稿", modal).click()
        assert_no_profile()
        proof = dict(chat, **scope, connection=row["ticket"], expectedSender=SELF,
                     expectedDraft="Reply without a profile", expectedFile="")
        caps = dict(kind="waiting", account="A", role="assistant", generation=row["generation"])
        assert rpc("workbench.capabilities", **caps, target=CONTACT)["canSend"]
        assert not rpc("workbench.capabilities", **caps, target=OTHER)["canSend"]
        for bad in [dict(connection="stale"), dict(expectedSender=OTHER), dict(approval=-1),
                    dict(role="third"), dict(customerId=1), dict(phone=OTHER), dict(account="B")]:
            rpc("send.prepare", reject=True, **(proof | bad))
        rpc("assistant.waitingDraft", reject=True, **proof, text=proof["expectedDraft"],
            file=dict(filename="a.txt", data="aGk="))
        previous = rpc("send.prepare", **proof)
        device.private("Second inbound", key="SECOND")
        expect(thread.locator(".message").filter(has_text="Second inbound")).to_have_count(1)
        rpc("send.start", reject=True, **proof, operation=previous["operation"], confirm=True)
        assert not device.commands("send")
        if len(sys.argv) > 1:
            page.screenshot(path=str(Path(sys.argv[1]) / "unfiled.png"), animations="disabled")
        button("在线发送").click()
        button("确认发送这一条", modal).click()
        sent = until(lambda: device.commands("send"))[0]
        assert sent["phone"] == CONTACT and sent["text"] == "Reply without a profile"
        device.private(sent["text"], key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])
        expect(draft).to_have_value("")
        expect(thread.locator(".message").filter(has_text=sent["text"])).to_have_count(1)
        assert_no_profile()

        button("引用回复", thread.locator(".message").filter(has_text="First inbound")).click()
        draft.fill("Quoted reply")
        button("在线发送").click()
        expect(modal.get_by_label("引用原消息")).to_contain_text("First inbound")
        button("确认发送这一条", modal).click()
        quoted = until(lambda: device.commands("send")[1:])[0]
        assert quoted["phone"] == CONTACT and quoted["quote"]["id"] == "FIRST"
        device.private(quoted["text"], key=quoted["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=quoted["id"])
        expect(draft).to_have_value("")
        button("添加附件").click()
        modal.get_by_label("允许本次连接发送附件").check()
        button("开启附件发送", modal).click()
        expect(modal).not_to_be_visible()
        expect(button("添加附件")).to_be_enabled()
        until(lambda: rpc("workbench.capabilities", **caps, target=CONTACT)["canSendFiles"])
        with page.expect_file_chooser() as picking:
            button("添加附件").click()
        picking.value.set_files(dict(name="note.txt", mimeType="text/plain", buffer=b"hello"))
        expect(button("移除草稿附件")).to_be_enabled()
        draft.fill("Sample document")
        button("在线发送").click()
        expect(modal.locator(".chat-send-filename")).to_contain_text("note.txt")
        assert not device.commands("media-send")
        modal.get_by_label("我已核对发件账号、收件号码和内容").check()
        button("确认发送这一条", modal).click()
        media = until(lambda: device.commands("media-send"))[0]
        assert media["phone"] == CONTACT and media["name"] == "note.txt"
        assert media["text"] == "Sample document" and b64decode(media["data"]) == b"hello"
        device.emit("private-uploaded", id=media["id"], at=int(time()))
        expect(draft).to_have_value("")
        expect(button("移除草稿附件")).to_have_count(0)
        assert_no_profile()
        draft.fill("Uncertain reply")
        button("在线发送").click()
        button("确认发送这一条", modal).click()
        unknown = until(lambda: device.commands("send")[2:])[0]
        device.emit("private-command-error", id=unknown["id"], dispatched=True)
        expect(thread.locator(".seat-warning")).to_contain_text("未确认")
        expect(draft).not_to_be_editable()
        button("在线发送").click()
        expect(button("登记结果", modal)).to_be_disabled()
        modal.get_by_label("手机确认未发出，保留草稿并解除重发限制").check()
        modal.get_by_label("我已核对发件账号、收件号码和内容").check()
        button("登记结果", modal).click()
        expect(draft).to_be_editable()
        expect(draft).to_have_value("Uncertain reply")
        assert len(device.commands("send")) == 3 and len(device.commands("media-send")) == 1
        assert_no_profile()
        assert not device.commands("desktop-read")
        button("消息设置", desk).click()
        toggle = modal.get_by_role("switch", name="同步已读到手机")
        toggle.click()
        expect(toggle).to_be_checked()
        expect(toggle).to_be_enabled()
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()
        device.private("Read before filing", key="BEFORE-FILING")
        expect(thread.locator(".message").last).to_contain_text("Read before filing")
        report, = until(lambda: device.commands("desktop-read"))
        assert report["phone"] == CONTACT and report["syncChat"] and report["originalId"] == "BEFORE-FILING", report
        assert not report.get("additionalIds")
        assert_no_profile()
        # An explicit filing later still works without a second device echo for the upload.
        button("建档并打开会话").click()
        button("确认建档并打开会话", modal).click()
        expect(button("建档并打开会话")).to_have_count(0, timeout=4000)
        assert rpc("workspace.snapshot")["customerCount"] == 1
        expect(draft).to_have_value("Uncertain reply")
        expect(thread.locator(".message").filter(has_text="Reply without a profile")).to_have_count(1)
        assert len(device.commands("send")) == 3 and len(device.commands("media-send")) == 1
        assert len(device.commands("desktop-read")) == 1 and not page.evaluate("window.testWebCalls")
        expect(thread.locator('.chat-portrait img')).to_be_visible()
        button("联系人资料").click()
        expect(modal).to_contain_text("已关联")
        expect(modal).to_contain_text("Test "+CONTACT[-2:])
        page.keyboard.press("Escape")
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-900:])
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        browser.close()
    print("PASS no profile: draft, stale preview, text, quote, attachment, unknown, zero customers until explicit filing")
