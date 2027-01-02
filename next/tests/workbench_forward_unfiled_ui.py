"""Forward from a private chat without a profile, through the real window. Synthetic device only."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, group_chat, workspace
from device import SELF, grant, poll
from device_direct import temporary_device
from device_history import HistoryDevice, seed_private
from private_submission import HELD
from workbench_modes import workbench

UNFILED = "+12025550177"
PEOPLE = {f"客户{n}": f"+1202555016{n}" for n in range(1, 3)}


def check(context, home, runtime, shots):
    with workspace(home, create=True) as call:
        seed_private(call)
        rows = {}
        for name, phone in PEOPLE.items():
            rows[name] = group_chat(call, name, phone)
            call("workspace.record", account="A", threadId=rows[name]["threadId"], text="上次联系" + name, outgoing=False)
        HistoryDevice(runtime).profile(SELF)
        ticket = call("device.probe", **grant(call, "A"), scope="all", me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", scope="all", ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat"})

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
    choice = lambda name: dialog.locator(".chat-results button").filter(has_text=name)

    def button(name, area=thread):
        return area.get_by_role("button", name=name, exact=True)

    def shot(name):
        if shots:
            page.screenshot(animations="disabled", path=str(shots / (name + ".png")))

    def send(name, text):
        number = len(device.commands("send")) + 1
        expect(thread.locator(".live-route")).to_contain_text(PEOPLE[name])
        expect(draft).to_have_value(text)
        draft.press("Enter")
        if number == 1:
            button("开启本次回复并预览", dialog).click()
        expect(dialog.get_by_label("待发送内容")).to_have_value(text)
        expect(dialog.locator(".chat-routing")).to_contain_text(PEOPLE[name])
        assert len(device.commands("send")) == number - 1
        button("确认发送这一条", dialog).click()
        for _ in range(300):
            if len(device.commands("send")) == number:
                break
            page.wait_for_timeout(50)
        sent = device.commands("send")[number - 1]
        assert (sent["phone"], sent["text"]) == (PEOPLE[name], text)
        device.private(text, phone=PEOPLE[name], key=sent["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=sent["id"])

    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          let session, id = 930000
          window.dispatch = async req => {
            const result = await dispatch(req)
            if (result.result?.session) session = result.result.session
            return result
          }
          window.rawCall = (action, args) => dispatch({id: ++id, action, args, session})
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        expect(desk).to_be_visible()
        for _ in range(300):
            if device.commands("sync-settings"):
                break
            page.wait_for_timeout(50)
        device.emit("archive-ready")
        now = int(time()) - 60
        device.private("活动时间", phone=UNFILED, key="ONE", at=now)
        device.private("[限时消息未保存]", phone=UNFILED, key="GONE", at=now + 1)
        device.private("活动地址", phone=UNFILED, key="TWO", at=now + 2)
        desk.locator(".live-row").filter(has_text="活动地址").click()
        expect(bubble("活动地址")).to_be_visible()
        bubble("限时消息未保存").hover()
        expect(button("转发", bubble("限时消息未保存"))).to_have_count(0)

        # One click copies one message. The chat it came from keeps no profile and no draft.
        bubble("活动地址").hover()
        button("转发", bubble("活动地址")).click()
        expect(dialog).to_contain_text("已建档会话")
        shot("unfiled-choose")
        button("再选几条一起转发", dialog).click()
        expect(thread.locator(".message input[type=checkbox]")).to_have_count(2)
        bubble("活动时间").get_by_label("选择消息", exact=True).check()
        expect(thread.locator(".chat-selection")).to_contain_text("已选 2 条")
        shot("unfiled-select")
        button("转发", thread.locator(".chat-selection")).click()
        button("转发给多个会话", dialog).click()
        choice("客户1").click()
        choice("客户2").click()
        button("写入 2 个会话的草稿", dialog).click()
        expect(dialog).not_to_be_visible()
        assert not device.commands("send")
        send("客户1", "活动时间")
        send("客户1", "活动地址")
        expect(draft).to_have_value("")
        button("打开「客户2」", queue).click()
        send("客户2", "活动时间")
        send("客户2", "活动地址")
        expect(draft).to_have_value("")
        expect(queue).to_have_count(0)
        assert len(device.commands("send")) == 4
        # The number is still unfiled and nothing was written for it.
        pending = page.evaluate("args => window.rawCall('assistant.pending', args)", dict(account="A", phone=UNFILED))["result"]
        assert len(pending["rows"]) == 3 and not pending["composer"]["draft"] and not pending["linkedThread"], pending
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1150:])
        shot("unfiled-error")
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
    print("PASS forwarding from an unfiled chat in the window: filed targets only, several messages and targets, review every time")
