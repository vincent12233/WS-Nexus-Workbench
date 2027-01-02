"""Cross-role folders use only disposable assistant/third device sessions."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from desktop import shots
from device import CONTACT
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT
from workbench_modes import workbench


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        for account, role in (("A", "assistant"), ("B", "assistant"), ("T", "third")):
            bind(call, account, role)
            call("assistant.authorize", account=account, role=role, archive=True)
        call("desk.save", revision=0, options={"start": "chat"})
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(12000)
    expect.set_options(timeout=12000)
    desk = page.locator(".direct-desk")
    modal = page.locator("dialog[open]").last
    rows = desk.locator(".live-row")
    draft = desk.locator(".direct-thread").get_by_label("回复草稿", exact=True)
    devices = {}

    def btn(name, root=desk):
        return root.get_by_role("button", name=name, exact=True)

    def shot(name):
        if shots:
            page.screenshot(path=str(shots / (name + ".png")), animations="disabled")

    def login():
        page.locator("input[name=password]").fill(PASSWORD)
        btn("解锁并进入", page).click()
        expect(desk).to_be_visible()

    def channel(name):
        desk.locator('.direct-channels [data-role="' + name + '"]').click()

    def pair(code, suffix, new=False):
        device = devices[code] = HistoryDevice(runtime).profile("+120255502" + suffix, qr=True)
        if new:
            btn("扫码添加私聊账号").click()
            expect(modal).to_contain_text("扫码后加入")
            expect(modal.locator(".wa-roles button")).to_have_count(2)
        else:
            btn("关联设备").click()
            page.locator('[data-connect-account="' + code + '"]').click()
        btn("扫码登录 WhatsApp", modal).click()
        expect(modal.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(modal).not_to_be_visible()
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        device.private("Origin " + code, phone=CONTACT, key="FOLDER-" + code)

    try:
        login()
        expect(btn("新建分组")).to_be_visible()
        shot("private-login")
        for i, code in enumerate(("A", "B", "T"), 1):
            pair(code, str(30 + i))
        channel("assistant")
        expect(rows).to_have_count(2)
        # A searched number never picks one of several accounts by itself.
        search = page.get_by_label("搜索全部会话")
        offer = desk.locator(".chat-with")
        asked = lambda code: devices[code].commands("desktop-number")
        search.fill("+12025550188")
        offer.click()
        use = modal.get_by_label("使用账号")
        expect(use).to_have_value("")
        expect(btn("核实并打开聊天", modal)).to_be_disabled()
        shot("search-accounts")
        use.select_option("B")
        assert not asked("A") and not asked("B")
        btn("核实并打开聊天", modal).click()
        assert until(lambda: asked("B"))[0]["phone"] == "+12025550188"
        page.keyboard.press("Escape")
        expect(modal).not_to_be_visible()
        assert not asked("A") and not asked("T")
        search.fill("")
        expect(rows).to_have_count(2)
        btn("新建分组").click()
        modal.get_by_label("分组名称").fill("欧洲客户")
        modal.get_by_label("助理私聊 · A").check()
        modal.get_by_label("三方私聊 · T").check()
        shot("folder-edit")
        btn("保存分组", modal).click()
        group = btn("查看分组 欧洲客户")
        expect(group).to_have_attribute("aria-pressed", "true")
        expect(rows).to_have_count(2)
        expect(rows.filter(has_text="Origin T")).to_have_count(1)
        expect(rows.filter(has_text="Origin A")).to_have_count(1)
        expect(rows.filter(has_text="Origin B")).to_have_count(0)
        expect(desk.locator(".direct-online")).to_contain_text("组内在线 2 / 2")
        for width, height in ((1030, 760), (840, 700), (1500, 950)):
            page.set_viewport_size({"width": width, "height": height})
            expect(btn("扫码添加私聊账号")).to_be_visible()
            expect(btn("已归档")).to_be_visible()
            heading = desk.locator(".direct-head h2")
            assert heading.bounding_box()["height"] < 40
            assert btn("已归档").bounding_box()["x"] >= desk.locator(".private-rail").evaluate(
                "el => el.getBoundingClientRect().right - 1")
            if width == 1030:
                shot("folder-narrow")
        shot("folder-combined")
        rows.filter(has_text="Origin A").click()
        draft.fill("draft for A")
        rows.filter(has_text="Origin T").click()
        expect(draft).to_have_value("")
        draft.fill("draft for T")
        expect(group).to_have_attribute("aria-pressed", "true")
        btn("选择助理私聊 A").click()
        expect(rows).to_have_count(1)
        rows.first.click()
        expect(draft).to_have_value("draft for A")
        group.click()
        expect(rows).to_have_count(2)
        rows.filter(has_text="draft for T").click()
        expect(draft).to_have_value("draft for T")

        page.evaluate("""() => {
          const send = window.dispatch
          window.actions = []
          window.dispatch = async req => {
            const answer = await send(req)
            if (req.action === "workspace.manageChat")
              window.actions.push({op:req.args.op, account:req.args.account, error:answer.error||null})
            return answer
          }
        }""")
        # Row actions never select a different recipient or discard the editor.
        row_a, row_t = (rows.filter(has_text="draft for " + code) for code in ("A", "T"))
        row_a.click(button="right")
        expect(modal).to_contain_text("仅本机生效")
        shot("private-actions")
        btn("置顶会话", modal).click()
        expect(row_a.get_by_label("已置顶")).to_have_count(1)
        expect(rows.first).to_contain_text("draft for A")
        expect(draft).to_have_value("draft for T")
        btn("置顶").click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text("draft for A")
        btn("全部").click()
        expect(rows).to_have_count(2)
        row_t.focus()
        page.keyboard.press("Shift+F10")
        btn("静音通知", modal).click()
        btn("8 小时", modal).click()
        expect(row_t.get_by_label("已静音")).to_have_count(1)
        expect(row_a.get_by_label("已静音")).to_have_count(0)
        row_a.click(button="right")
        btn("标为未读", modal).click()
        expect(row_a.get_by_label("已标为未读")).to_have_count(1)
        shot("private-managed")
        btn("未读").click()
        expect(rows).to_have_count(1)
        row_a.click()
        expect(draft).to_have_value("draft for A")
        expect(rows).to_have_count(0)
        btn("全部").click()
        expect(rows).to_have_count(2)
        expect(row_a.get_by_label("已标为未读")).to_have_count(0)
        expect(row_t.get_by_label("已静音")).to_have_count(1)
        assert page.evaluate("window.actions.map(item => item.account + '/' + item.op)") == [
            "A/pin", "T/mute8h", "A/mark", "A/unmark"]
        # Adopt new phone settings without disturbing local overrides, drafts or the other account.
        row_a.click()
        expect(draft).to_have_value("draft for A")
        devices["A"].emit("private-chat-flags", chats=[dict(phone=CONTACT, pinned=False, muteUntil=-1)])
        expect(row_a.get_by_label("已静音")).to_have_count(1)
        expect(row_a.get_by_label("已置顶")).to_have_count(1)
        row_a.click(button="right")
        btn("置顶和静音跟随手机", modal).click()
        expect(row_a.get_by_label("已置顶")).to_have_count(0)
        expect(row_a.get_by_label("已静音")).to_have_count(1)
        devices["A"].emit("private-chat-flags", chats=[dict(phone=CONTACT, muteUntil=0)])
        expect(row_a.get_by_label("已静音")).to_have_count(0)
        expect(row_t.get_by_label("已静音")).to_have_count(1)
        expect(draft).to_have_value("draft for A")
        # Pin it again locally, then verify persistence across archive changes and unlock.
        desk.locator(".private-row").filter(has_text="draft for A").get_by_title("会话操作").click()
        btn("置顶会话", modal).click()
        expect(row_a.get_by_label("已置顶")).to_have_count(1)
        page.mouse.move(900, 700)
        shot("private-pinned")
        # An archive update need not produce a new message or change unread.
        archived = btn("已归档")
        devices["A"].emit("private-archive", snapshot=True, chats=[dict(phone=CONTACT, archived=True)])
        expect(rows).to_have_count(1, timeout=10000)
        expect(rows.first).to_contain_text("draft for T")
        search.fill(CONTACT)
        expect(rows).to_have_count(2)
        search.fill("+12025550188")
        expect(desk.get_by_text("没有匹配的会话")).to_be_visible()
        # A folder asks for the account first, so an outside account is never used.
        expect(offer).to_have_count(0)
        search.fill("")
        expect(rows).to_have_count(1)
        archived.click()
        expect(archived).to_have_attribute("aria-pressed", "true")
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text("draft for A")
        rows.first.click()
        expect(draft).to_have_value("draft for A")
        shot("folder-archive")
        devices["A"].emit("private-archive", snapshot=False, chats=[dict(phone=CONTACT, archived=False)])
        expect(rows).to_have_count(0, timeout=10000)
        archived.click()
        expect(rows).to_have_count(2)
        channel("support")
        expect(archived).to_have_count(0)
        expect(desk.locator(".private-rail")).to_have_count(0)
        channel("vip")
        expect(desk.locator(".private-rail")).to_have_count(0)
        channel("assistant")
        group.click()
        pair("New", "44", new=True)
        expect(rows).to_have_count(3)
        expect(rows.filter(has_text="Origin New")).to_have_count(1)
        expect(rows.filter(has_text="Origin B")).to_have_count(0)
        page.keyboard.press("Control+l")
        login()
        group.click()
        expect(rows).to_have_count(3)
        expect(rows.filter(has_text="draft for T")).to_have_count(1)
        expect(row_t.get_by_label("已静音")).to_have_count(1)
        expect(row_a.get_by_label("已置顶")).to_have_count(1)
        row_t.click(button="right")
        btn("置顶和静音跟随手机", modal).click()
        expect(row_t.get_by_label("已静音")).to_have_count(0)
        btn("编辑分组").click()
        modal.get_by_label("分组名称").fill("重点客户")
        modal.get_by_label("三方私聊 · T").uncheck()
        btn("保存分组", modal).click()
        expect(btn("查看分组 重点客户")).to_have_attribute("aria-pressed", "true")
        expect(rows).to_have_count(2)
        expect(rows.filter(has_text="draft for T")).to_have_count(0)
        btn("编辑分组").click()
        btn("删除分组", modal).click()
        btn("确认删除分组", modal).click()
        expect(btn("查看分组 重点客户")).to_have_count(0)
        channel("third")
        expect(rows.filter(has_text="draft for T")).to_have_count(1)
        assert all(not device.commands(action) for device in devices.values()
                   for action in ("send", "media-send", "desktop-read"))
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-850:], errors, page.evaluate("window.actions"))
        shot("folder-error")
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        browser.close()
    print("PASS mixed private groups, QR enrolment, drafts, lock, rename, removal and group channel isolation")
