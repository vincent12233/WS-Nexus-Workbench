"""Keep drafts in their own group across account changes, notifications and lock."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import workspace
from connection_restart import per_account
from device_direct import temporary_device, until
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT
from seat_online import FIRST, SECOND, TITLE
from workbench_modes import workbench
from workbench_review import login, menu


ACCOUNTS = {"S": "support", "R": "support", "V": "vip", "W": "vip"}
PHONES = {code: f"+1202555023{i}" for i, code in enumerate(ACCOUNTS)}
LABELS = {"support": "客服", "vip": "VIP"}


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        for code, role in ACCOUNTS.items():
            bind(call, code, role)
        call("desk.save", revision=0, options={"start": "chat"})

    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(15000)
    expect.set_options(timeout=15000)
    desk = page.locator(".direct-desk")
    rows = desk.locator(".unified-list .live-row")
    thread = desk.locator(".direct-thread")
    editor = thread.get_by_label("回复草稿", exact=True)
    devices, rooms = {}, {}

    def button(label, parent=desk):
        return parent.get_by_role("button", name=label, exact=True)

    def channel(role):
        return desk.locator(f'.direct-channels button[data-role="{role}"]')

    def account(code):
        return button(f"切换到{LABELS[ACCOUNTS[code]]} {code}")

    def pair(code):
        device = devices[code] = Fixture(runtime).profile(PHONES[code], qr=True)
        button("关联设备").click()
        page.locator(f'[data-connect-account="{code}"]').click()
        modal = page.locator("dialog[open]").last
        button("扫码登录 WhatsApp", modal).click()
        expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(modal).to_have_count(0)
        until(lambda: {FIRST, SECOND} <= device.watch().keys())
        expect(channel(ACCOUNTS[code])).to_have_attribute("aria-pressed", "true")

    def rpc(action, **args):
        return page.evaluate("args => window.inspectRoom(...args)", [action, args])

    def unread(**counts):
        badge = button("全部未读").locator("strong")
        if counts:
            expect(badge).to_have_text(str(sum(counts.values())))
        else:
            expect(badge).to_have_count(0)
        current = rpc("chat.unread", byAccount=True)["accountUnread"]
        assert {(r["role"], r["account"]): r["unread"] for r in current} == {
            (ACCOUNTS[k], k): v for k, v in counts.items()}, current

    def enter(code, message, jid=FIRST):
        row = rows.filter(has_text=message)
        expect(row).to_contain_text(TITLE)
        room = int(row.get_attribute("data-key").split("/")[-1])
        rooms[code, jid] = dict(id=room, account=code, role=ACCOUNTS[code])
        row.click()
        expect(thread).to_contain_text(message)

    def enable(code, text="", jid=FIRST):
        expect(editor).to_have_count(0)
        button("开启本群文字回复").click()
        modal = page.get_by_role("dialog", name="开启本群文字回复")
        for value in (TITLE, jid, PHONES[code]):
            expect(modal).to_contain_text(value)
        button("允许本次连接回复此群", modal).click()
        expect(modal).to_have_count(0)
        expect(editor).to_be_editable()
        expect(editor).to_have_value(text)

    def saved(code, expected, jid=FIRST):
        data = rpc("assistant.room", **rooms[code, jid])
        assert (data["jid"], data["draft"]) == (jid, expected), (code, jid, data["draft"])

    def notice(role):
        page.evaluate("""unreadRole => window.dispatchEvent(
            new CustomEvent("nexus-activate", {detail:{unreadRole}}))""", role)

    def unlock(code):
        expect(page.locator("input[name=password]")).to_be_visible()
        expect(editor).to_have_count(0)
        login(page)
        expect(desk.locator(".direct-online")).to_have_text("在线 4 / 4")
        expect(account(code)).to_have_attribute("aria-pressed", "true")
        expect(thread).to_have_count(0)
        unread(R=1)
        jobs = rpc("device.list")["rows"]
        assert {r["account"] for r in jobs} == set(ACCOUNTS)
        assert all(not r["textRooms"] and not r["send"] and not r["autoRead"] for r in jobs)

    try:
        page.evaluate("""() => {
            const dispatch = window.dispatch
            let session
            window.dispatch = async req => {
                if (window.rejectDraft && req.action === 'assistant.room' && req.args.op === 'draft')
                    return {id:req.id, error:'模拟群草稿写入失败'}
                const result = await dispatch(req)
                if (req.action === 'session.unlock') session = result.result.session
                return result
            }
            window.inspectRoom = async (action, args) => {
                const reply = await dispatch({id:900005, session, action, args})
                if (reply.error) throw Error(reply.error)
                return reply.result
            }
        }""")
        login(page)
        for code in ACCOUNTS:
            pair(code)
        expect(desk.locator(".direct-online")).to_have_text("在线 4 / 4")
        # Both groups have the same name. All four devices watch the same JIDs.
        devices["S"].incoming(FIRST, "客服一号提问", fresh=True)
        devices["S"].incoming(SECOND, "客服二群提问", fresh=True)
        devices["R"].incoming(FIRST, "客服另号提问", fresh=True)
        devices["V"].incoming(FIRST, "贵宾提问", fresh=True)
        unread(S=2, R=1, V=1)

        channel("support").click()
        button("在线群目录").click()
        choose = page.get_by_role("dialog", name="选择群聊账号")
        expect(choose.locator("button.row")).to_have_count(2)
        choose.locator("button.row").filter(has_text=PHONES["R"]).click()
        directory = page.get_by_role("dialog", name="在线群目录")
        expect(directory).to_contain_text(PHONES["R"])
        expect(directory.locator(".seat-choices button")).to_have_count(2)
        page.keyboard.press("Escape")
        expect(directory).to_have_count(0)
        unread(S=2, R=1, V=1)
        account("S").click()
        enter("S", "客服一号提问")
        enable("S")
        editor.fill("目录打开前的草稿")
        button("在线群目录").click()
        expect(directory).to_contain_text(PHONES["S"])
        page.keyboard.press("Escape")
        expect(editor).to_have_value("目录打开前的草稿")
        saved("S", "目录打开前的草稿")
        editor.fill("一号的安排")
        account("R").click()
        enter("R", "客服另号提问")
        enable("R")
        saved("S", "一号的安排")
        editor.fill("另号的安排")
        account("S").click()
        expect(editor).to_have_value("一号的安排")
        expect(thread).to_contain_text("客服一号提问")
        saved("R", "另号的安排")
        enter("S", "客服二群提问", SECOND)
        enable("S", jid=SECOND)
        unread(V=1)
        print("PASS distinct support accounts and same-title rooms", flush=True)

        # No blur before the synthetic notification. Navigation must flush the editor.
        editor.fill("二群的安排")
        notice("vip")
        expect(channel("vip")).to_have_attribute("aria-pressed", "true")
        expect(button("未读")).to_have_attribute("aria-pressed", "true")
        expect(thread).to_have_count(0)
        saved("S", "二群的安排", SECOND)
        unread(V=1)
        enter("V", "贵宾提问")
        enable("V")
        unread()
        editor.fill("贵宾的安排")
        button("返回原会话").click()
        expect(thread).to_contain_text("客服二群提问")
        expect(editor).to_have_value("二群的安排")
        saved("V", "贵宾的安排")
        print("PASS unread activation and return with independent drafts", flush=True)

        devices["W"].incoming(FIRST, "贵宾另号提问", fresh=True)
        unread(W=1)
        channel("vip").click()
        account("V").click()
        rows.filter(has_text="贵宾的安排").click()
        expect(editor).to_have_value("贵宾的安排")
        account("W").click()
        enter("W", "贵宾另号提问")
        enable("W")
        editor.fill("贵宾另号安排")
        account("V").click()
        expect(editor).to_have_value("贵宾的安排")
        expect(thread).not_to_contain_text("贵宾另号提问")
        saved("W", "贵宾另号安排")
        unread()
        channel("support").click()
        account("S").click()
        expect(editor).to_have_value("二群的安排")

        devices["R"].incoming(FIRST, "锁定期间保留未读", fresh=True)
        unread(R=1)
        editor.fill("锁定前最后输入")
        button("立即锁定", page).click()
        unlock("S")
        saved("S", "锁定前最后输入", SECOND)
        saved("S", "一号的安排")
        saved("R", "另号的安排")
        saved("V", "贵宾的安排")
        saved("W", "贵宾另号安排")
        menu(page, "只看草稿")
        expect(rows).to_have_count(2)
        for value in ("一号的安排", "锁定前最后输入"):
            expect(rows.filter(has_text=value)).to_have_count(1)
        rows.filter(has_text="锁定前最后输入").click()
        expect(thread).to_contain_text("客服二群提问")
        enable("S", "锁定前最后输入", SECOND)
        channel("vip").click()
        account("V").click()
        rows.filter(has_text="贵宾的安排").click()
        expect(thread).to_contain_text("贵宾提问")
        enable("V", "贵宾的安排")
        # A notification cannot replace a VIP editor whose write was rejected.
        page.evaluate("window.rejectDraft = true")
        editor.fill("贵宾尚未保存")
        notice("support")
        expect(page.get_by_role("alert").filter(has_text="草稿未保存")).to_be_visible()
        expect(account("V")).to_have_attribute("aria-pressed", "true")
        expect(editor).to_have_value("贵宾尚未保存")
        expect(button("返回原会话")).to_have_count(0)
        saved("V", "贵宾的安排")
        unread(R=1)
        page.evaluate("window.rejectDraft = false")
        editor.press("Control+l")
        unlock("V")
        saved("V", "贵宾尚未保存")
        saved("W", "贵宾另号安排")
        saved("R", "另号的安排")
        saved("S", "锁定前最后输入", SECOND)
        expect(rows.filter(has_text="贵宾尚未保存")).to_have_count(1)
        rows.filter(has_text="贵宾尚未保存").click()
        enable("V", "贵宾尚未保存")
        account("W").click()
        rows.filter(has_text="贵宾另号安排").click()
        enable("W", "贵宾另号安排")
        unread(R=1)
        print("PASS failed save blocks notification; keyboard lock retries without crossing groups", flush=True)
        for device in devices.values():
            for action in ("group-send", "send", "group-read", "desktop-read"):
                assert not device.commands(action), action
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-850:], errors, flush=True)
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(per_account(SCRIPT)) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        try:
            check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        finally:
            browser.close()
    print("PASS support and VIP drafts, lock and reapproval, no automatic send or read receipt")
