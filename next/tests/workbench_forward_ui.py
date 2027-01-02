"""Forward text and a picture from the direct workbench, then review and send. Synthetic device only."""
from argparse import ArgumentParser
from base64 import b64decode, b64encode
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, group_chat, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device
from device_history import HistoryDevice, seed_private
from private_submission import HELD
from workbench_modes import workbench

PNG = (Path(__file__).resolve().parents[2] / "Assets/NotificationLogo.png").read_bytes()
BUSY = "+12025550177"


def check(context, home, runtime, shots):
    with workspace(home, create=True) as call:
        seed_private(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        target = group_chat(call, "目标客户", OTHER)
        busy = group_chat(call, "有草稿客户", BUSY)
        for row in (target, busy):
            call("workspace.record", account="A", threadId=row["threadId"], text="上次联系", outgoing=False)
        call("workspace.draft", account="A", threadId=busy["threadId"], customerId=busy["id"], text="未完成的草稿")
        HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="all", media=True)
        ticket = call("device.probe", **grant(call, "A"), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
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

    def command(action, number=1):
        for _ in range(300):
            rows = device.commands(action)
            if len(rows) >= number:
                return rows[number - 1]
            page.wait_for_timeout(50)
        raise AssertionError((action, number))

    def source(text):
        desk.locator(".live-row").filter(has_text="测试联系人").click()
        bubble = thread.locator(".message").filter(has_text=text)
        expect(bubble).to_have_count(1)
        return bubble

    def choice(name):
        return dialog.locator(".chat-results button").filter(has_text=name)

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        expect(desk).to_be_visible()
        command("sync-settings")
        device.emit("archive-ready")
        device.private("Price list for May", key="TEXT")
        device.private("[限时消息未保存]", key="LIMITED")
        device.emit("private-media-offer", key="PIC", token="PIC", phone=CONTACT, outgoing=False)
        assert command("media-fetch")["allow"]
        device.emit("private-media", phone=CONTACT, at=int(time()), outgoing=False, key="PIC", caption="Sample photo",
                    name="photo.png", data=b64encode(PNG).decode(), mime="image/png", notify=True)

        # Only ordinary messages can be passed on.
        bubble = source("Price list for May")
        notice = thread.locator(".message").filter(has_text="[限时消息未保存]")
        notice.hover()
        expect(button("转发", notice)).to_have_count(0)
        bubble.hover()
        shot("forward-hover")
        button("转发", bubble).click()
        expect(dialog).to_contain_text("转发消息")
        expect(dialog).to_contain_text("Price list for May")
        expect(choice("测试联系人")).to_have_count(0)
        expect(choice("有草稿客户")).to_be_disabled()
        expect(choice("有草稿客户")).to_contain_text("已有草稿")
        shot("forward-choose")
        dialog.get_by_placeholder("查找目标会话").fill("目标")
        expect(choice("有草稿客户")).to_have_count(0)
        choice("目标客户").click()
        expect(dialog).not_to_be_visible()
        expect(thread.locator(".live-route")).to_contain_text(OTHER)
        expect(draft).to_have_value("Price list for May")
        assert not device.commands("send")
        shot("forward-draft")

        # The ordinary grant, preview and confirmation still decide whether it is sent.
        draft.press("Enter")
        button("开启本次回复并预览", dialog).click()
        expect(dialog.get_by_label("待发送内容")).to_have_value("Price list for May")
        expect(dialog.locator(".chat-routing")).to_contain_text(OTHER)
        assert not device.commands("send")
        button("确认发送这一条", dialog).click()
        sent = command("send")
        assert sent["phone"] == OTHER and sent["text"] == "Price list for May" and not sent.get("quote")
        device.private(sent["text"], phone=OTHER, key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])
        expect(draft).to_have_value("")

        # A picture goes through the message menu with its caption.
        bubble = source("Sample photo")
        bubble.click(button="right")
        button("转发", dialog).click()
        expect(dialog).to_contain_text("photo.png")
        choice("目标客户").click()
        expect(thread.locator(".live-route")).to_contain_text(OTHER)
        expect(button("移除草稿附件")).to_be_visible()
        expect(draft).to_have_value("Sample photo")
        button("开启附件发送").click()
        dialog.get_by_label("允许本次连接发送附件").check()
        button("开启附件发送", dialog).click()
        expect(dialog).not_to_be_visible()
        thread.get_by_label("确认使用原文说明", exact=True).check()
        button("在线发送").click()
        expect(dialog.locator(".chat-routing")).to_contain_text(OTHER)
        shot("forward-file-review")
        dialog.get_by_label("我已核对发件账号、收件号码和内容").check()
        assert not device.commands("media-send")
        button("确认发送这一条", dialog).click()
        media = command("media-send")
        assert media["phone"] == OTHER and media["text"] == "Sample photo" and b64decode(media["data"]) == PNG
        device.emit("private-uploaded", id=media["id"], at=int(time()))
        expect(button("移除草稿附件")).to_have_count(0)
        assert len(device.commands("send")) == len(device.commands("media-send")) == 1
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1150:])
        shot("forward-error")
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
    print("PASS forwarding: hover and menu, chosen conversation, empty draft, ordinary review for text and a picture")
