"""Offline Windows direct-mode QR pairing. Attachment consent is per connection."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import solid_png
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT, SELF
from workbench_modes import workbench


def check(browser, home, runtime, authorized, opt_in, shots=None):
    with workspace(home, create=True) as call:
        if authorized is not None:
            bind(call, "A", "assistant")
            call("assistant.authorize", account="A", archive=True, media=authorized)
        call("desk.save", revision=0, options={"start": "chat"})
    fixture = HistoryDevice(runtime).profile(SELF, qr=True)
    context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(8000)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(page.locator('[data-screen="chat"]')).to_be_visible(timeout=15000)
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        page.get_by_role("button", name="登录 WhatsApp 并同步私聊").first.click()
        choose = page.get_by_role("button", name="助理 A · 测试设备-A")
        quick = page.get_by_role("button", name="扫码登录 WhatsApp", exact=True)
        expect(choose.or_(quick).first).to_be_visible()
        if choose.is_visible():
            choose.click()
        setup = page.locator("dialog[open]").last
        expect(quick).to_be_visible()
        box = setup.get_by_role("checkbox", name="接收私聊附件")
        if authorized:
            expect(box).not_to_be_checked()
            box.check()
            expect(setup).not_to_contain_text("不开启附件")
            setup.get_by_text("手动设置（可选）").click()
            expect(setup.get_by_label("本次允许媒体附件")).not_to_be_checked()
            setup.get_by_text("返回快捷扫码").click()
            expect(box).not_to_be_checked()
            if opt_in:
                box.check()
        elif authorized is not None:
            expect(box).to_have_count(0)
            expect(setup.get_by_role("button", name="检查助理授权")).to_be_visible()
        page.evaluate("""() => {
          const dispatch = window.dispatch
          window.grants = []
          window.dispatch = req => {
            if (['device.probe', 'device.start'].includes(req.action)) window.grants.push(req.args)
            return dispatch(req)
          }
        }""")
        quick.click()
        image = setup.get_by_alt_text("本机会话配对码")
        expect(image).to_be_visible(timeout=15000)
        # The paired-device double supplies a solid PNG, never a live credential.
        expect(image).to_have_attribute("src", "data:image/png;base64," + solid_png())
        heading = setup.get_by_role("heading", name="使用手机登录 WhatsApp")
        expect(heading).to_be_visible()
        expect(setup.get_by_role("timer")).to_be_visible()
        expect(setup).to_contain_text("扫码后自动核对登录号码")
        if opt_in:
            for width, height, suffix in [(1440, 900, ""), (390, 844, "-narrow")]:
                page.set_viewport_size({"width": width, "height": height})
                assert setup.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
                title, code = heading.bounding_box(), image.bounding_box()
                assert code["width"] >= 170 and abs(code["width"] - code["height"]) < 2
                if suffix:
                    assert title["y"] + title["height"] <= code["y"]
                else:
                    assert title["x"] + title["width"] <= code["x"]
                if shots:
                    page.screenshot(animations="disabled", path=str(shots / f"workbench-pairing{suffix}.png"))
            page.set_viewport_size({"width": 1440, "height": 900})
        fixture.emit("online")
        expect(setup).to_have_count(0, timeout=20000)
        settings = until(lambda: fixture.commands("sync-settings"))[0]
        assert settings["historyMedia"] is opt_in and settings["includeArchived"]
        probe, start = page.evaluate("window.grants")
        assert bool(probe.get("media")) == bool(start.get("media")) == opt_in
        assert not start["autoRead"] and not start["send"] and not start.get("sendFiles")
        if authorized is None:
            fixture.private("Do you have a catalogue?", key="FIRST")
            entry = page.locator(".direct-desk .live-row").filter(has_text="Do you have a catalogue?")
            entry.click(timeout=15000)
            expect(page.locator(".direct-thread .message")).to_contain_text("Do you have a catalogue?")
            expect(page.get_by_role("button", name="核对客户", exact=True)).to_be_visible()
            assert not fixture.commands("send")
        assert not page.evaluate("window.testWebCalls") and len(context.pages) == 1
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-700:])
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("shots", type=Path, nargs="?", help="optional directory for offline pairing screenshots")
    shots = parser.parse_args().shots
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    with temporary_device(SCRIPT) as runtime, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for authorized, opt_in in [(None, False), (True, True), (True, False), (False, False)]:
            with TemporaryDirectory() as home:
                check(browser, home, runtime, authorized, opt_in, shots)
        browser.close()
    print("PASS direct assistant private attachments require authorization and explicit opt-in")
