"""A contact's typing and online state in the one open private chat. Offline only."""
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory
from time import localtime, sleep, strftime, time
import sys

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from workbench_media import HELD
from workbench_modes import workbench

SWITCH = "显示对方在线状态"


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True, media=True)
        call("desk.save", revision=0, options={"start": "chat"})
    device = HistoryDevice(runtime).profile(SELF, qr=True)
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(13000)
    expect.set_options(timeout=13000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    modal = page.locator("dialog[open]").last
    state = thread.locator(".chat-presence")

    def button(label, area=thread):
        return area.get_by_role("button", name=label, exact=True)

    def rpc(action, reject=False, **args):
        result = page.evaluate("req => window.presenceRpc(req)", dict(action=action, args=args))
        if reject:
            assert result.get("error"), action
        else:
            assert "result" in result, result
            return result["result"]

    def asked():
        return device.commands("desktop-presence")

    def started(before):
        return until(lambda: next((q for q in asked()[before:] if q["watch"]), None))

    def stopped(request):
        return until(lambda: next((q for q in asked() if not q["watch"] and q["request"] == request["request"]), None))

    def tell(watch, presence, **fields):
        device.emit("desktop-presence", **(dict(request=watch["request"], phone=watch["phone"], result="ok",
                                                presence=presence) | fields))

    def row(text):
        return desk.locator(".live-row").filter(has_text=text)

    def settings(enabled):
        button("消息设置", desk).click()
        toggle = modal.get_by_role("switch", name=SWITCH)
        expect(modal).to_contain_text("仅私聊 · 含正在输入，本账号也会显示在线")
        if enabled:
            text = modal.locator("#wa-presence")
            assert text.evaluate("el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height < 24")
        toggle.click()
        expect(toggle).to_be_checked(checked=enabled)
        expect(toggle).to_be_enabled()
        if enabled and len(sys.argv) > 1:
            page.screenshot(path=str(Path(sys.argv[1]) / "presence-setting.png"), animations="disabled")
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()

    def focus(on):
        page.evaluate("""on => {
          document.hasFocus = () => on
          window.dispatchEvent(new Event(on ? 'focus' : 'blur'))
        }""", on)

    try:
        page.evaluate("""() => {
          const dispatch = window.dispatch
          let session, id = 940000
          window.dispatch = async req => {
            const result = await dispatch(req)
            if(req.action==='session.unlock')session=result.result.session
            return result
          }
          window.presenceRpc=req=>dispatch({...req,id:++id,session})
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        button("解锁并进入", page).click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        button("关联设备", desk).click()
        page.locator('[data-connect-account="A"]').click()
        button("扫码登录 WhatsApp", modal).click()
        expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(modal).not_to_be_visible()
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        device.private("Second chat", phone=OTHER, key="SECOND")
        device.private("First inbound", key="FIRST")
        row("First inbound").click()
        expect(thread.get_by_label("回复草稿", exact=True)).to_be_editable()

        # Off by default: an open chat asks for nothing and the core refuses.
        device_row, = rpc("device.list")["rows"]
        assert device_row["peerStatus"] is False
        view = dict(role="assistant", account="A", phone=CONTACT, connection=device_row["ticket"],
                    approval=device_row["approval"], generation=device_row["generation"])
        rpc("workbench.presence", reject=True, **view)
        sleep(1.5)
        assert not asked()

        settings(True)
        first = started(0)
        assert first["phone"] == CONTACT and len(first["request"]) == 32
        expect(state).to_have_count(0)
        tell(first, "composing")
        expect(state).to_have_text("正在输入…")
        if len(sys.argv) > 1:
            page.screenshot(path=str(Path(sys.argv[1]) / "presence-typing.png"), animations="disabled")
        # The message itself ends the typing notice. An unrelated one does not.
        device.private("Another contact writes", phone=OTHER, key="SECOND-2")
        expect(row("Another contact writes")).to_be_visible()
        expect(state).to_have_text("正在输入…")
        device.private("Typed message", key="TYPED")
        expect(thread.locator(".message").last).to_contain_text("Typed message")
        expect(state).to_have_count(0)
        tell(first, "available")
        expect(state).to_have_text("在线")
        tell(first, "recording")
        expect(state).to_have_text("正在录音…")
        at = int(time())
        tell(first, "unavailable", lastSeen=at)
        expect(state).to_have_text("最后上线 今天 " + strftime("%H:%M", localtime(at)))
        if len(sys.argv) > 1:
            page.screenshot(path=str(Path(sys.argv[1]) / "presence-seen.png"), animations="disabled")
        # A hidden time, a future time and foreign or malformed packets never become a state.
        for fields in (dict(), dict(lastSeen=at + 86400), dict(lastSeen="soon"), dict(lastSeen=-5)):
            tell(first, "available")
            expect(state).to_have_text("在线")
            tell(first, "unavailable", **fields)
            expect(state).to_have_count(0)
        for wrong in (dict(phone=OTHER), dict(request="0" * 32), dict(presence="typing"), dict(result="other"),
                      dict(connectionId="11111111-1111-1111-1111-111111111111")):
            tell(first, **(dict(presence="available") | wrong))
        sleep(1.5)
        expect(state).to_have_count(0)
        tell(first, "", result="unnamed")
        expect(state).to_have_text("对方状态暂不可用")
        tell(first, "available")
        expect(state).to_have_text("在线")
        assert len([q for q in asked() if q["watch"]]) == 1

        # Another chat replaces the request. Late news of the first contact is dropped.
        before = len(asked())
        row("Another contact writes").click()
        second = started(before)
        assert second["phone"] == OTHER and second["request"] != first["request"]
        stopped(first)
        expect(state).to_have_count(0)
        tell(first, "composing")
        tell(second, "available")
        expect(state).to_have_text("在线")

        # A window in the background stops asking and shows nothing old.
        before = len(asked())
        focus(False)
        stopped(second)
        expect(state).to_have_count(0)
        sleep(1.5)
        assert not [q for q in asked()[before:] if q["watch"]]
        for wrong in (dict(phone=SELF), dict(account="B"), dict(role="third"), dict(generation=0),
                      dict(approval=-1), dict(connection="stale"), dict(threadId=1), dict(customerId=1)):
            rpc("workbench.presence", reject=True, **(view | wrong))
        assert not [q for q in asked()[before:] if q["watch"]]
        # A page that never comes back cannot leave the account shown as online.
        leased = rpc("workbench.presence", **view)
        until(lambda: next((q for q in asked()[before:] if q["watch"] and q["request"] == leased["request"]), None))
        assert rpc("workbench.presence", **view)["request"] == leased["request"]
        rpc("workbench.presence", request="0" * 32, cancel=True)
        sleep(8)
        stop = [q for q in asked() if not q["watch"] and q["request"] == leased["request"]]
        assert not stop
        sleep(9)
        stopped(leased)

        # A new connection starts over with its own request.
        before = len(asked())
        focus(True)
        third = started(before)
        tell(third, "available")
        expect(state).to_have_text("在线")
        before = len(asked())
        device.emit("reconnecting")
        expect(state).to_have_count(0)
        device.emit("online")
        device.emit("archive-ready")
        fourth = started(before)
        assert fourth["connectionId"] != third["connectionId"] and fourth["request"] != third["request"]
        tell(fourth, "available")
        expect(state).to_have_text("在线")

        # Filing the contact keeps the same line in the customer chat.
        assert rpc("workspace.snapshot")["customerCount"] == 0
        before = len(asked())
        button("建档并打开会话").click()
        button("确认建档并打开会话", modal).click()
        expect(button("建档并打开会话")).to_have_count(0)
        filed = started(before)
        assert filed["phone"] == OTHER
        tell(filed, "composing")
        expect(state).to_have_text("正在输入…")

        settings(False)
        stopped(filed)
        expect(state).to_have_count(0)
        before = len(asked())
        settings(True)
        last = started(before)
        page.evaluate("window.dispatchEvent(new Event('nexus-lock'))")
        stopped(last)
        assert not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-900:])
        print([(q["watch"], q["phone"], q["request"][:6]) for q in asked()])
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with TemporaryDirectory() as home, temporary_device(HELD) as runtime, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        browser.close()
    print("PASS presence is opt-in, limited to the chat in front, released on leave, lease and reconnect, and never guessed")
