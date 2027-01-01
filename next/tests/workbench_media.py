"""Real workbench, private workspace and device protocol, with synthetic messages only."""
from argparse import ArgumentParser
from base64 import b64decode, b64encode
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, SELF, grant, poll
from connection_restart import per_account
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from direct_groups import bind
from quick_pairing import SCRIPT
from workbench_modes import workbench

PNG = (Path(__file__).resolve().parents[2] / "Assets/NotificationLogo.png").read_bytes()
HELD = per_account(SCRIPT.replace("['send','desktop-retry-sync']", "['send','media-send','desktop-retry-sync']"))


def check(context, home, runtime, shots):
    with workspace(home, create=True) as call:
        target = seed_private(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        bind(call, "B", "assistant")
        call("assistant.authorize", account="B", archive=True)
        other = call("workspace.start", account="B", customerId=target["customerId"])
        call("workspace.record", account="B", threadId=other["threadId"], customerId=target["customerId"],
             text="账号 B 的历史记录", outgoing=False)
        call("workspace.record", threadId=target["threadId"], text="上次咨询了样品。", outgoing=False)
        device = HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="single", peer=CONTACT, media=True)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat"})
    first_subscription = len(device.commands("add"))
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(16000)
    expect.set_options(timeout=16000)
    chat = page.locator('[data-screen="chat"]')
    modal = page.locator("dialog[open]").last
    draft = chat.get_by_label("回复草稿", exact=True)
    staged = chat.get_by_label("预览草稿附件", exact=True)
    approve = chat.get_by_label("确认使用原文说明", exact=True)
    files = "允许本次连接发送附件"

    def shot(name):
        if shots:
            page.screenshot(animations="disabled", path=str(shots / (name + ".png")))

    def button(label, area=chat):
        return area.get_by_role("button", name=label, exact=True)

    def command(action, count=1):
        # Continue servicing IPC while waiting for the helper to consume the command.
        for _ in range(200):
            rows = device.commands(action)
            if len(rows) >= count:
                assert len(rows) == count, rows
                return rows[-1]
            page.wait_for_timeout(50)
        raise AssertionError((action, count))

    def confirm(*, attachment=False):
        send = button("确认发送这一条", modal)
        checked = modal.get_by_label("我已核对发件账号、收件号码和内容")
        if attachment:
            expect(send).to_be_disabled()
            checked.check()
        else:
            expect(checked).to_have_count(0)
        expect(send).to_be_enabled()
        send.click()

    def transfer(event):
        draft.evaluate("""(el, event) => {
            const dt = new DataTransfer()
            dt.items.add(new File(['sample price'], 'price.txt', {type:'text/plain'}))
            el.dispatchEvent(event === 'paste'
              ? new ClipboardEvent(event, {clipboardData:dt,bubbles:true,cancelable:true})
              : new DragEvent(event, {dataTransfer:dt,bubbles:true,cancelable:true}))
        }""", event)

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        expect(chat).to_be_visible()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        # Offline unlock defers automatic receive. Simulate connectivity only
        # after the screen is mounted and keep every external request blocked.
        assert len(device.commands("add")) == first_subscription
        page.route("**/*", lambda route: route.abort())
        context.set_offline(False)
        chat.get_by_title("测试联系人 · 助理 A", exact=True).click()
        expect(chat.locator(".message")).to_contain_text("上次咨询了样品。")
        # Restoring the conversation can finish before the device has subscribed.
        command("add", count=first_subscription + 1)
        question = "Can I see a sample?"
        device.private(question, key="QUESTION")
        incoming = chat.locator(".message").filter(has_text=question)
        button("引用回复", incoming).click()
        expect(button("取消在线引用")).to_be_visible()
        draft.fill("Yes, I will send a picture.")
        draft.press("Enter")
        expect(modal.get_by_label(files)).not_to_be_checked()
        expect(modal.get_by_label("允许本次连接逐条发送")).to_have_count(0)
        button("开启本次回复并预览", modal).click()
        expect(modal.get_by_label("引用原消息")).to_contain_text(question)
        expect(modal.get_by_label("待发送内容")).to_have_value("Yes, I will send a picture.")
        assert not device.commands("send")
        shot("quote")
        button("保留草稿", modal).click()
        expect(draft).to_have_value("Yes, I will send a picture.")
        button("在线发送").click()
        expect(modal.get_by_label("引用原消息")).to_contain_text(question)
        assert not device.commands("send")
        confirm()
        sent = command("send")
        assert sent["phone"] == CONTACT and sent["text"] == "Yes, I will send a picture."
        assert sent["quote"] == dict(id="QUESTION", text=question, outgoing=False), sent
        device.private(sent["text"], key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])
        expect(draft).to_have_value("")
        expect(button("取消在线引用")).to_have_count(0)

        # Repeating the same text still requires both independent checks.
        draft.fill(sent["text"])
        button("在线发送").click()
        again = button("确认发送这一条", modal)
        expect(again).to_be_disabled()
        modal.get_by_label("我已核对聊天记录，仍需重复发送").check()
        expect(again).to_be_disabled()
        modal.get_by_label("我已核对发件账号、收件号码和内容").check()
        expect(again).to_be_enabled()
        button("保留草稿", modal).click()
        assert len(device.commands("send")) == 1
        draft.fill("")

        device.emit("private-media-offer", phone=CONTACT, key="PHOTO", token="image")
        fetch = command("media-fetch")
        assert fetch["token"] == "image" and fetch["allow"]
        device.emit("private-media", phone=CONTACT, key="PHOTO", at=int(time()), outgoing=False,
                    caption="Like this one.", notify=True, mime="image/png", name="sample.png",
                    data=b64encode(PNG).decode())
        photo = chat.locator(".message").filter(has_text="Like this one.")
        # Pictures load in the bubble without another click.
        expect(photo.get_by_alt_text("sample.png")).to_be_visible()
        expect(button("就地预览", photo)).to_have_count(0)
        assert photo.locator("img").evaluate("img=>img.decode().then(()=>img.naturalWidth>0)")
        button("添加草稿附件").click()
        expect(modal.get_by_label(files)).not_to_be_checked()
        expect(button("开启附件发送", modal)).to_be_disabled()
        modal.get_by_label(files).check()
        button("开启附件发送", modal).click()
        expect(modal).not_to_be_visible()
        assert not device.commands("media-send")
        expect(button("添加草稿图片")).to_be_enabled()
        draft.fill("Sample no. 1")
        transfer("paste")
        expect(staged).to_contain_text("price.txt")
        staged.click()
        expect(modal.locator("pre")).to_have_text("sample price")
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()
        button("移除草稿附件").click()
        expect(staged).to_have_count(0)
        expect(draft).to_have_value("Sample no. 1")

        chat.get_by_label("选择草稿附件").set_input_files(
            dict(name="product.png", mimeType="image/png", buffer=PNG))
        expect(staged).to_contain_text("product.png")
        expect(button("在线发送")).to_be_disabled()
        approve.check()
        draft.fill("Sample no. 2")
        expect(approve).not_to_be_checked()
        expect(button("在线发送")).to_be_disabled()
        approve.check()
        shot("composer")
        button("在线发送").click()
        expect(modal.get_by_label("待发送内容")).to_have_value("Sample no. 2")
        expect(modal.locator(".chat-send-filename")).to_contain_text("product.png")
        expect(modal.get_by_label("引用原消息")).to_have_count(0)
        shot("attachment")
        # Windows activates the channel, never the recipient or the send button.
        # Do not unmount a pending confirmation or carry its approval across views.
        page.evaluate("""window.dispatchEvent(new CustomEvent('nexus-activate',
                      {detail:{unreadRole:'support'}}))""")
        expect(modal.get_by_label("待发送内容")).to_have_value("Sample no. 2")
        expect(button("确认发送这一条", modal)).to_be_disabled()
        assert not device.commands("media-send")
        button("保留草稿", modal).click()
        expect(modal).not_to_be_visible()
        expect(chat.locator(".direct-scope")).to_have_text("客服群聊")
        button("返回原会话").click()
        expect(staged).to_contain_text("product.png")
        expect(draft).to_have_value("Sample no. 2")
        expect(approve).not_to_be_checked()
        expect(button("在线发送")).to_be_disabled()
        assert not device.commands("media-send")
        approve.check()
        button("在线发送").click()
        confirm(attachment=True)
        media = command("media-send")
        assert media["phone"] == CONTACT and media["name"] == "product.png" and media["kind"] == "image"
        assert media["text"] == "Sample no. 2" and media["mime"] == "image/png" and not media.get("quote")
        assert b64decode(media["data"]) == PNG
        device.emit("private-uploaded", id=media["id"], at=int(time()))
        expect(draft).to_have_value("")
        expect(staged).to_have_count(0)
        uploaded = chat.locator(".message.outgoing").filter(has_text="Sample no. 2")
        expect(uploaded.get_by_alt_text("product.png")).to_be_visible()

        transfer("drop")
        expect(staged).to_contain_text("price.txt")
        expect(approve).to_have_count(0)
        button("在线发送").click()
        expect(modal).to_contain_text("仅发送附件")
        expect(modal.get_by_label("待发送内容")).to_have_count(0)
        confirm(attachment=True)
        document = command("media-send", count=2)
        assert document["phone"] == CONTACT and document["name"] == "price.txt" and document["kind"] == "document"
        assert document["text"] == "" and b64decode(document["data"]) == b"sample price"
        device.emit("private-command-error", id=document["id"], dispatched=False)
        expect(modal).not_to_be_visible()
        expect(button("移除草稿附件")).to_be_enabled()
        expect(staged).to_contain_text("price.txt")
        expect(page.locator(".unified-list .live-row[aria-current=true] .live-meta small")).to_contain_text("附件 · price.txt")
        page.get_by_role("button", name="聊天菜单", exact=True).click()
        page.get_by_text("发送异常", exact=True).filter(visible=True).click()
        review = page.get_by_role("dialog", name="发送异常")
        expect(review).to_contain_text("发送失败")
        expect(review).to_contain_text("近 7 天失败")
        expect(review).not_to_contain_text("sample price")
        review.get_by_role("button", name="关闭").click()
        assert len(device.commands("send")) == 1 and len(device.commands("media-send")) == 2
        # Pair a second account for the same peer. A failed file stays on A,
        # and only an explicit confirmation can start another upload.
        draft.fill("报价单说明")
        expect(approve).not_to_be_checked()
        other_device = HistoryDevice(runtime).profile("+12025550211", qr=True)
        button("关联设备").click()
        page.locator('[data-connect-account="B"]').click()
        button("扫码登录 WhatsApp", modal).click()
        expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
        other_device.emit("online")
        expect(modal).to_have_count(0)
        until(lambda: other_device.commands("sync-settings"))
        other_device.emit("archive-ready")
        button("切换到助理 B").click()
        chat.get_by_title("测试联系人 · 助理 B", exact=True).click()
        expect(chat.locator(".message")).to_contain_text("账号 B 的历史记录")
        expect(draft).to_have_value("")
        expect(staged).to_have_count(0)
        button("切换到助理 A").click()
        expect(staged).to_contain_text("price.txt")
        expect(draft).to_have_value("报价单说明")
        expect(approve).not_to_be_checked()
        expect(button("在线发送")).to_be_disabled()
        assert len(device.commands("media-send")) == 2
        approve.check()
        button("在线发送").click()
        expect(modal).to_contain_text("price.txt")
        confirm(attachment=True)
        retry = command("media-send", count=3)
        assert retry["id"] != document["id"] and retry["phone"] == CONTACT and retry["text"] == "报价单说明"
        assert retry["name"] == "price.txt" and b64decode(retry["data"]) == b"sample price"
        device.emit("private-uploaded", id=retry["id"], at=int(time()))
        expect(draft).to_have_value("")
        expect(staged).to_have_count(0)
        expect(chat.locator(".message.outgoing").filter(has_text="price.txt")).to_contain_text("报价单说明")
        assert not other_device.commands("media-send") and not other_device.commands("send")
        assert len(device.commands("media-send")) == 3

        # The helper lost its response after dispatch. This is not a failed
        # transfer: the file stays reviewable and the composer must not retry.
        caption = "中断后待核对"
        draft.fill(caption)
        transfer("drop")
        expect(staged).to_contain_text("price.txt")
        approve.check()
        button("在线发送").click()
        confirm(attachment=True)
        held = command("media-send", count=4)
        assert held["id"] != retry["id"] and held["text"] == caption
        device.emit("private-command-error", id=held["id"], dispatched=True)
        warning = chat.locator(".compose .seat-warning")
        expect(warning).to_contain_text("相同内容已禁止重发")
        expect(draft).to_have_value(caption)
        expect(draft).not_to_be_editable()
        expect(button("移除草稿附件")).to_have_count(0)
        staged.click()
        expect(modal.locator("pre")).to_have_text("sample price")
        page.keyboard.press("Escape")
        button("聊天菜单", page).click()
        page.get_by_text("发送异常", exact=True).filter(visible=True).click()
        expect(review).to_contain_text("1 条待确认")
        expect(review).to_contain_text("结果未确认")
        review.get_by_role("button", name="关闭").click()
        device.emit("private-media", key=held["id"], phone=CONTACT, outgoing=True, at=int(time()),
                    name=held["name"], data=held["data"], mime=held["mime"], caption=caption, ack=0)
        echo = chat.locator(".message.outgoing").filter(has_text=caption)
        expect(echo).to_contain_text("price.txt")
        expect(staged).to_contain_text("price.txt")
        expect(warning).to_be_visible()
        device.emit("desktop-ack", phone=CONTACT, outgoing=True, id=held["id"], ack=2)
        expect(warning).to_have_count(0)
        expect(staged).to_have_count(0)
        expect(draft).to_have_value("")
        expect(draft).to_be_editable()
        expect(echo).to_have_count(1)
        assert len(device.commands("media-send")) == 4 and len(device.commands("send")) == 1
        assert not other_device.commands("media-send") and not other_device.commands("send")
        assert not errors, errors
    except Exception:
        print("page errors", errors, page.locator("body").inner_text()[-1400:])
        shot("error")
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("shots", type=Path, nargs="?")
    args = parser.parse_args()
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)
    with temporary_device(HELD) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1500, height=950)), home, runtime, args.shots)
        browser.close()
    print("PASS attachment review, isolated manual retry, interrupted file retained until echo + receipt, no resend")
