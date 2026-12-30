"""Five-account recovery: duplicate, disconnect, unread, draft and lock restoration."""
from shutil import which
from tempfile import TemporaryDirectory
from time import monotonic, time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from connection_restart import per_account, starts, stoppable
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

MULTI = per_account(stoppable(SCRIPT))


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


def check(context, home, runtime, target_a, cycles, duration):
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
            expect(value).to_have_text("99+" if count > 99 else str(count))
            expect(value).to_have_attribute("aria-label", f"{count} 条未读")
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

    def crash_and_recover(code):
        before = rows()
        device = devices[code]
        private = code == "A"
        if private:
            previous = device.commands("sync-settings")
        else:
            token = device.watch()[FIRST]
        launches = {k: starts(d) for k, d in devices.items()}
        device.emit("exit")  # The synthetic process exits without an offline notification.
        deadline = monotonic() + 15
        while True:
            current = rows()
            assert set(current) == set(ACCOUNTS)
            for k, row in current.items():
                assert row["ticket"] == before[k]["ticket"] and row["phone"] == ACCOUNTS[k][1]
                assert not row["send"] and not row["autoRead"] and not row["sendFiles"]
                if k != code:
                    assert row["phase"] == "online" and row["approval"] == before[k]["approval"]
                    assert starts(devices[k]) == launches[k]
            renewed = (len(device.commands("sync-settings")) > len(previous) if private
                       else device.watch().get(FIRST) not in (None, token))
            if renewed and current[code]["phase"] == "online":
                break
            assert monotonic() < deadline, (code, current[code]["phase"], starts(device))
            page.wait_for_timeout(90)
        assert starts(device) == launches[code] + 1
        assert current[code]["approval"] > before[code]["approval"]
        if private:
            updates = device.commands("sync-settings")
            assert len(updates) == len(previous) + 1
            assert updates[-1]["connectionId"] != previous[-1]["connectionId"]
            for key in ("discover", "directory", "automatic", "includeArchived", "historyMedia"):
                assert updates[-1][key] == previous[-1][key]
            device.emit("archive-ready")
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
        expect(desk.locator(".direct-online")).to_have_text("在线 5 / 5")
        expect(page.locator("dialog[open]")).to_have_count(0)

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

        epoch = int(time()) - cycles - 5
        started = monotonic()
        max_wait = 0.0
        reconnects = 0
        if duration:
            print(f"SOAK start cycles={cycles} seconds={duration}", flush=True)
        for index in range(1, cycles + 1):
            # Absolute deadlines prevent a slow burst from extending every later interval.
            if duration and index > 1:
                due = started + duration * (index - 1) / (cycles - 1)
                while (remaining := due - monotonic()) > 0:
                    tick = monotonic()
                    page.wait_for_timeout(max(1, int(1000 * min(60, remaining))))
                    gap = monotonic() - tick
                    assert gap < 120, f"interrupted sampling: {gap:.1f}s before cycle {index}"
                    current = rows()
                    assert set(current) == set(ACCOUNTS)
                    for code, row in current.items():
                        assert row["phase"] == "online", (index, code, row["phase"])
                        assert not row["send"] and not row["autoRead"] and not row["sendFiles"]
                    assert counts() == expected, f"unread changed before cycle {index}"
                    assert not errors, errors
            stamp = int(time()) - 5 if duration else epoch + index
            # Each cycle adds exactly 5 unread messages (duplicate on A counts once).
            devices["A"].private(f"重复 {index}", key=f"DUP-{index}", at=stamp, notify=True)
            devices["A"].private(f"重复 {index}", key=f"DUP-{index}", at=stamp, notify=True)
            devices["T"].private(f"三方 {index}", phone=OTHER, key=f"T-{index}", at=stamp, notify=True)
            devices["S"].incoming(FIRST, f"客服甲 {index}", id=f"S1-{index}", fresh=True)
            devices["S"].incoming(FIRST, f"客服乙 {index}", id=f"S2-{index}", fresh=True)
            devices["V"].incoming(FIRST, f"VIP {index}", id=f"V-{index}", fresh=True)
            expected = dict(assistant=index, third=index, support=2 * index, vip=index)
            wait_started = monotonic()
            wait_counts(expected)
            max_wait = max(max_wait, monotonic() - wait_started)
            if index % 5 == 0 or index == cycles:
                sync_before = len(devices["A"].commands("sync-settings"))
                devices["A"].emit("reconnecting")
                until(lambda: rows()["A"]["phase"] != "online")
                devices["A"].emit("online")
                until(lambda: len(devices["A"].commands("sync-settings")) > sync_before)
                devices["A"].emit("archive-ready")
                until(lambda: rows()["A"]["phase"] == "online")
                reconnects += 1
                page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
                expect(desk.locator(".direct-online")).to_have_text("在线 5 / 5")
                wait_counts(expected)
            if duration:
                print(f"SOAK {index}/{cycles} elapsed={monotonic() - started:.1f}s "
                      f"unread={5 * index} reconnects={reconnects}", flush=True)
        elapsed = monotonic() - started

        expected = dict(assistant=cycles, third=cycles, support=2 * cycles, vip=cycles)
        wait_counts(expected)
        badge("assistant", cycles)
        badge("third", cycles)
        badge("support", 2 * cycles)
        badge("vip", cycles)
        print(f"cycles={cycles} messages={5 * cycles} reconnects={reconnects} "
              f"total={elapsed:.2f}s max_wait={max_wait:.2f}s", flush=True)
        total = bar.get_by_role("button", name="全部未读", exact=True).locator("strong")

        def verify_counts():
            wait_counts(expected)
            expect(total).to_have_attribute("aria-label", f"{5 * cycles} 条未读")
            expect(total).to_have_text("99+" if 5 * cycles > 99 else str(5 * cycles))

        verify_counts()
        saved_a = page.evaluate("target => window.inspectInbox('workspace.thread', target)", target_a)
        latest = f"重复 {cycles}"
        assert saved_a["draft"] == DRAFT
        texts = [m["text"] for m in saved_a["messages"]]
        assert texts.count(latest) == 1
        if not saved_a["hasMore"]:
            assert texts.count("历史消息") == 1
            assert sorted(texts) == sorted(["历史消息"] + [f"重复 {i}" for i in range(1, cycles + 1)])

        # Both processes must restart with no new incoming messages, even though
        # VIP was the most recent QR pairing. Replaying the old packet stays quiet.
        crash_and_recover("A")
        crash_and_recover("S")
        devices["A"].private(latest, key=f"DUP-{cycles}", at=stamp, notify=True)
        until(lambda: rows()["A"]["duplicate"] >= cycles + 1)
        verify_counts()
        assert message_texts().count(latest) == 1
        assert all(starts(d) == (2 if k in ("A", "S") else 1) for k, d in devices.items())

        # Lock/unlock restores the selected channel, unread, connections and the saved draft.
        assert role_tab("third").get_attribute("aria-pressed") == "true"
        saved_filter = page.evaluate("window.inspectInbox('desk.options', {restoreInbox:true})")["options"]["directInbox"]
        assert saved_filter and saved_filter["role"] == "third" and saved_filter["account"] == "T", saved_filter
        unlock_again()
        expect(role_tab("third")).to_have_attribute("aria-pressed", "true")
        expect(desk.get_by_role("button", name="切换到三方 T", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(desk.locator(".direct-online")).to_have_text("在线 5 / 5")
        expect(thread).to_have_count(0)
        verify_counts()

        role_tab("assistant").click()
        tab("A").click()
        feed.locator(".live-row").filter(has_text="林晨").first.click()
        expect(thread).to_contain_text(latest)
        expect(thread.get_by_label("回复草稿", exact=True)).to_have_value(DRAFT)
        assert message_texts().count(latest) == 1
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


def backup_round_trip(home, target, cycles):
    """Mutate only the test library and verify the restored state on a fresh session."""
    with workspace(home) as call:
        before = call("desk.options", restoreInbox=True)
        active = before["options"]["directInbox"]
        assert active["account"] == "A" and active["role"] == "assistant"
        order = {"assistant": ["B", "A"]}
        call("desk.save", revision=before["revision"], options=dict(before["options"], seatOrder=order))
        counts = call("chat.unread")
        assert counts["support"] == 2 * cycles and counts["vip"] == cycles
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
        assert [m["text"] for m in thread["messages"]].count(f"重复 {cycles}") == 1
        assert not call("device.list")["rows"]


def run(cycles, duration=0):
    if cycles < 1:
        raise ValueError("cycles must be positive")
    if duration < 0 or (duration and cycles < 2):
        raise ValueError("duration must be non-negative and a timed test needs at least two cycles")
    with temporary_device(MULTI) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        target_a = seed(home)
        executable = which("chromium")
        browser = pw.chromium.launch(executable_path=executable) if executable else pw.chromium.launch()
        try:
            check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}),
                  home, runtime, target_a, cycles, duration)
        finally:
            browser.close()
        backup_round_trip(home, target_a, cycles)
    print("PASS five accounts: A/S helper restart, reconnect, duplicate replay, unread counts, lock and backup restore")


if __name__ == "__main__":
    run(1)
