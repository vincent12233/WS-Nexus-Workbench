"""Attach, review and send files from both kinds of third-party conversation. Synthetic device only."""
from argparse import ArgumentParser
from base64 import b64decode
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF, poll
from device_direct import temporary_device
from device_history import HistoryDevice
from private_submission import HELD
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
        call("desk.save", revision=0, options={"start": "chat"})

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

    def upload(number):
        for _ in range(300):
            rows = device.commands("media-send")
            if len(rows) >= number:
                return rows[number - 1]
            page.wait_for_timeout(50)
        raise AssertionError(number)

    def open_chat(text):
        desk.locator(".live-row").filter(has_text=text).click()
        expect(thread.locator(".message").filter(has_text=text)).to_have_count(1)
        expect(draft).to_be_editable()

    def choose(name, body):
        with page.expect_file_chooser() as picking:
            button(name).click()
        picking.value.set_files(dict(name="note.txt", mimeType="text/plain", buffer=body))
        expect(button("移除草稿附件")).to_be_enabled()

    def submit(phone, body, caption, number):
        expect(dialog.locator(".chat-send-filename")).to_contain_text("note.txt")
        for label in ("三方账号 T", SELF, phone):
            expect(dialog.locator(".chat-routing")).to_contain_text(label)
        assert len(device.commands("media-send")) == number - 1
        dialog.get_by_label("我已核对发件账号、收件号码和内容").check()
        button("确认发送这一条", dialog).click()
        sent = upload(number)
        assert sent["phone"] == phone and sent["name"] == "note.txt" and sent["text"] == caption
        assert b64decode(sent["data"]) == body
        device.emit("private-uploaded", id=sent["id"], at=int(time()))
        expect(draft).to_have_value("")
        expect(button("移除草稿附件")).to_have_count(0)
        expect(thread.locator(".message.outgoing").filter(has_text="note.txt")).to_have_count(1)

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        expect(desk).to_be_visible()
        for _ in range(300):
            if device.commands("sync-settings"):
                break
            page.wait_for_timeout(50)
        device.emit("archive-ready")
        button("查看三方消息", desk).click()
        device.private("Pending question", key="PENDING")
        device.private("Linked question", key="LINKED", phone=OTHER)

        # Cancelling the grant leaves the connection receive-only.
        open_chat("Pending question")
        button("添加附件").click()
        expect(dialog).to_contain_text("三方 T")
        button("返回会话", dialog).click()
        button("添加附件").click()
        consent = dialog.get_by_label("允许本次连接发送附件")
        enable = button("开启在线回复", dialog)
        expect(enable).to_be_disabled()
        dialog.get_by_label("允许本次连接逐条发送").check()
        consent.check()
        shot("third-file-grant")
        enable.click()
        expect(dialog).not_to_be_visible()
        expect(button("添加附件")).to_be_enabled()
        choose("添加附件", b"hello")
        draft.fill("Sample document")
        button("在线发送").click()
        shot("third-file-review")
        submit(CONTACT, b"hello", "Sample document", 1)

        # The same connection grant covers another conversation, never another file without review.
        open_chat("Linked question")
        expect(button("添加草稿图片")).to_be_visible()
        choose("添加草稿附件", b"linked")
        shot("third-linked-file")
        button("移除草稿附件").click()
        expect(button("移除草稿附件")).to_have_count(0)
        choose("添加草稿附件", b"linked")
        button("在线发送").click()
        submit(OTHER, b"linked", "", 2)
        assert len(device.commands("media-send")) == 2 and not device.commands("send")
        assert not device.commands("desktop-read") and not page.evaluate("window.testWebCalls")
        assert not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1150:])
        shot("third-file-error")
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
    with temporary_device(HELD) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        # Restoring the receiver waits for navigator.onLine; all traffic stays on the synthetic device.
        check(browser.new_context(viewport={"width": 1440, "height": 900}), home, runtime, shots)
        browser.close()
    print("PASS third-party files: separate grant, waiting and linked conversations, reviewed one at a time")
