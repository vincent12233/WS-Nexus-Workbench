"""Account-strip ordering stays per account, carries no pasteable text and changes no permission."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace  # noqa: E402
from device_direct import temporary_device, until  # noqa: E402
from device_history import HistoryDevice  # noqa: E402
from direct_groups import bind  # noqa: E402
from quick_pairing import SCRIPT  # noqa: E402
from workbench_modes import workbench  # noqa: E402

ACCOUNTS = {"A": "+12025550221", "B": "+12025550222", "C": "+12025550223"}
DRAFT = "拖动不应改变这份草稿"


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        customer = group_customer(call, "排序联系人", "+12025550123")
        for code in ACCOUNTS:
            bind(call, code, "assistant")
            call("assistant.authorize", account=code, archive=True)
            chat = call("workspace.start", account=code, customerId=customer["id"])
            call("workspace.record", account=code, threadId=chat["threadId"], customerId=customer["id"],
                 text="排序测试来信", outgoing=False)
        call("desk.save", revision=0, options={"start": "chat"})

    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(18000)
    expect.set_options(timeout=18000)
    desk = page.locator(".direct-desk")
    devices, tickets = {}, {}

    def tab(code):
        return desk.get_by_role("button", name="切换到助理 " + code, exact=True)

    def labels():
        return [value.removeprefix("切换到助理 ") for value in desk.locator(".direct-seats button").evaluate_all(
            "items=>items.map(x=>x.getAttribute('aria-label'))")]

    def order():
        return page.evaluate("() => window.inspectInbox('desk.options')")["options"].get("seatOrder", {}).get("assistant", [])

    def rows():
        result = page.evaluate("() => window.inspectInbox('device.list')")
        assert not result["errors"], result["errors"]
        return {item["account"]: item for item in result["rows"]}

    def auth_rows():
        return {code: {key: row[key] for key in ("phase", "send", "autoRead", "autoResume", "background", "phone")}
                for code, row in rows().items()}

    def pair(code):
        device = devices[code] = HistoryDevice(runtime).profile(ACCOUNTS[code], qr=True)
        desk.get_by_role("button", name="关联设备", exact=True).click()
        page.locator('[data-connect-account="' + code + '"]').click()
        setup = page.locator("dialog[open]").last
        setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
        expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(setup).to_have_count(0)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        tickets[code] = rows()[code]["ticket"]

    try:
        page.evaluate("""() => {
            const dispatch = window.dispatch
            let session
            window.linkOperations = []
            window.dispatch = async request => {
                if (['device.probe','device.start','device.stop','device.forget','device.control','device.resume'].includes(request.action))
                    window.linkOperations.push(request.action)
                const result = await dispatch(request)
                if (request.action === 'session.unlock') session = result.result.session
                return result
            }
            window.inspectInbox = async (action, args = {}) => {
                const response = await window.dispatch({id: 900001, session, action, args})
                if (response.error) throw Error(response.error)
                return response.result
            }
            window.dragTypes = []
            document.addEventListener('dragstart', event => {
                const data = event.dataTransfer
                window.dragTypes.push({types: [...data.types], plain: data.getData('text/plain')})
            })
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(desk).to_be_visible()
        # Seed the app navigation stack. Alt+Left on an account must never
        # activate the global back shortcut, even at the edge of the strip.
        page.locator('.nav-item[data-page="home"]:visible').first.click()
        page.locator('.nav-item[data-page="chat"]:visible').first.click()
        expect(desk).to_be_visible()
        for code in ACCOUNTS:
            pair(code)
        assert labels() == ["A", "B", "C"]
        tab("A").click()
        expect(tab("A")).to_have_attribute("aria-pressed", "true")
        desk.locator(".unified-list .live-row").first.click()
        thread = desk.locator(".direct-thread")
        expect(thread).to_contain_text("排序测试来信")
        editor = thread.get_by_label("回复草稿", exact=True)
        editor.fill(DRAFT)

        before_auth = auth_rows()
        before_ops = list(page.evaluate("window.linkOperations"))
        for items in before_auth.values():
            assert items["background"] and not items["send"] and not items["autoRead"], items

        # Drag the inactive C onto active A: order changes, active account and draft do not.
        page.evaluate("window.dragTypes = []")
        tab("C").drag_to(tab("A"))
        until(lambda: labels() == ["C", "A", "B"])
        expect(tab("A")).to_have_attribute("aria-pressed", "true")
        expect(editor).to_have_value(DRAFT)
        assert order() == ["C", "A", "B"], order()
        drags = page.evaluate("window.dragTypes")
        assert drags, "dragstart did not fire"
        assert drags[0]["types"] == ["application/x-wsnexus-seat"], drags
        assert all("text/plain" not in [kind.lower() for kind in drag["types"]] and not drag["plain"] for drag in drags), drags

        # Dropping an account chip on the draft box must not type the account code/text there.
        page.evaluate("window.dragTypes = []")
        tab("B").drag_to(editor)
        page.wait_for_timeout(250)
        expect(editor).to_have_value(DRAFT)
        assert labels() == ["C", "A", "B"] and order() == ["C", "A", "B"], (labels(), order())

        # Keyboard reorder uses the same per-role storage and keeps the active account active.
        tab("A").focus()
        page.keyboard.press("Alt+ArrowLeft")
        until(lambda: labels() == ["A", "C", "B"])
        assert order() == ["A", "C", "B"], order()
        expect(tab("A")).to_have_attribute("aria-pressed", "true")
        expect(editor).to_have_value(DRAFT)
        tab("A").focus()
        page.keyboard.press("Alt+ArrowLeft")
        expect(desk).to_be_visible()
        expect(editor).to_have_value(DRAFT)
        assert order() == ["A", "C", "B"]

        # Stop C. Its row disappears, but C must keep its stored slot while A/B are reordered.
        page.evaluate("ticket => window.inspectInbox('device.stop', {ticket})", tickets["C"])
        until(lambda: set(rows()) == {"A", "B"})
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
        until(lambda: labels() == ["A", "B"])
        assert labels() == ["A", "B"] and order() == ["A", "C", "B"], (labels(), order())
        after_stop_ops = list(page.evaluate("window.linkOperations"))
        assert after_stop_ops == before_ops + ["device.stop"], after_stop_ops
        tab("B").drag_to(tab("A"))
        until(lambda: labels() == ["B", "A"])
        assert order() == ["B", "C", "A"], order()  # C stays in slot 1 while A/B swap around it.
        expect(tab("A")).to_have_attribute("aria-pressed", "true")
        expect(editor).to_have_value(DRAFT)

        # No socket send/read/auto-resume permission changed, and no device was touched by sorting.
        after_auth = auth_rows()
        for code in ("A", "B"):
            assert after_auth[code] == before_auth[code], (code, before_auth[code], after_auth[code])
        assert list(page.evaluate("window.linkOperations")) == after_stop_ops
        page.get_by_role("button", name="立即锁定", exact=True).click()
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(tab("B")).to_be_visible()
        assert labels() == ["B", "A"] and order() == ["B", "C", "A"]
        expect(tab("A")).to_have_attribute("aria-pressed", "true")
        expect(desk.locator(".direct-thread")).to_have_count(0)
        desk.get_by_role("button", name="全部未读", exact=True).click()
        expect(desk.locator('.direct-seats button[draggable=true]')).to_have_count(0)
        assert not page.evaluate("window.testWebCalls") and len(context.pages) == 1
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-1200:])
        print("labels", labels() if page else None, "order", order() if page else None)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        executable = which("chromium")
        browser = pw.chromium.launch(executable_path=executable) if executable else pw.chromium.launch()
        try:
            check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        finally:
            browser.close()
    print("PASS account order: drag without text, keyboard, offline slot, draft and authorization unchanged")
