"""Exercise automatic local reads in the real desktop UI with a disposable mock phone."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import connect
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, bind
from live_inbox import record
from seat_history import room


def exercise(context, home, runtime, call):
    bind(call, "A", "assistant")
    call("assistant.authorize", account="A", archive=True)
    group_customer(call, "Riya", OTHER)
    for phone, size in [(OTHER, 100), (CONTACT, 50)]:
        call("assistant.import", account="A", phone=phone, privateConfirmed=True,
             rows=[dict(stamp="2025-03-12 11:12", direction="回复", external=f"item-{n}",
                        body=f"上一批消息 {n}") for n in range(size)])
    support = room(call, "support", "S")
    for i in range(50):
        record(call, support, "", f"上一批消息 {i}", True)
    device = HistoryDevice(runtime).profile(SELF)
    ticket = call("device.probe", **grant(call), scope="all", me=SELF, consent=True)["ticket"]
    assert poll(call, ticket)["phase"] == "ready"
    call("device.start", ticket=ticket, scope="all", background=True, confirm=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")

    page, process, errors = connect(context, home)
    page.set_default_timeout(15000)
    expect.set_options(timeout=15000)
    messages = page.locator(".chat-center .messages")
    total = page.locator(".live-total b")
    chat = page.locator("nav [data-page=chat]")
    session = context.new_cdp_session(page)

    def click(name):
        page.get_by_role("button", name=name, exact=True).click()

    def unread(n):
        expect(total).to_have_text(str(n))
        assert sum(call("chat.unread").values()) == n

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        chat.click()
        page.set_viewport_size(dict(width=880, height=800))
        for name, incoming, latest in [
            ("Riya", lambda text: device.private(text, phone=OTHER), "当前为历史上下文 · 返回最新消息"),
            (CONTACT, lambda text: device.private(text), "有新增消息 · 查看最新"),
            (support["name"], lambda text: record(call, support, "Neha", text), "返回最新"),
        ]:
            row = page.locator(".live-row").filter(has_text=name)
            row.click()
            expect(messages).to_contain_text("上一批消息")
            unread(0)
            # The global navigation drawer leaves document.hasFocus() true.
            click("切换侧栏")
            expect(page.locator("main[inert]")).to_be_visible()
            covered = "侧栏遮挡 " + name
            incoming(covered)
            expect(messages).to_contain_text(covered)
            page.wait_for_timeout(200)
            unread(1)
            page.keyboard.press("Escape")
            expect(page.locator("main[inert]")).to_have_count(0)
            unread(0)

            click("客户资料分屏")
            expect(page.locator(".desk-dock")).to_be_visible()
            covered = "资料遮挡 " + name
            incoming(covered)
            expect(messages).to_contain_text(covered)
            page.wait_for_timeout(200)
            unread(1)
            click("收起资料")
            unread(0)

            # Chromium normally emulates focus even in background tabs.
            other = context.new_page()
            session.send("Emulation.setFocusEmulationEnabled", {"enabled": False})
            page.wait_for_function("() => !document.hasFocus()")
            blurred = "窗口失焦 " + name
            incoming(blurred)
            expect(messages).to_contain_text(blurred)
            page.wait_for_timeout(200)
            unread(1)
            session.send("Emulation.setFocusEmulationEnabled", {"enabled": True})
            other.close()
            unread(0)

            page.get_by_label("切换已打开的页面").select_option("home")
            expect(messages).to_be_hidden()
            hidden = "后台会话 " + name
            incoming(hidden)
            expect(chat).to_have_attribute("aria-description", "1 条未读消息")
            assert sum(call("chat.unread").values()) == 1
            click("返回来源")
            expect(messages).to_be_visible()
            expect(messages).to_contain_text(hidden)
            unread(0)

            # Lose the first row of the current page by receiving just one
            # message in another view. Restoring the reader cannot clear it.
            messages.evaluate("el => el.scrollTop = 0")
            expect(messages).to_have_class("messages scrolled-away")
            anchor = messages.locator("[data-live-id]").first.get_attribute("data-live-id")
            click("四栏总览")
            new = "切走之后 " + name
            incoming(new)
            expect(row).to_contain_text(new)
            unread(1)
            row.click()
            expect(messages.locator(f'[data-live-id="{anchor}"]')).to_be_in_viewport()
            unread(1)
            click(latest)
            expect(messages).to_contain_text(new)
            unread(0)
            click("四栏总览")
            print("PASS covered and restored", name, flush=True)
        assert not device.commands("desktop-read") and not device.commands("send")
        assert not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-700:])
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=10)
        call("device.stop", ticket=ticket)


if __name__ == "__main__":
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, workspace(home, create=True) as call, sync_playwright() as pw:
        # The standalone headless shell can keep both tabs focused. Exercise real tab focus
        # with the full Chromium binary even when it isn't linked on PATH (e.g. Windows).
        browser = pw.chromium.launch(executable_path=which("chromium") or pw.chromium.executable_path)
        exercise(browser.new_context(offline=True, viewport=dict(width=1366, height=800)), home, runtime, call)
        browser.close()
