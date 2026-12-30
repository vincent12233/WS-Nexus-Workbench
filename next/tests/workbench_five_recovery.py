"""Five-account short-cycle recovery: duplicate, disconnect, unread, draft and lock restoration."""
from shutil import which
from tempfile import TemporaryDirectory
from time import monotonic, time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from device import CONTACT, OTHER
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT
from seat_online import FIRST
from workbench_modes import workbench

ACCOUNTS = {
    "A": ("assistant", "+12025550221"),
    "B": ("assistant", "+12025550222"),
    "T": ("third", "+12025550223"),
    "S": ("support", "+12025550224"),
    "V": ("vip", "+12025550225"),
}
DRAFT = "样品已经寄出，预计周五送达。"


def seed(home):
    with workspace(home, create=True) as call:
        for code, (role, _) in ACCOUNTS.items():
            bind(call, code, role)
            if role in ("assistant", "third"):
                call("assistant.authorize", account=code, role=role, archive=True)
        customer = group_customer(call, "林晨", CONTACT)
        target = None
        for code in ("A", "B"):
            chat = call("workspace.start", account=code, customerId=customer["id"])
            call("workspace.record", account=code, threadId=chat["threadId"], customerId=customer["id"],
                 text="历史消息", outgoing=code == "B")
            if code == "A":
                target = dict(account=code, customerId=customer["id"], threadId=chat["threadId"])
        call("desk.save", revision=0, options={"start": "chat"})
        return target


def check(context, home, runtime, target_a):
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(20000)
    expect.set_options(timeout=20000)
    desk = page.locator(".direct-desk")
    bar = desk.locator(".direct-channels")
    feed = desk.locator(".unified-list")
    thread = desk.locator(".direct-thread")
    devices = {}

    def button(name):
        return desk.get_by_role("button", name=name, exact=True)

    def role_tab(role):
        return bar.locator('button[data-role="' + role + '"]')

    def tab(code):
        return desk.get_by_role("button", name="切换到助理 " + code, exact=True)

    def badge(role, count):
        value = role_tab(role).locator("strong")
        if count:
            expect(value).to_have_text(str(count))
        else:
            expect(value).to_have_count(0)

    def pair(code):
        role, number = ACCOUNTS[code]
        private = role in ("assistant", "third")
        device = devices[code] = (HistoryDevice if private else Fixture)(runtime).profile(number, qr=True)
        button("关联设备").click()
        page.locator('[data-connect-account="' + code + '"]').click()
        setup = page.locator("dialog[open]").last
        setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
        expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(setup).to_have_count(0)
        if private:
            until(lambda: device.commands("sync-settings"))
            device.emit("archive-ready")
        else:
            until(lambda: device.watch().get(FIRST))
        expect(role_tab(role)).to_have_attribute("aria-pressed", "true")

    def counts():
        return page.evaluate("() => window.inspectInbox('chat.unread')")

    def wait_counts(expected):
        deadline = monotonic() + 20
        while True:
            state = counts()
            if state == expected:
                return
            if monotonic() >= deadline:
                raise AssertionError((expected, state))
            page.wait_for_timeout(75)

    def rows():
        result = page.evaluate("() => window.inspectInbox('device.list')")
        assert not result["errors"], result["errors"]
        return {item["account"]: item for item in result["rows"]}

    def message_texts():
        return [m["text"] for m in page.evaluate(
            "target => window.inspectInbox('workspace.thread', target)", target_a)["messages"]]

    def unlock_again():
        page.get_by_role("button", name="立即锁定", exact=True).click()
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(desk).to_be_visible()

    try:
        page.evaluate("""() => {
            const dispatch = window.dispatch
            let session
            window.dispatch = async request => {
                const result = await dispatch(request)
                if (request.action === 'session.unlock') session = result.result.session
                return result
            }
            window.inspectInbox = async (action, args = {}) => {
                const response = await dispatch({id: 900002, session, action, args})
                if (response.error) throw Error(response.error)
                return response.result
            }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(desk).to_be_visible()

        for code in ACCOUNTS:
            pair(code)
        expect(desk.locator(".direct-online")).to_have_text("在线 5 / 5")
        assert set(rows()) == set(ACCOUNTS)

        # Draft while A is open, then leave the channel before messages arrive.
        role_tab("assistant").click()
        expect(role_tab("assistant")).to_have_attribute("aria-pressed", "true")
        tab("A").click()
        feed.locator(".live-row").filter(has_text="林晨").first.click()
        editor = thread.get_by_label("回复草稿", exact=True)
        expect(thread).to_contain_text("历史消息")
        editor.fill(DRAFT)
        editor.blur()
        until(lambda: page.evaluate(
            "target => window.inspectInbox('workspace.thread', target)", target_a)["draft"] == DRAFT)
        role_tab("third").click()
        expect(role_tab("third")).to_have_attribute("aria-pressed", "true")
        desk.get_by_role("button", name="切换到三方 T", exact=True).click()
        expect(desk.get_by_role("button", name="切换到三方 T", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(thread).to_have_count(0)

        # Same account, same peer: a duplicated packet must count once.
        now = int(time()) - 5
        devices["A"].private("重复来信", key="DUP", at=now, notify=True)
        devices["A"].private("重复来信", key="DUP", at=now, notify=True)
        devices["T"].private("三方来信", phone=OTHER, key="T1", at=now, notify=True)
        devices["S"].incoming(FIRST, "客服来信一", id="S1", fresh=True)
        devices["S"].incoming(FIRST, "客服来信二", id="S2", fresh=True)
        devices["V"].incoming(FIRST, "VIP 来信", id="V1", fresh=True)

        expected = dict(assistant=1, third=1, support=2, vip=1)
        wait_counts(expected)
        badge("assistant", 1)
        badge("third", 1)
        badge("support", 2)
        badge("vip", 1)
        expect(bar.get_by_role("button", name="全部未读", exact=True).locator("strong")).to_have_text("5")
        saved_a = page.evaluate("target => window.inspectInbox('workspace.thread', target)", target_a)
        assert [m["text"] for m in saved_a["messages"]].count("重复来信") == 1, saved_a
        assert saved_a["messages"][-1]["text"] == "重复来信"
        assert saved_a["draft"] == DRAFT

        # Short network outage for A: the helper reconnects; the other four sessions stay up.
        sync_before = len(devices["A"].commands("sync-settings"))
        devices["A"].emit("reconnecting")
        until(lambda: rows()["A"]["phase"] != "online")
        devices["A"].emit("online")
        until(lambda: len(devices["A"].commands("sync-settings")) > sync_before)
        devices["A"].emit("archive-ready")
        until(lambda: rows()["A"]["phase"] == "online")
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
        expect(desk.locator(".direct-online")).to_have_text("在线 5 / 5")
        assert all(row["phase"] == "online" for row in rows().values())
        assert set(devices) == set(ACCOUNTS)
        assert all(not device.commands("send") for device in devices.values())
        wait_counts(expected)
        saved_a = page.evaluate("target => window.inspectInbox('workspace.thread', target)", target_a)
        assert [m["text"] for m in saved_a["messages"]].count("重复来信") == 1
        assert saved_a["draft"] == DRAFT

        # Lock/unlock restores the selected channel, unread, connections and the saved draft.
        assert role_tab("third").get_attribute("aria-pressed") == "true"
        saved_filter = page.evaluate("window.inspectInbox('desk.options', {restoreInbox:true})")["options"]["directInbox"]
        assert saved_filter and saved_filter["role"] == "third" and saved_filter["account"] == "T", saved_filter
        unlock_again()
        expect(role_tab("third")).to_have_attribute("aria-pressed", "true")
        expect(desk.get_by_role("button", name="切换到三方 T", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(desk.locator(".direct-online")).to_have_text("在线 5 / 5")
        expect(thread).to_have_count(0)
        wait_counts(expected)
        expect(bar.get_by_role("button", name="全部未读", exact=True).locator("strong")).to_have_text("5")

        role_tab("assistant").click()
        tab("A").click()
        feed.locator(".live-row").filter(has_text="林晨").first.click()
        expect(thread).to_contain_text("重复来信")
        expect(thread.get_by_label("回复草稿", exact=True)).to_have_value(DRAFT)
        assert message_texts().count("重复来信") == 1
        assert all(not device.commands("send") for device in devices.values())
        assert not devices["A"].commands("desktop-read") and not devices["B"].commands("desktop-read")
        assert not devices["S"].commands("group-read") and not devices["V"].commands("group-read")
        assert not page.evaluate("window.testWebCalls") and len(context.pages) == 1
        assert not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-1400:])
        print("errors", errors)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=20)


def backup_round_trip(home, target):
    """Mutate only the test library and verify the restored state on a fresh session."""
    with workspace(home) as call:
        before = call("desk.options", restoreInbox=True)
        active = before["options"]["directInbox"]
        assert active["account"] == "A" and active["role"] == "assistant"
        order = {"assistant": ["B", "A"]}
        call("desk.save", revision=before["revision"], options=dict(before["options"], seatOrder=order))
        counts = call("chat.unread")
        assert counts["support"] == 2 and counts["vip"] == 1
        assert call("workspace.thread", **target)["draft"] == DRAFT
        snapshot = call("maintenance.backup")["id"]
        call("desk.save", revision=call("desk.options")["revision"], options={"start": "chat"})
        changed = "备份之后修改的草稿"
        result = call("workspace.draft", **target, expectedDraft=DRAFT, expectedFile="", text=changed)
        assert not result.get("draftConflict"), result
        assert call("workspace.thread", **target)["draft"] == changed
        assert "seatOrder" not in call("desk.options")["options"]
        preview = call("maintenance.preview", id=snapshot)
        assert call("maintenance.restore", id=snapshot, preview=preview["preview"], confirm="恢复当前工作区")["restored"]
    with workspace(home) as call:
        # Restore deliberately disables every grant. The saved preference
        # survives on disk but must not select a now disabled account.
        assert call("desk.options")["options"]["directInbox"] == active
        options = call("desk.options", restoreInbox=True)["options"]
        assert options["seatOrder"] == order and not options.get("directInbox")
        accounts = {r["code"]: r for r in call("maintenance.accounts")["rows"]}
        assert all(not accounts[k]["enabled"] and accounts[k]["scope"] == "none" for k in ACCOUNTS)
        restored_counts = call("chat.unread")
        assert restored_counts == counts, (restored_counts, counts)
        thread = call("workspace.thread", **target)
        assert thread["draft"] == DRAFT
        assert [m["text"] for m in thread["messages"]].count("重复来信") == 1
        assert not call("device.list")["rows"]


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        target_a = seed(home)
        executable = which("chromium")
        browser = pw.chromium.launch(executable_path=executable) if executable else pw.chromium.launch()
        try:
            check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, runtime, target_a)
        finally:
            browser.close()
        backup_round_trip(home, target_a)
    print("PASS five accounts: duplicate once, reconnect, 5 unread, lock and backup restore with draft and account order")
