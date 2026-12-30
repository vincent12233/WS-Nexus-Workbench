"""Offline Windows direct-mode QR pairing. Attachment consent is per connection."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, group_chat, workspace
from device import CONTACT, grant, poll, solid_png
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT, SELF
from workbench_modes import workbench


def check(browser, home, runtime, authorized, opt_in, shots=None):
    with workspace(home, create=True) as call:
        if authorized is not None:
            bind(call, "A", "assistant")
            call("assistant.authorize", account="A", archive=authorized!="blocked", media=authorized is True,
                 mode="双向", language="英语", block=True, model=True)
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
        login = page.get_by_role("button", name="登录 WhatsApp 并同步私聊").first
        setup = page.locator("dialog[open]").last
        if authorized is None:
            quick = login
            scope = page.locator(".wa-first")
        else:
            login.click()
            quick = setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True)
            scope = setup
        expect(quick).to_be_visible()
        box = scope.get_by_role("checkbox", name="接收私聊附件")
        expect(box).not_to_be_checked()
        expect(scope.get_by_role("textbox")).to_have_count(0)
        if authorized is True:
            box.check()
            expect(setup).to_contain_text("手机返回的历史")
            setup.get_by_text("手动设置（可选）").click()
            expect(setup.get_by_label("本次允许媒体附件")).not_to_be_checked()
            setup.get_by_text("返回快捷扫码").click()
            expect(box).not_to_be_checked()
        if opt_in:
            box.check()
        page.evaluate("""() => {
          const dispatch = window.dispatch
          window.grants = []
          window.loginCalls = []
          let session
          window.inspectSettings = async () => {
            const res = await dispatch({id:900001,session,action:"assistant.settings",args:{role:"assistant"}})
            if(res.error)throw Error(res.error)
            return res.result
          }
          window.dispatch = req => {
            if(req.session)session=req.session
            if (['desk.newWhatsApp','desk.allowPrivateLogin'].includes(req.action)) window.loginCalls.push(req.action)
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
        assert start["resume"] and start["background"]
        created = page.evaluate("window.loginCalls")
        assert created == (["desk.newWhatsApp"] if authorized is None else
                           ["desk.allowPrivateLogin"] if authorized=="blocked" or not authorized and opt_in else [])
        record, = page.evaluate("window.inspectSettings()")
        assert record["archive"] and record["media"] is (opt_in or authorized is True)
        if authorized is not None:
            assert record["block"] and record["model"] and record["mode"]=="双向" and record["language"]=="英语"
        else:
            assert not record["model"]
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


def reconnect(browser, home, runtime, from_inbox=False, shots=None):
    """An offline unlock waits. Manual reconnection reuses the saved scope without a form."""
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        call("desk.newWhatsApp", role="assistant", firstAssistant=True, confirm=True, expect_error="已有助理账号")
        chat = group_chat(call, "林晨", CONTACT, account="A")
        call("workspace.record", threadId=chat["threadId"], text="请问样品什么时候可以寄出？", outgoing=False)
        call("workspace.draft", threadId=chat["threadId"], text="样品已经寄出，预计周五送达。")
        HistoryDevice(runtime).profile(SELF)
        scope = dict(scope="single", peer=CONTACT)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, background=True, resume=True, confirm=True)
        saved = dict(account="A", role="assistant", generation=grant(call)["generation"])
        call("desk.save", revision=0, options=dict(start="chat", chatInbox="assistant", directInbox=saved))
    with workspace(home) as call:
        info, = call("device.syncOverview", forSettings=True)["rows"]
        assert info["savedPlan"] and not call("device.list")["rows"]
        call("device.resume", **saved, revision=info["revision"] + 1, expect_error="授权已变化")
        assert not call("device.list")["rows"]
    fixture = HistoryDevice(runtime).profile(SELF)
    context = browser.new_context(offline=True, viewport={"width": 1280, "height": 800})
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(16000)
    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          window.operations = []
          window.dispatch = req => {
            if (["desk.newWhatsApp", "device.resume", "device.probe", "device.start", "device.stop"].includes(req.action))
              window.operations.push(req.action)
            return dispatch(req)
          }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        settings = page.get_by_role("button", name="消息设置", exact=True)
        dialog = page.get_by_role("dialog", name="消息设置")
        expect(page.get_by_label("收件箱账号", exact=True)).to_have_value("assistant/A")
        expect(page.locator(".live-row .draft-label")).to_have_text("草稿")
        if from_inbox:
            if shots:
                page.screenshot(animations="disabled", path=str(shots / "restore-inbox.png"))
            page.get_by_role("button", name="恢复接收", exact=True).click()
            expect(page.locator(".direct-online")).to_have_text("在线 1 / 1", timeout=14000)
            expect(page.locator("dialog[open]")).to_have_count(0)
            settings.click()
        else:
            settings.click()
            button = dialog.get_by_role("button", name="恢复接收", exact=True)
            expect(button).to_be_visible(timeout=12000)
            expect(dialog.get_by_role("textbox")).to_have_count(0)
            expect(dialog.get_by_role("checkbox")).to_have_count(0)
            expect(dialog.get_by_text("清除本机配对", exact=True)).to_have_count(0)
            if shots:
                page.screenshot(animations="disabled", path=str(shots / "restore-settings.png"))
            # Both events arrive before the first RPC returns.
            button.evaluate("button => { button.click(); button.click() }")
        dialog.locator(".wa-auto summary").click(timeout=14000)
        expect(dialog.get_by_role("switch", name="A 自动恢复接收")).to_be_checked(timeout=14000)
        expect(dialog).to_contain_text("指定号码")
        expect(page.locator("dialog[open]")).to_have_count(1)
        assert page.evaluate("window.operations") == ["device.resume"]
        assert [event["phone"] for event in fixture.commands("add")] == [CONTACT]
        assert not fixture.commands("desktop-read") and not fixture.commands("send")
        assert not errors, errors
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
        for authorized, opt_in in [(None, False), (None, True), (True, True), (True, False), (False, False), (False, True), ("blocked", False)]:
            with TemporaryDirectory() as home:
                check(browser, home, runtime, authorized, opt_in, shots)
        for from_inbox in (False, True):
            with TemporaryDirectory() as home:
                reconnect(browser, home, runtime, from_inbox, shots)
        browser.close()
    print("PASS direct assistant private attachments require authorization and explicit opt-in")
