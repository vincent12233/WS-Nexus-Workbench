"""Forward several private messages to one conversation. Each stays its own message and is reviewed on its own. Synthetic device only."""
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


def check(context, home, runtime, shots):
    with workspace(home, create=True) as call:
        seed_private(call)
        call("assistant.authorize", account="A", archive=True, media=True)
        target = group_chat(call, "目标客户", OTHER)
        call("workspace.record", account="A", threadId=target["threadId"], text="上次联系", outgoing=False)
        HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="all", media=True)
        ticket = call("device.probe", **grant(call, "A"), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
        # Even with this option on, a message that arrived in the draft by itself is shown before it is sent.
        call("desk.save", revision=0, options={"start": "chat", "enterSends": True})

    device = HistoryDevice(runtime).profile(SELF)
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    draft = thread.get_by_label("回复草稿", exact=True)
    queue = thread.locator(".forward-queue")
    dialog = page.locator("dialog[open]").last
    bubble = lambda text: thread.locator(".message").filter(has_text=text)
    pick = lambda text: bubble(text).get_by_label("选择消息", exact=True)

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

    def confirm(text, number):
        expect(dialog.get_by_label("待发送内容")).to_have_value(text)
        expect(dialog.locator(".chat-routing")).to_contain_text(OTHER)
        assert len(device.commands("send")) == number - 1
        button("确认发送这一条", dialog).click()
        sent = command("send", number)
        assert sent["phone"] == OTHER and sent["text"] == text and not sent.get("quote")
        device.private(sent["text"], phone=OTHER, key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        expect(desk).to_be_visible()
        command("sync-settings")
        device.emit("archive-ready")
        now = int(time()) - 60
        device.private("第一条报价", key="ONE", at=now)
        device.private("[限时消息未保存]", key="LIMITED", at=now + 1)
        device.emit("private-media-offer", key="PIC", token="PIC", phone=CONTACT, outgoing=False)
        assert command("media-fetch")["allow"]
        device.emit("private-media", phone=CONTACT, at=now + 2, outgoing=False, key="PIC", caption="样品图",
                    name="photo.png", data=b64encode(PNG).decode(), mime="image/png", notify=True)
        device.private("稍后撤回的话", key="GONE", at=now + 3)
        device.private("最后一条地址", key="LAST", at=now + 4)
        desk.locator(".live-row").filter(has_text="测试联系人").click()
        expect(bubble("最后一条地址")).to_be_visible()

        # Start from one message, add others, and see why a limited message cannot come along.
        bubble("最后一条地址").hover()
        button("转发", bubble("最后一条地址")).click()
        button("再选几条一起转发", dialog).click()
        bar = thread.locator(".chat-selection")
        expect(bar).to_contain_text("已选 1 条")
        pick("限时消息").check()
        expect(bar).to_contain_text("不能转发的内容")
        expect(button("转发", bar)).to_be_disabled()
        pick("限时消息").uncheck()
        for text in "稍后撤回的话", "第一条报价", "样品图":
            pick(text).check()
        expect(bar).to_contain_text("已选 4 条")
        shot("many-select")
        button("转发", bar).click()
        # The order of the conversation counts, not the order of the clicks.
        items = dialog.locator(".forward-list>div")
        expect(items).to_have_count(4)
        for index, text in enumerate(["第一条报价", "样品图", "稍后撤回的话", "最后一条地址"]):
            expect(items.nth(index)).to_contain_text(text)
        expect(dialog).to_contain_text("共 4 条")
        shot("many-choose")
        dialog.locator(".chat-results button").filter(has_text="目标客户").click()
        expect(thread.locator(".live-route")).to_contain_text(OTHER)
        expect(draft).to_have_value("第一条报价")
        expect(queue).to_contain_text("还有 3 条待转发")
        expect(button("放入下一条", queue)).to_have_count(0)
        assert not device.commands("send")
        shot("many-first")

        # The next one follows an accepted send, as a message of its own.
        draft.press("Enter")
        button("开启本次回复并预览", dialog).click()
        confirm("第一条报价", 1)
        expect(button("移除草稿附件")).to_be_visible()
        expect(draft).to_have_value("样品图")
        expect(queue).to_contain_text("还有 2 条待转发")
        shot("many-picture")
        button("开启附件发送").click()
        dialog.get_by_label("允许本次连接发送附件").check()
        button("开启附件发送", dialog).click()
        expect(dialog).not_to_be_visible()

        # The third one is recalled while it waits, so it is never copied.
        device.emit("desktop-change", id="GONE", phone=CONTACT, outgoing=False, body="", at=int(time()), change="revoke")
        expect(desk.locator(".live-row").filter(has_text="测试联系人")).to_contain_text("最后一条地址")
        page.wait_for_timeout(700)
        thread.get_by_label("确认使用原文说明", exact=True).check()
        button("在线发送").click()
        dialog.get_by_label("我已核对发件账号、收件号码和内容").check()
        assert not device.commands("media-send")
        button("确认发送这一条", dialog).click()
        media = command("media-send")
        assert media["phone"] == OTHER and media["text"] == "样品图" and b64decode(media["data"]) == PNG
        device.emit("private-uploaded", id=media["id"], at=int(time()))
        expect(page.locator(".notice")).to_contain_text("下一条未放入草稿")
        expect(queue).to_contain_text("还有 2 条待转发")
        expect(draft).to_have_value("")
        shot("many-recalled")
        button("跳过下一条", queue).click()
        expect(queue).to_contain_text("还有 1 条待转发")
        expect(draft).to_have_value("")
        button("放入下一条", queue).click()
        expect(draft).to_have_value("最后一条地址")
        expect(queue).to_have_count(0)
        draft.press("Enter")
        confirm("最后一条地址", 2)
        expect(draft).to_have_value("")
        assert len(device.commands("send")) == 2 and len(device.commands("media-send")) == 1

        # The menu offers the same selection. The rest of a batch can be dropped, and the draft stays.
        desk.locator(".live-row").filter(has_text="测试联系人").click()
        bubble("第一条报价").click(button="right")
        button("多选消息", dialog).click()
        pick("最后一条地址").check()
        button("转发", bar).click()
        dialog.locator(".chat-results button").filter(has_text="目标客户").click()
        expect(queue).to_contain_text("还有 1 条待转发")
        button("取消其余转发", queue).click()
        expect(queue).to_have_count(0)
        expect(draft).to_have_value("第一条报价")
        assert len(device.commands("send")) == 2
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1150:])
        shot("many-error")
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
        check(browser.new_context(viewport={"width": 1440, "height": 900}), home, runtime, shots)
        browser.close()
    print("PASS forwarding several: one message each, conversation order, review every time, recalled one left out, skip and cancel")
