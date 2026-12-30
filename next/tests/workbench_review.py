"""Check saved draft previews and reconcile an interrupted direct send without resending."""
from argparse import ArgumentParser
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_chat, group_customer, workspace
from device import CONTACT
from device_direct import temporary_device
from direct_groups import FAKE, bind
from direct_recovery_private import interrupt_send
from seat_history import room
from workbench_modes import workbench


def menu(page, label):
    page.get_by_role("button", name="聊天菜单", exact=True).click()
    page.get_by_text(label, exact=True).filter(visible=True).click()


def login(page):
    page.locator("input[name=password]").fill(PASSWORD)
    page.get_by_role("button", name="解锁并进入").click()
    expect(page.locator(".direct-desk")).to_be_visible()


def drafts(browser, home, shot):
    with workspace(home, create=True) as call:
        a = group_customer(call, "林晨", CONTACT)
        for code in ("A", "B"):
            bind(call, code, "assistant")
            call("assistant.authorize", account=code, archive=True)
            thread = call("workspace.start", account=code, customerId=a["id"])["threadId"]
            call("workspace.record", threadId=thread, outgoing=False, text="样品何时发货？")
            call("workspace.draft", threadId=thread, text="为您安排周五寄出。" if code == "A" else "这是另一份报价。")
        other = group_chat(call, "孙悦", "+12025550388")
        call("workspace.record", threadId=other["threadId"], outgoing=False, text="新来信")
        support = room(call, "support", "S", "售后跟进")
        call("assistant.room", **support, op="draft", text="下午两点开会。")
        args = dict(role="assistant", inboxPage=True, account="A", draftOnly=True, recentFirst=True)
        assert not call("workspace.snapshot", **args)["contacts"][0].get("draftPreview")
        assert not any(c.get("draftPreview") for c in call("workspace.snapshot", draftPreview=True)["contacts"])
        item, = call("workspace.snapshot", draftPreview=True, **args)["contacts"]
        assert item["draftPreview"] == "为您安排周五寄出。" and item["preview"] == "样品何时发货？"
        call("desk.save", revision=0, options={"start": "chat"})
    ctx = browser.new_context(offline=True, viewport={"width": 1500, "height": 950})
    page, process, errors = workbench(ctx, home)
    try:
        login(page)
        desk = page.locator(".direct-desk")
        rows = desk.locator(".unified-list .live-row")
        expect(rows).to_have_count(3)
        menu(page, "只看草稿")
        expect(rows).to_have_count(2)
        expect(rows.locator(".draft-label")).to_have_count(2)
        expect(rows.locator(".live-meta small").first).not_to_contain_text("样品何时发货")
        expect(desk.locator(".live-row[data-unread=true]")).to_have_count(2)
        expect(desk.locator(".direct-thread")).to_have_count(0)
        row = desk.get_by_title("林晨 · 助理 A", exact=True)
        expect(row).to_contain_text("为您安排周五寄出。")
        row.click()
        draft = desk.get_by_label("回复草稿", exact=True)
        expect(draft).to_have_value("为您安排周五寄出。")
        draft.fill("已打包，明天给您单号。")
        expect(row).to_contain_text("已打包，明天给您单号。")
        expect(desk.get_by_title("林晨 · 助理 B", exact=True)).to_contain_text("这是另一份报价。")
        shot(page, "drafts")
        draft.fill("")
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text("这是另一份报价。")
        desk.get_by_role("button", name="退出草稿筛选").click()
        expect(rows).to_have_count(3)
        expect(row).to_contain_text("样品何时发货？")
        desk.get_by_role("button", name="查看客服消息").click()
        menu(page, "只看草稿")
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text("下午两点开会。")
        page.set_viewport_size({"width": 1050, "height": 720})
        expect(desk.get_by_role("button", name="退出草稿筛选")).to_be_visible()
        menu(page, "发送异常")
        review = page.get_by_role("dialog", name="发送异常")
        expect(review).to_contain_text("没有待确认的消息")
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    finally:
        ctx.close()
        process.stdin.close()
        process.wait(timeout=20)


def review(browser, home, runtime, shot):
    device, target, command = interrupt_send(home, runtime)
    with workspace(home) as call:
        call("assistant.authorize", account="B", archive=True)
        other = call("workspace.start", account="B", customerId=target["customerId"])
        call("workspace.record", threadId=other["threadId"], text="另一账号来信", outgoing=False)
        call("workspace.draft", threadId=other["threadId"], text="另一账号回复")
        call("desk.save", revision=0, options={"start": "chat"})
        unread = call("chat.unread")
        item = next(a for a in call("device.syncOverview")["rows"] if a["account"] == "A")
        scope = dict(role="assistant", account="A", generation=item["generation"])
        assert item["sending"] == 1 and not item["unconfirmed"]
        assert not call("device.syncDetails", **scope)["rows"]
        record, = call("device.syncDetails", **scope, includeSending=True)["rows"]
        assert record["available"] and CONTACT not in record["label"]
        call("device.syncDetails", **scope, locate=True, key=record["key"], expect_error="授权已变化")
    ctx = browser.new_context(offline=True, viewport={"width": 1280, "height": 800})
    page, process, errors = workbench(ctx, home, device=True)
    try:
        login(page)
        desk = page.locator(".direct-desk")
        desk.get_by_label("收件箱账号", exact=True).select_option("assistant/B")
        expect(desk.locator(".live-row")).to_have_count(1)
        expect(desk.locator(".live-row")).to_contain_text("另一账号回复")
        desk.get_by_role("button", name="消息设置", exact=True).click()
        settings = page.get_by_role("dialog", name="消息设置")
        settings.locator('[data-sync-account="A"]').get_by_text("查看详情", exact=False).click()
        dialog = page.get_by_role("dialog", name="发送异常")
        expect(dialog.get_by_text("打开原会话", exact=True)).to_be_visible()
        dialog.get_by_role("button", name="返回消息设置").click()
        expect(settings).to_be_visible()
        page.keyboard.press("Escape")
        menu(page, "发送异常")
        expect(dialog.locator("[data-sync-account]")).to_have_count(1)
        expect(dialog).to_contain_text("1 条待确认")
        expect(dialog).to_contain_text("结果未确认")
        expect(dialog).not_to_contain_text(CONTACT)
        expect(dialog).not_to_contain_text("held")
        expect(dialog).not_to_contain_text("另一账号回复")
        expect(dialog.locator("input,select")).to_have_count(0)
        expect(desk.locator(".direct-thread")).to_have_count(0)
        owner = dialog.locator(".send-owner")
        owner.click()
        expect(dialog.locator(".sync-issues")).to_have_count(0)
        owner.click()
        expect(dialog.get_by_text("打开原会话", exact=True)).to_be_visible()
        shot(page, "review")
        dialog.get_by_role("button", name="刷新记录").click()
        page.set_viewport_size({"width": 480, "height": 740})
        expect(dialog.get_by_text("打开原会话", exact=True)).to_be_visible()
        assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        page.set_viewport_size({"width": 1280, "height": 800})
        dialog.get_by_role("button", name="打开原会话").click()
        expect(dialog).to_have_count(0)
        expect(desk.get_by_label("回复草稿", exact=True)).to_have_value("held")
        expect(desk.locator(".live-row[data-unread=true]")).to_contain_text("另一账号回复")
        assert not page.evaluate("window.testWebCalls") and not errors, errors
    finally:
        ctx.close()
        process.stdin.close()
        process.wait(timeout=20)
    with workspace(home) as call:
        assert call("chat.unread") == unread
        assert call("workspace.thread", **target)["draft"] == "held"
        rows = call("device.syncOverview")["rows"]
        assert sum(row["sending"] + row["unconfirmed"] for row in rows) == 1
    assert [entry["id"] for entry in device.commands("send")] == [command["id"]]
    assert not device.commands("desktop-read")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("shots", type=Path, nargs="?")
    shots = parser.parse_args().shots

    def save(page, name):
        if shots:
            shots.mkdir(parents=True, exist_ok=True)
            page.screenshot(animations="disabled", path=str(shots / (name + ".png")))

    expect.set_options(timeout=14000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        with TemporaryDirectory() as home:
            drafts(browser, home, save)
        print("PASS draft previews, account isolation, editing, clearing and room drafts", flush=True)
        with temporary_device(FAKE) as runtime, TemporaryDirectory() as home:
            review(browser, home, runtime, save)
        browser.close()
    print("PASS interrupted send review: private scope, no send or read, open original thread")
