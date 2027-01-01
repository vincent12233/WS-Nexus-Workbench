"""Optional send on Enter: off by default, private assistant text only, everything else still reviewed."""
import sys
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice, seed_private
from workbench_media import HELD
from workbench_modes import workbench


def check(context, home, runtime, shots=None):
    with workspace(home, create=True) as call:
        seed_private(call)
        device = HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="all", includeArchived=True)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, confirm=True, background=True, resume=True)
        call("desk.save", revision=0, options={"start": "chat"})
    first = len(device.commands("sync-settings"))
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(13000)
    expect.set_options(timeout=13000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    modal = page.locator("dialog[open]").last
    draft = thread.get_by_label("回复草稿", exact=True)
    sends = lambda: device.commands("send")

    def button(label, area=thread):
        return area.get_by_role("button", name=label, exact=True)

    def type_in(text):
        draft.fill(text)
        # The newest message is read first. Until then Enter keeps the draft.
        expect(button("在线发送")).to_be_enabled()

    def delivered(number, phone, text):
        command = until(lambda: sends()[number-1:])[0]
        assert len(sends()) == number and (command["phone"], command["text"]) == (phone, text)
        device.private(text, phone=phone, key=command["id"], outgoing=True, ack=2)
        device.emit("private-sent", id=command["id"])
        expect(draft).to_have_value("")
        expect(thread.locator(".message.outgoing").filter(has_text=text)).to_have_count(1)
        return command

    def switch(on):
        button("消息设置", desk).click()
        toggle = modal.get_by_role("switch", name="回车直接发送")
        expect(toggle).to_be_checked(checked=not on)
        toggle.click()
        expect(toggle).to_be_checked(checked=on)
        expect(toggle).to_be_enabled()
        if shots and on:
            page.screenshot(path=shots / "enter-setting.png", animations="disabled")
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        until(lambda: device.commands("sync-settings")[first:])
        device.emit("archive-ready")
        device.private("几点到？", key="ASK", at=int(time())-60)
        desk.locator(".live-row").filter(has_text="几点到？").click()
        expect(draft).to_be_editable()

        # Off by default. The option alone never opens sending.
        switch(True)
        type_in("三点到")
        draft.press("Enter")
        button("开启本次回复并预览", modal).click()
        expect(modal.get_by_label("待发送内容")).to_have_value("三点到")
        button("保留草稿", modal).click()
        switch(False)
        draft.press("Enter")
        expect(modal.get_by_label("待发送内容")).to_have_value("三点到")
        button("保留草稿", modal).click()
        assert not sends()

        # With it on, one key press sends exactly once without a dialog.
        switch(True)
        expect(thread.locator(".direct-keys")).to_contain_text("回车直接发送")
        draft.dispatch_event("keydown", dict(key="Enter", code="Enter", isComposing=True, bubbles=True))
        draft.dispatch_event("keydown", dict(key="Enter", code="Enter", repeat=True, bubbles=True))
        draft.press("Shift+Enter")
        expect(draft).to_have_value("三点到\n")
        draft.fill("三点到")
        page.wait_for_timeout(300)
        assert not sends()
        draft.evaluate("""el => {
          window.sawDialog = false
          new MutationObserver(() => {if (document.querySelector('dialog[open]')) window.sawDialog = true})
            .observe(document.body, {subtree: true, childList: true, attributes: true})
          for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}))
        }""")
        delivered(1, CONTACT, "三点到")
        assert not page.evaluate("window.sawDialog")

        # A quote goes along. The send button still opens the review.
        question = thread.locator(".message").filter(has_text="几点到？").first
        question.hover()
        button("引用回复", question).click()
        type_in("带上样品")
        draft.press("Enter")
        command = delivered(2, CONTACT, "带上样品")
        assert command["quote"]["id"] == "ASK"
        expect(modal).not_to_be_visible()
        draft.fill("先看一眼")
        button("在线发送").click()
        expect(modal.get_by_label("待发送内容")).to_have_value("先看一眼")
        button("保留草稿", modal).click()

        # An unknown outcome stops further sends until the phone was checked.
        draft.press("Enter")
        command = until(lambda: sends()[2:])[0]
        device.emit("private-command-error", id=command["id"], dispatched=True)
        expect(draft).not_to_be_editable()
        expect(thread.locator(".seat-warning")).to_contain_text("尚未确认")
        expect(button("在线发送")).to_be_enabled()
        expect(modal).not_to_be_visible()
        draft.press("Enter")
        expect(button("登记结果", modal)).to_be_disabled()
        assert len(sends()) == 3
        page.keyboard.press("Escape")

        # An unfiled number has its own composer and follows the same rule.
        device.private("你好，想问价格", phone=OTHER, key="NEW")
        desk.locator(".live-row").filter(has_text="你好，想问价格").click()
        expect(draft).to_be_editable()
        expect(draft).to_have_value("")
        type_in("稍后发您")
        draft.press("Enter")
        delivered(4, OTHER, "稍后发您")
        switch(False)
        type_in("再核对一次")
        draft.press("Enter")
        expect(modal.get_by_label("待发送内容")).to_have_value("再核对一次")
        assert len(sends()) == 4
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
    with temporary_device(HELD) as runtime, sync_playwright() as p, TemporaryDirectory() as home:
        browser = p.chromium.launch(executable_path=which("google-chrome") or which("chromium"))
        check(browser.new_context(viewport={"width": 1500, "height": 950}), home, runtime, shots)
        browser.close()
    print("PASS optional send on Enter: default review, single send, quote, uncertainty and unfiled numbers")
