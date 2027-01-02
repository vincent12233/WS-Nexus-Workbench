"""Two linked assistants share a customer but keep independent live device sessions."""
from os import environ
from shutil import which
from tempfile import TemporaryDirectory
from time import monotonic, time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import account_action, shots
from device import CONTACT, grant
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT
from search_stability import hold, release
from workbench_modes import workbench

OWNERS = {"A": "+12025550201", "B": "+12025550202"}
HISTORY = {"A": "请问样品什么时候能到？", "B": "想了解一下批量订单。"}
INCOMING = {"A": "收到样品后我会联系您。", "B": "还需要一份报价单，谢谢。"}
DRAFT = {"A": "样品已经寄出，预计周五送达。", "B": "请问您计划订购多少件？"}
# Count actual launches as well as probe requests. Only fixture PIDs are logged.
MULTI = SCRIPT.replace("const sourceIdentity=", "appendFileSync(path('starts'),process.pid+'\\n')\nconst sourceIdentity=")


def stale_filter(home):
    with workspace(home, create=True) as call:
        bind(call, "A", "assistant")
        call("assistant.authorize", account="A", archive=True)
        access = grant(call)
        saved = dict(role="assistant", account="A", generation=access["generation"])

        def select_filter(value):
            revision = call("desk.options")["revision"]
            call("desk.save", revision=revision, options=dict(chatInbox="assistant", directInbox=value))
            return call("desk.options", restoreInbox=True)["options"].get("directInbox")

        assert select_filter(dict(saved, generation=saved["generation"] + 1)) is None
        assert select_filter(dict(saved, role="vip")) is None
        assert select_filter(saved) == saved
        call("maintenance.account", operation="revoke", code="A", role="assistant",
             revision=access["revision"], confirm=True)
        assert not call("desk.options", restoreInbox=True)["options"].get("directInbox")
        assert not call("device.list")["rows"]


def revoke_while_polling(page, desk):
    page.locator('.nav-item[data-page="accounts"]:visible').first.click()
    account_action(page, page.locator('[data-screen="accounts"]'), "A", "撤权")
    dialog = page.get_by_role("dialog", name="撤销授权 · A", exact=True)
    dialog.get_by_role("checkbox").check()
    # Hold the actual two-device reply. Keep the next reply queued too so
    # a fresh poll cannot hide a stale render from the assertions.
    page.evaluate("""() => {
        const dispatch = window.dispatch
        window.dispatch = async req => {
            const reply = await dispatch(req)
            if (req.action === 'desk.version' && reply.result?.connections) {
                const rows = reply.result.connections.peers.rows
                if (rows.length === 2 && !window.releaseOld)
                    await new Promise(done => { window.releaseOld = done })
                else if (window.releaseOld) {
                    window.dispatch = dispatch
                    await new Promise(done => { window.releaseFresh = done })
                }
            }
            return reply
        }
        window.dispatchEvent(new Event('nexus-devices'))
    }""")
    page.wait_for_function("() => !!window.releaseOld")
    dialog.get_by_role("button", name="撤销授权", exact=True).click()
    expect(dialog).to_have_count(0)
    page.locator('.nav-item[data-page="chat"]:visible').first.click()
    online = desk.locator(".direct-online")
    expect(online).to_have_text("在线 1 / 1", timeout=3500)
    page.evaluate("() => window.releaseOld()")
    page.wait_for_function("() => !!window.releaseFresh")
    expect(online).to_have_text("在线 1 / 1")
    expect(desk.get_by_role("button", name="切换到助理 A", exact=True)).to_have_count(0)
    expect(desk.get_by_role("button", name="切换到助理 B", exact=True)).to_be_visible()
    page.evaluate("() => window.releaseFresh()")


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        customer = group_customer(call, "共同联系人", CONTACT)
        targets = {}
        for code in OWNERS:
            bind(call, code, "assistant")
            call("assistant.authorize", account=code, archive=True)
            chat = call("workspace.start", account=code, customerId=customer["id"])
            targets[code] = dict(account=code, customerId=customer["id"], threadId=chat["threadId"])
            call("workspace.record", **targets[code], text=HISTORY[code], outgoing=False)
        assert targets["A"]["threadId"] != targets["B"]["threadId"]
        call("desk.save", revision=0, options={"start": "chat"})

    page, process, errors = workbench(context, home, device=True)
    expect.set_options(timeout=18000)
    page.set_default_timeout(18000)
    desk = page.locator(".direct-desk")
    account = desk.get_by_label("收件箱账号", exact=True)
    thread = desk.locator(".direct-thread")
    draft = thread.get_by_label("回复草稿", exact=True)
    devices = {}
    tickets = {}

    def links():
        result = page.evaluate("() => window.inspectInbox('device.list')")
        assert not result["errors"], result["errors"]
        return {item["account"]: item for item in result["rows"]}

    def verify_links():
        rows = links()
        assert set(rows) == set(tickets)
        for code, ticket in tickets.items():
            row = rows[code]
            assert row["ticket"] == ticket and row["phone"] == OWNERS[code]
            assert row["phase"] == "online" and row["background"] and row["autoResume"]
            assert not row["send"] and not row["autoRead"] and not row["readSubmitted"]

    def pair(code):
        device = devices[code] = HistoryDevice(runtime).profile(OWNERS[code], qr=True)
        desk.get_by_role("button", name="关联设备", exact=True).click()
        if code == "B":
            expect(page.locator('[data-connect-account="A"]')).to_be_disabled()
        page.locator('[data-connect-account="' + code + '"]').click()
        setup = page.locator("dialog[open]").last
        setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
        expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(setup).to_have_count(0)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        tickets[code] = links()[code]["ticket"]
        verify_links()

    def tab(code):
        return desk.get_by_role("button", name="切换到助理 " + code, exact=True)

    def switch(code, first=False, dropdown=False):
        if dropdown:
            account.select_option("assistant/" + code)
        else:
            tab(code).click()
        expect(tab(code)).to_have_attribute("aria-pressed", "true")
        expect(desk.locator(".direct-online")).to_have_text("在线 2 / 2")
        expect(account).to_have_value("assistant/" + code)
        row = desk.locator('.live-rows[aria-busy=false] .live-row')
        expect(row).to_have_count(1)
        expect(row).to_have_attribute("title", "共同联系人 · 助理 " + code)
        if first:
            expect(thread).to_have_count(0)
            row.click()
        # A revisit must restore the active chat without a click in the conversation list.
        expect(row).to_have_attribute("aria-current", "true")
        expect(thread.locator(".message").filter(has_text=HISTORY[code])).to_have_count(1)
        other = "B" if code == "A" else "A"
        expect(thread.locator(".message").filter(has_text=HISTORY[other])).to_have_count(0)
        verify_links()

    def unread(code=None):
        # Await each RPC before comparing values. The async predicate itself
        # can be truthy while the device event is still queued.
        expected = [] if code is None else [dict(role="assistant", account=code, unread=1)]
        deadline = monotonic() + 18
        while True:
            state = page.evaluate("() => window.inspectInbox('chat.unread', {byAccount:true})")
            if state["chatUnread"]["assistant"] == len(expected) and state["accountUnread"] == expected:
                return
            if monotonic() >= deadline:
                raise AssertionError((expected, state))
            page.wait_for_timeout(75)

    try:
        # Use the real host RPC for inspection. Never stop, reconnect or mark a chat read via this helper.
        page.evaluate("""() => {
            const dispatch = window.dispatch
            let session
            window.linkOperations = []
            window.dispatch = async req => {
                if (window.failDraft && req.action === 'workspace.draft')
                    return {id:req.id, error:"模拟草稿保存失败"}
                if (['device.probe','device.start','device.stop','device.forget','device.control','device.resume'].includes(req.action))
                    window.linkOperations.push(req.action)
                const result = await dispatch(req)
                if (req.action==='session.unlock') session = result.result.session
                return result
            }
            window.inspectInbox = async (action,args={}) => {
                const response = await dispatch({id:900001,session,action,args})
                if (response.error) throw Error(response.error)
                return response.result
            }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(account).to_be_visible()
        pair("A")
        pair("B")
        assert tickets["A"] != tickets["B"]
        for code in "AB":
            switch(code, first=True)
            draft.fill(DRAFT[code])
        unread()

        # Use the same peer, external message ID and timestamp for both accounts.
        # Each message must arrive while its account is in the background.
        stamp = int(time())
        for code in "AB":
            other = "B" if code == "A" else "A"
            expect(account).to_have_value("assistant/" + other)
            text = INCOMING[code]
            devices[code].private(text, key="SHARED", at=stamp)
            unread(code)
            verify_links()
            saved = page.evaluate("target => window.inspectInbox('workspace.thread',target)", targets[code])
            assert [m["text"] for m in saved["messages"]].count(text) == 1
            expect(thread.locator(".message").filter(has_text=text)).to_have_count(0)
            expect(draft).to_have_value(DRAFT[other])
            expect(tab(code).get_by_label("1 条未读")).to_be_visible()
            if shots and code == "B":
                page.screenshot(animations="disabled", path=str(shots / "accounts.png"))
            switch(code)
            expect(thread.locator(".message").filter(has_text=text)).to_have_count(1)
            expect(draft).to_have_value(DRAFT[code])
            unread()

        pairs = int(environ.get("WS_WORKBENCH_SWITCH_PAIRS", "2"))
        assert pairs >= 2
        for index, code in enumerate("AB" * pairs):
            switch(code, dropdown=index % 4 >= 2)
            expect(draft).to_have_value(DRAFT[code])
            assert [m["text"] for m in page.evaluate(
                "target => window.inspectInbox('workspace.thread',target)", targets[code])["messages"]] == [
                    HISTORY[code], INCOMING[code]]
        verify_links()
        print(f"verified {pairs * 2} switches between A/B", flush=True)
        desk.get_by_role("button", name="消息设置", exact=True).click()
        settings = page.get_by_role("dialog", name="消息设置")
        summary = settings.locator(".wa-auto summary")
        expect(summary).to_contain_text("2 个自动恢复")
        expect(settings.get_by_role("switch")).to_have_count(5)
        expect(settings.get_by_role("switch", name="回车直接发送", exact=True)).not_to_be_checked()
        expect(settings.get_by_role("switch", name="拦截中文回复")).not_to_be_checked()
        expect(settings.get_by_role("switch", name="同步已读到手机")).not_to_be_checked()
        expect(settings.get_by_role("switch", name="显示对方在线状态")).not_to_be_checked()
        expect(settings.get_by_role("switch", name="桌面通知")).to_be_visible()
        summary.click()
        a = settings.get_by_role("switch", name="A 自动恢复接收")
        b = settings.get_by_role("switch", name="B 自动恢复接收")
        expect(a).to_be_checked()
        expect(b).to_be_checked()
        expect(settings.get_by_role("textbox")).to_have_count(0)
        if shots:
            page.screenshot(animations="disabled", path=str(shots / "settings.png"))
        a.click()
        until(lambda: not links()["A"]["autoResume"])
        expect(a).not_to_be_checked()
        expect(summary).to_contain_text("1 个自动恢复")
        expect(b).to_be_checked()
        assert links()["B"]["autoResume"]
        a.click()
        until(lambda: links()["A"]["autoResume"])
        expect(a).to_be_checked()
        settings.get_by_role("button", name="同步详情与排查").click()
        center = page.get_by_role("dialog", name="消息同步中心")
        expect(center).to_be_visible()
        center.get_by_role("button", name="返回消息设置").click()
        expect(settings).to_be_visible()
        page.keyboard.press("Escape")
        expect(settings).not_to_be_visible()
        expect(draft).to_have_value(DRAFT["B"])
        verify_links()
        assert page.evaluate("window.linkOperations") == ["device.probe", "device.start"] * 2
        for device in devices.values():
            assert len((device.run / "starts").read_text().splitlines()) == 1
            assert len(device.commands("sync-settings")) == 1
            assert not device.commands("desktop-read") and not device.commands("send")

        # Restore only an explicitly selected inbox, never the last thread.
        def unlock_again():
            page.get_by_role("button", name="立即锁定", exact=True).click()
            page.locator("input[name=password]").fill(PASSWORD)
            page.get_by_role("button", name="解锁并进入").click()
            expect(desk).to_be_visible()

        saved = page.evaluate("window.inspectInbox('desk.options', {restoreInbox:true})")["options"]["directInbox"]
        assert saved == dict(role="assistant", account="B", generation=links()["B"]["generation"])
        # Opening an alert is a detour, not a change to the saved account.
        def alert(role):
            page.evaluate("""role => window.dispatchEvent(new CustomEvent("nexus-activate",
                            {detail:{unreadRole:role}}))""", role)

        devices["A"].private("请补发报价", key="NOTICE-A", at=int(time()))
        unread("A")
        # A click on A waits for B's draft. Choosing B again while the reply
        # is in flight must cancel the switch, not open A and clear its unread.
        hold(page, "workspace.draft", None)
        draft.fill("继续留在助理 B")
        tab("A").click()
        expect(page.locator("body")).to_have_attribute("data-search-held", "true")
        expect(account).to_have_value("assistant/B")
        tab("B").click()
        release(page)
        expect(account).to_have_value("assistant/B", timeout=2000)
        expect(draft).to_have_value("继续留在助理 B", timeout=2000)
        unread("A")
        assert page.evaluate("window.inspectInbox('desk.options', {restoreInbox:true})")["options"]["directInbox"] == saved
        all_unread = desk.get_by_role("button", name="全部未读", exact=True)
        back = desk.get_by_role("button", name="返回原会话", exact=True)
        page.evaluate("window.failDraft=true")
        draft.fill("未保存的草稿")
        alert("support")
        expect(page.get_by_role("alert").filter(has_text="草稿未保存")).to_be_visible()
        expect(account).to_have_value("assistant/B")
        expect(draft).to_have_value("未保存的草稿")
        expect(back).to_have_count(0)
        tab("A").click()
        expect(draft).to_have_value("未保存的草稿")
        expect(account).to_have_value("assistant/B")
        account.select_option("assistant/A")
        expect(account).to_have_value("assistant/B")
        page.keyboard.press("Alt+2")
        expect(account).to_have_value("assistant/B")
        expect(draft).to_have_value("未保存的草稿")
        page.evaluate("window.failDraft=false")
        draft.fill("原会话正在编辑")
        all_unread.click()
        expect(all_unread).to_have_attribute("aria-pressed", "true")
        expect(thread).to_have_count(0)
        unread("A")
        assert page.evaluate("window.inspectInbox('desk.options', {restoreInbox:true})")["options"].get("directInbox") == saved
        expect(back).to_be_visible()
        expect(page.get_by_role("alert").filter(has_text="草稿未保存")).to_have_count(0)
        desk.get_by_title("共同联系人 · 助理 A", exact=True).click()
        expect(thread).to_contain_text("请补发报价")
        expect(draft).to_have_value(DRAFT["A"])
        unread()
        # A second alert must not replace the original return destination.
        alert("support")
        expect(desk.locator(".direct-scope")).to_have_text("客服群聊")
        expect(desk.get_by_role("heading", name="暂无未读消息")).to_be_visible()
        expect(desk.get_by_role("button", name="返回之前的位置")).to_be_visible()
        if shots:
            page.screenshot(animations="disabled", path=str(shots / "notice-return.png"))
        back.click()
        expect(account).to_have_value("assistant/B")
        expect(draft).to_have_value("原会话正在编辑")
        expect(back).to_have_count(0)
        draft.fill(DRAFT["B"])
        desk.get_by_role("button", name="消息设置", exact=True).click()
        expect(settings).to_be_visible()
        alert("support")
        alert("vip")
        expect(settings).to_be_visible()
        expect(draft).to_have_value(DRAFT["B"])
        page.keyboard.press("Escape")
        expect(desk.locator(".direct-scope")).to_have_text("VIP 群聊")
        expect(thread).to_have_count(0)
        assert page.evaluate("window.inspectInbox('desk.options', {restoreInbox:true})")["options"]["directInbox"] == saved
        unlock_again()
        expect(account).to_have_value("assistant/B")
        expect(back).to_have_count(0)
        expect(desk.locator(".live-row")).to_have_count(1)
        expect(thread).to_have_count(0)
        search = desk.get_by_label("搜索全部会话", exact=True)
        search.fill("共同")
        alert("assistant")
        expect(account).to_have_value("")
        desk.get_by_role("button", name="返回原列表", exact=True).click()
        expect(account).to_have_value("assistant/B")
        expect(search).to_have_value("共同")
        expect(thread).to_have_count(0)
        search.fill("")
        expect(desk.locator('[data-role="support"]')).to_have_attribute("aria-keyshortcuts", "Alt+2")
        page.keyboard.press("Alt+2")
        expect(desk.locator(".direct-scope")).to_have_text("客服群聊")
        expect(account).to_have_value("")
        expect(thread).to_have_count(0)
        page.keyboard.press("Alt+1")
        expect(desk.locator(".direct-scope")).to_have_text("助理私聊")
        account.select_option("assistant/B")
        expect(account).to_have_value("assistant/B")
        devices["B"].private("收到新的询价", key="STILL-UNREAD", at=int(time()))
        unread("B")
        unlock_again()
        expect(account).to_have_value("assistant/B")
        expect(desk.locator(".live-row[data-unread=true]")).to_have_count(1)
        expect(thread).to_have_count(0)
        unread("B")
        account.select_option("")
        expect(desk.locator(".live-row")).to_have_count(2)
        unlock_again()
        expect(account).to_have_value("")
        expect(desk.locator(".live-row")).to_have_count(2)
        unread("B")
        expect(thread).to_have_count(0)
        desk.get_by_title("共同联系人 · 助理 B", exact=True).click()
        expect(draft).to_have_value(DRAFT["B"])
        page.evaluate("window.failDraft=true")
        draft.fill("切换会话前的草稿")
        desk.get_by_title("共同联系人 · 助理 A", exact=True).click()
        expect(page.get_by_role("alert").filter(has_text="草稿未保存")).to_be_visible()
        expect(draft).to_have_value("切换会话前的草稿")
        page.evaluate("window.failDraft=false")
        draft.fill(DRAFT["B"])
        for row in links().values():
            assert not row["send"] and not row["autoRead"] and not row["readSubmitted"]
        for device in devices.values():
            assert len((device.run / "starts").read_text().splitlines()) == 1
            assert not device.commands("desktop-read") and not device.commands("send")
        # Locking rotates tickets. Compare the live B session on either side
        # of the revoke, not the original pairing before the lock tests.
        tickets = {"B": links()["B"]["ticket"]}
        revoke_while_polling(page, desk)
        verify_links()
        account.select_option("assistant/B")
        desk.get_by_title("共同联系人 · 助理 B", exact=True).click()
        expect(draft).to_have_value(DRAFT["B"])
        alert("support")
        expect(back).to_be_visible()
        page.evaluate("ticket => window.inspectInbox('device.stop', {ticket})", links()["B"]["ticket"])
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
        expect(desk.locator(".direct-online")).to_have_count(0)
        expect(back).to_have_count(0)
        expect(thread).to_have_count(0)
        assert not page.evaluate("window.testWebCalls") and len(context.pages) == 1
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-1250:])
        print("operations", page.evaluate("window.linkOperations"), "errors", errors)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with TemporaryDirectory() as home:
        stale_filter(home)
    with temporary_device(MULTI) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime)
        browser.close()
    print("PASS two accounts, draft and alert return, unlock, revoke during delayed poll, no implicit send or phone read")
