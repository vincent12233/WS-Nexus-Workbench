"""Run the M1 UI, real Bridge, loopback translation fixture and paired-device double."""
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
import sys

from playwright.sync_api import sync_playwright, expect
from capture import workspace, PASSWORD
from workbench_modes import workbench
from device import SELF, CONTACT, grant, poll
from device_direct import temporary_device
from device_history import HistoryDevice, seed_private
from model import service
from private_submission import HELD


def check(context, server, home, runtime):
    with workspace(home, create=True) as call:
        target = seed_private(call)
        call("assistant.authorize", account="A", archive=True, model=True, mode="双向", block=True)
        call("workspace.record", threadId=target["threadId"], text="¿Podemos hablar mañana?", outgoing=False)
        HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat"})
    dev = HistoryDevice(runtime).profile(SELF)
    page, process, errors = workbench(context, home, device=True)
    chat = page.locator('[data-screen="chat"]')
    modal = page.locator("dialog[open]").last
    page.set_default_timeout(12000)
    expect.set_options(timeout=12000)

    def click(label, area=chat):
        area.get_by_role("button", name=label, exact=True).click()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入",page)
        expect(chat).to_be_visible()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        chat.get_by_title("测试联系人 · 助理 A",exact=True).click()
        expect(chat.locator(".message")).to_contain_text("¿Podemos hablar mañana?")
        assert not server.posts
        server.answer = "明天可以聊聊吗？"
        click("本机双语翻译")
        modal.get_by_label("本机端口").fill(str(server.server_port))
        modal.get_by_label("本机模型名称").fill("local-demo:1")
        click("同意并开启",modal)
        expect(chat.get_by_label("中文译文")).to_contain_text(server.answer)
        language = chat.get_by_label("回复目标语言")
        language.select_option("英语")
        reply = chat.get_by_label("回复草稿",exact=True)
        preview = chat.get_by_label("外发译文")
        server.answer = "Please confirm 12,000."
        reply.fill("请确认 1,200。")
        expect(preview).to_have_value(server.answer)
        expect(chat.get_by_text("请核对数字和链接", exact=True)).to_be_visible()
        server.answer = "Confirme 1,200."
        language.select_option("西班牙语")
        expect(preview).to_have_value(server.answer)
        server.answer = "Mañana a las 10."
        reply.fill("明天 10 点。")
        expect(preview).to_have_value(server.answer)
        preview.fill("Mañana a las 11.")
        expect(chat.get_by_text("请核对数字和链接",exact=True)).to_be_visible()
        count = len(server.posts)
        click("发原文")
        expect(preview).not_to_be_visible()
        click("发译文")
        expect(preview).to_have_value("Mañana a las 11.")
        assert len(server.posts) == count
        preview.fill(server.answer)
        expect(chat.get_by_text("请核对数字和链接",exact=True)).not_to_be_visible()
        if len(sys.argv)>1:
            page.screenshot(animations="disabled", path=str(Path(sys.argv[1]) / "workbench-bilingual.png"))
        reply.dispatch_event("keydown", dict(key="Enter", code="Enter", isComposing=True, bubbles=True))
        expect(modal).not_to_be_visible()
        click("在线发送")
        modal.get_by_label("允许本次连接逐条发送").check()
        click("开启在线回复",modal)
        expect(modal).not_to_be_visible()
        assert not dev.commands("send")
        click("在线发送")
        expect(modal.get_by_label("待发送内容")).to_have_value(server.answer)
        assert not dev.commands("send")
        if len(sys.argv)>1:
            page.screenshot(animations="disabled", path=str(Path(sys.argv[1]) / "workbench-confirm.png"))
        modal.get_by_label("我已核对发件账号、收件号码和内容").check()
        click("确认发送这一条",modal)
        # Let Playwright continue to serve the bridge while waiting for the helper.
        for _ in range(120):
            if dev.commands("send"):
                break
            page.wait_for_timeout(50)
        message, = dev.commands("send")
        assert message["text"] == server.answer
        dev.private(server.answer, key=message["id"], outgoing=True, ack=2)
        dev.emit("private-sent", id=message["id"])
        expect(reply).to_have_value("")
        expect(chat.locator(".message.outgoing")).to_contain_text(server.answer)
        server.answer = 503
        reply.fill("One more question")
        expect(chat.get_by_role("button", name="重新翻译", exact=True)).to_be_visible()
        expect(chat.get_by_role("button", name="在线发送", exact=True)).to_be_disabled()
        click("发原文")
        click("在线发送")
        expect(modal.get_by_label("待发送内容")).to_have_value("One more question")
        assert len(dev.commands("send"))==1 and not errors, errors
    except Exception:
        print("page errors",errors, page.locator("body").inner_text()[-1400:])
        if len(sys.argv)>1:
            page.screenshot(animations="disabled", path=str(Path(sys.argv[1]) / "workbench-error.png"))
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    with temporary_device(HELD) as runtime, TemporaryDirectory() as home, service() as local, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(viewport=dict(width=1540,height=950)), local, home, runtime)
        browser.close()
    print("PASS M1 local bilingual private thread, translated-only review and single device submission")
