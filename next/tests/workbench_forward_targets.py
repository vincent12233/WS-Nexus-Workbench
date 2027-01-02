"""Forward to several private conversations. Every one gets its own draft and is reviewed by hand. Synthetic device only."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, group_chat, workspace
from device import CONTACT, SELF, grant, poll
from device_direct import temporary_device
from device_history import HistoryDevice, seed_private
from private_submission import HELD
from workbench_modes import workbench

PEOPLE = {f"客户{n}": f"+1202555016{n}" for n in range(1, 7)}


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
        device.private("活动时间", key="ONE", at=now)
        device.private("活动地址", key="TWO", at=now + 1)
        desk.locator(".live-row").filter(has_text="测试联系人").click()
        bubble("活动时间").hover()
        button("转发", bubble("活动时间")).click()
        button("再选几条一起转发", dialog).click()
        bubble("活动地址").get_by_label("选择消息", exact=True).check()
        button("转发", thread.locator(".chat-selection")).click()

        # Nothing is written while choosing, and a sixth conversation is refused.
        button("转发给多个会话", dialog).click()
        expect(button("写入 0 个会话的草稿", dialog)).to_be_disabled()
        for n in range(1, 6):
            choice(f"客户{n}").click()
        choice("客户6").click()
        expect(dialog.get_by_role("alert")).to_contain_text("最多转发给 5 个会话")
        button("移除 客户5", dialog).click()
        choice("客户4").click()
        expect(choice("客户4")).to_have_attribute("aria-pressed", "false")
        # A choice stays while another name is searched for.
        dialog.get_by_placeholder("查找目标会话").fill("客户2")
        expect(choice("客户1")).to_have_count(0)
        expect(button("移除 客户1", dialog)).to_be_visible()
        shot("targets-choose")
        # One of them gets a draft of its own in the meantime. It is kept, and the others go on.
        row = rows["客户3"]
        result = page.evaluate("args => window.rawCall('workspace.draft', args)", dict(
            role="assistant", account="A", threadId=row["threadId"], customerId=row["id"],
            generation=1, text="手写的草稿", expectedDraft=""))
        assert not result.get("error"), result
        button("写入 3 个会话的草稿", dialog).click()
        expect(dialog).not_to_be_visible()
        expect(page.locator(".notice")).to_contain_text("未写入 客户3")
        assert not device.commands("send")

        expect(queue).to_contain_text("还有 1 条待转发")
        send("客户1", "活动时间")
        expect(draft).to_have_value("活动地址")
        expect(queue).to_contain_text("还有 1 个会话待核对")
        shot("targets-first")
        send("客户1", "活动地址")
        # The window never changes the conversation by itself.
        expect(draft).to_have_value("")
        expect(thread.locator(".live-route")).to_contain_text(PEOPLE["客户1"])
        expect(desk.locator(".live-row").filter(has_text="客户1")).not_to_contain_text("草稿")
        shot("targets-next")
        button("打开「客户2」", queue).click()
        send("客户2", "活动时间")
        send("客户2", "活动地址")
        expect(draft).to_have_value("")
        expect(queue).to_have_count(0)
        assert len(device.commands("send")) == 4
        desk.locator(".live-row").filter(has_text="客户3").click()
        expect(draft).to_have_value("手写的草稿")
        expect(queue).to_have_count(0)
        desk.locator(".live-row").filter(has_text="客户1").click()
        expect(thread.locator(".live-route")).to_contain_text(PEOPLE["客户1"])
        expect(queue).to_have_count(0)
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1150:])
        shot("targets-error")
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
    print("PASS forwarding to several conversations: limit, own drafts, a refused target, review every time, no automatic switch")
