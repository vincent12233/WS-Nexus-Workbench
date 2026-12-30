"""Direct-only, explicit creation from live synthetic private messages. No network or phone."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
from device import CONTACT, OTHER, SELF
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import bind
from quick_pairing import SCRIPT
from workbench_modes import workbench


def check(context, home, runtime, shots):
    shared, alias = "+12025550125", "+12025550126"
    with workspace(home, create=True) as call:
        for account in "AB":
            bind(call, account, "assistant")
            call("assistant.authorize", account=account, archive=True)
        call("assistant.import", account="B", phone=shared, privateConfirmed=True,
             rows=[dict(stamp="2026-01-02 13:00", body="Before A", direction="来信", external="other-owner")])
        call("customers.save", name="保留原档案", phone=alias[1:])
        call("desk.save", revision=0, options={"start": "chat"})

    device = HistoryDevice(runtime).profile(SELF, qr=True)
    page, process, errors = workbench(context, home, device=True)
    page.set_default_timeout(18000)
    expect.set_options(timeout=18000)
    desk = page.locator(".direct-desk")
    thread = desk.locator(".direct-thread")
    review = page.get_by_role("dialog", name="核对号码并建档")
    name = review.get_by_label("客户姓名（可选）")
    create = desk.get_by_role("button", name="建档并打开会话", exact=True)
    confirm = review.get_by_role("button", name="确认建档并打开会话", exact=True)

    def rpc(action, **args):
        result = page.evaluate("req => window.checkFiling(req)", dict(action=action, args=args))
        assert "error" not in result, result
        return result["result"]

    def rejected(args):
        result = page.evaluate("args => window.checkFiling({action:'workbench.fileContact', args})", args)
        assert result.get("error"), result

    def customers(phone):
        return rpc("customers.list", q=phone)["rows"]

    def proof(phone):
        row, = rpc("device.list")["rows"]
        assert row["account"] == "A" and row["phone"] == SELF and not row["send"]
        waiting = rpc("assistant.pending", account="A", phone=phone)
        return dict(role="assistant", account="A", phone=phone, expectedSender=SELF, confirm=True,
                    sourceId=waiting["rows"][0]["id"], latestPendingId=waiting["latestPendingId"],
                    **{key: row[key] for key in ("generation", "approval", "ticket")})

    def incoming(phone, text):
        device.private(text, phone=phone)
        desk.locator(".live-row").filter(has_text=text).click()
        expect(thread.locator(".message").filter(has_text=text)).to_have_count(1)
        expect(thread.get_by_role("button", name="核对客户", exact=True)).to_be_visible()

    try:
        page.evaluate("""() => {
            const dispatch = window.dispatch
            let session, id=900000
            window.filings = []
            window.dispatch = async req => {
                if (req.action==='workbench.fileContact') window.filings.push(req.args)
                const reply = await dispatch(req)
                if (req.action==='session.unlock') session = reply.result.session
                return reply
            }
            window.checkFiling = req => dispatch({...req,id:++id,session})
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        if page.locator(".live-focus").is_visible():
            page.locator(".live-focus").click()
        expect(desk).to_be_visible()
        desk.get_by_role("button", name="关联设备", exact=True).click()
        page.locator('[data-connect-account="A"]').click()
        setup = page.locator("dialog[open]").last
        setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
        expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
        device.emit("online")
        expect(setup).to_have_count(0)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        desk.get_by_label("收件箱账号", exact=True).select_option("assistant/A")
        incoming(CONTACT, "First message")
        draft = thread.get_by_label("回复草稿", exact=True)
        expect(draft).to_be_editable(timeout=4000)
        draft.fill("未建档时写的草稿")
        expect(desk.locator(".live-row").filter(has_text="未建档时写的草稿")).to_have_count(1)
        assert not customers(CONTACT)
        create.click()
        expect(review).to_contain_text(SELF)
        expect(review).to_contain_text(CONTACT)
        name.fill("取消的姓名")
        review.get_by_role("button", name="取消", exact=True).click()
        expect(review).to_have_count(0)
        expect(draft).to_have_value("未建档时写的草稿")
        assert not customers(CONTACT) and not page.evaluate("window.filings")
        snapshot = proof(CONTACT)
        for invalid in [dict(role="third"), dict(confirm=False), dict(account="B"), dict(phone=OTHER),
                        dict(generation=0), dict(approval=-1), dict(ticket="expired"), dict(expectedSender=OTHER),
                        dict(sourceId=0), dict(id=1), dict(checked=True), dict(send=True)]:
            rejected(snapshot | invalid)
        create.click()
        expect(name).to_have_value("")
        device.private("Second message")
        # The desktop defers refreshing the visible conversation while a dialog
        # is open. Exercise the host's write-time recheck of the frozen page.
        until(lambda: rpc("assistant.pending", account="A", phone=CONTACT)["total"] == 2)
        confirm.click()
        expect(review).to_have_count(0)
        expect(thread.locator(".message").filter(has_text="Second message")).to_have_count(1)
        stale, = page.evaluate("window.filings")
        assert stale == snapshot | dict(name="")
        assert not customers(CONTACT)

        create.click()
        confirm.click()
        expect(thread.get_by_label("回复草稿", exact=True)).to_be_visible()
        for text in ("First message", "Second message"):
            expect(thread.locator(".message").filter(has_text=text)).to_have_count(1)
        _, submitted = page.evaluate("window.filings")
        expect(draft).to_have_value("未建档时写的草稿")
        rejected(submitted | dict(name="重放请求"))
        first, = customers(CONTACT)
        assert first["name"] == CONTACT and first["phone"] == CONTACT
        assert rpc("assistant.pending", account="A", phone=CONTACT)["total"] == 0
        device.private("After filing")
        expect(thread.locator(".message").filter(has_text="After filing")).to_have_count(1)

        incoming(OTHER, "Second contact")
        create.click()
        name.fill("  新联系人  ")
        if shots:
            page.screenshot(animations="disabled", path=str(shots / "file-contact.png"))
        confirm.click()
        expect(thread.get_by_label("回复草稿", exact=True)).to_be_visible()
        second, = customers(OTHER)
        assert second["name"] == "新联系人" and second["id"] != first["id"]
        expect(thread.locator(".message").filter(has_text="First message")).to_have_count(0)

        incoming(alias, "Existing alias")
        expect(create).to_have_count(0)
        rejected(proof(alias))
        original, = customers(alias[1:])
        assert original["name"] == "保留原档案"
        incoming(shared, "Shared number")
        rejected(proof(shared))
        assert not customers(shared)
        for account in "AB":
            assert rpc("assistant.pending", account=account, phone=shared)["total"] == 1
        assert len(page.evaluate("window.filings")) == 3
        assert not device.commands("send") and not device.commands("desktop-read")
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    except Exception:
        print(page.locator("body").inner_text()[-1100:])
        raise
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("shots", type=Path, nargs="?", help="optional directory for offline filing screenshots")
    shots = parser.parse_args().shots
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1440, "height": 900}), home, runtime, shots)
        browser.close()
    print("PASS verified one-account filing, cancellation, stale and conflicting identities, no sends")
