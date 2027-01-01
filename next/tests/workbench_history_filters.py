"""Synthetic history categories and paging for linked, unfiled and room chats.

Only a temporary SQLCipher workspace is used. No device, real account or network
connection is opened; the UI is the shared direct workbench fixture.
"""
from base64 import b64encode
from pathlib import Path
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from direct_groups import bind
from desktop import shots
from workbench_modes import workbench


LINK_COUNT = 52


def seed(home):
    with workspace(home, create=True) as call:
        for code, role in [("A", "assistant"), ("T", "third"), ("S", "support"), ("V", "vip")]:
            bind(call, code, role)
        call("assistant.authorize", account="A", archive=True, media=True)
        call("assistant.authorize", account="T", role="third", archive=True, media=True)

        # Linked assistant private history: paged links, four attachment kinds and plain text.
        customer = group_customer(call, "历史客户", "+12025550101")
        thread = call("workspace.start", account="A", customerId=customer["id"])["threadId"]
        call("workspace.record", threadId=thread, text="没有链接的普通消息", outgoing=False)
        call("workspace.record", threadId=thread, text="第二条普通消息", outgoing=False)
        call("workspace.record", threadId=thread, text="第三条普通消息", outgoing=True)
        for i in range(LINK_COUNT):
            body = (f"链接 {i:02d} https://example.com/linked/{i:02d}" if i % 3 == 0 else
                    f"链接 {i:02d} www.example.org/linked/{i:02d}" if i % 3 == 1 else
                    f"链接 {i:02d} wa.me/9{i:04d}")
            call("workspace.record", threadId=thread, text=body, outgoing=bool(i % 2))
        for name, data in [
            ("图片.PNG", b64encode(b"\x89PNG\r\n\x1a\n" + b"x" * 24).decode()),
            ("资料.txt", b64encode(b"hello history").decode()),
            ("视频.mp4", b64encode(b"\x00\x00\x00\x14ftypisom").decode()),
            ("语音.wav", b64encode(b"RIFF").decode()),
        ]:
            call("assistant.file", threadId=thread, filename=name, data=data, outgoing=False)

        # Linked third private uses the same history query, but creates its own CRM thread.
        group_customer(call, "三方客户", "+12025550102")
        imported = call("assistant.import", account="T", phone="+12025550102", privateConfirmed=True,
                        rows=[dict(stamp="2026-02-01 10:00:00", external="third-linked",
                                   direction="来信", body="三方链接 https://example.com/third")])
        assert imported["linked"] == 1, imported
        third = next(row for row in call("workspace.snapshot")["contacts"]
                     if row["account"] == "T" and row["phone"] == "+12025550102")

        # Unfiled assistant and third private histories (no CRM customer).
        def waiting(account, phone, count, links=True):
            rows = [dict(stamp=f"2026-02-01 10:{i // 60:02d}:{i % 60:02d}",
                         external=f"wait-{account}-{i}", direction="来信", body=f"普通待关联 {i:02d}")
                    for i in range(3)]
            if links:
                rows += [dict(stamp=f"2026-02-02 10:{i // 60:02d}:{i % 60:02d}",
                              external=f"wait-link-{account}-{i}", direction="来信",
                              body=f"待关联链接 {i:02d} https://example.com/wait/{i}")
                         for i in range(count)]
            result = call("assistant.import", account=account, phone=phone,
                          privateConfirmed=True, rows=rows)
            assert result["pending"] == len(rows), result

        waiting("A", "+12025550151", LINK_COUNT)
        waiting("T", "+12025550152", 2)

        # Local support/VIP rooms: links, plain text and paging without device media.
        for role, account, name, links in [("support", "S", "客服搜索群", LINK_COUNT),
                                           ("vip", "V", "VIP搜索群", 2)]:
            room = call("assistant.room", op="create", role=role, account=account, name=name)["id"]
            for i in range(3):
                call("assistant.room", op="record", role=role, account=account, id=room,
                     text=f"普通群聊 {i:02d}", sender="客户", outgoing=False)
            for i in range(links):
                call("assistant.room", op="record", role=role, account=account, id=room,
                     text=f"群链接 {i:02d} https://example.com/room/{i}", sender="客户", outgoing=False)

        call("desk.save", revision=0, options={"start": "chat"})
        return dict(thread=thread, thirdThread=third["threadId"])


def check(page, ids):
    def channel(role):
        page.locator(f'.direct-channels button[data-role="{role}"]').click()

    def row(text):
        return page.locator(".unified-list .live-row").filter(has_text=text).first

    def unlock():
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入", exact=True).click()
        expect(page.locator(".direct-desk")).to_be_visible()

    unlock()
    # Linked assistant: category shortcuts, legacy media filter and link paging.
    row("历史客户").click()
    thread = page.locator(".direct-desk .direct-thread")
    expect(thread.locator(".message")).to_have_count(59)
    thread.get_by_role("button", name="会话工具", exact=True).click()
    dialog = page.locator("dialog[open]").last
    expect(dialog.get_by_label("历史类别", exact=True)).to_be_visible()
    results = dialog.locator(".chat-results button")
    select = dialog.get_by_label("历史类别", exact=True)

    select.select_option("image")
    expect(results).to_have_count(1)
    expect(results).to_contain_text("图片.PNG")
    select.select_option("document")
    expect(results).to_have_count(1)
    expect(results).to_contain_text("资料.txt")
    select.select_option("video")
    expect(results).to_have_count(1)
    expect(results).to_contain_text("视频.mp4")
    select.select_option("audio")
    expect(results).to_have_count(1)
    expect(results).to_contain_text("语音.wav")
    select.select_option("file")
    expect(results).to_have_count(4)
    select.select_option("link")
    expect(dialog.get_by_role("status").filter(has_text="条")).to_contain_text("52 条")
    expect(results).to_have_count(50)
    if shots:
        page.screenshot(path=str(shots / "history-private.png"), animations="disabled")
    expect(results.first).to_contain_text("链接")
    expect(results.first.locator("mark")).to_have_count(0)
    dialog.get_by_role("button", name="下一页", exact=True).click()
    expect(results).to_have_count(2)
    # Query text still combines with the active category; clearing keeps the category.
    dialog.get_by_role("searchbox", name="查找原文、译文或附件名").fill("example.com/linked/00")
    expect(results).to_have_count(1)
    expect(results).to_contain_text("example.com/linked/00")
    dialog.get_by_role("button", name="清空查找文字", exact=True).click()
    expect(results).to_have_count(50)
    select.select_option("")
    dialog.get_by_role("button", name="下一页", exact=True).click()
    expect(results).to_have_count(9)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)

    # Linked third chat: same search UI and its own link row.
    channel("third")
    row("三方客户").click()
    thread = page.locator(".direct-desk .direct-thread")
    expect(thread.locator(".message")).to_contain_text("三方链接 https://example.com/third")
    thread.get_by_role("button", name="会话工具", exact=True).click()
    dialog = page.locator("dialog[open]").last
    dialog.get_by_label("历史类别", exact=True).select_option("link")
    expect(dialog.locator(".chat-results button")).to_have_count(1)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)

    # Unfiled assistant chat: categories and paging work without a customer record.
    channel("assistant")
    row("+12025550151").click()
    thread = page.locator(".direct-desk .direct-thread")
    expect(thread.locator(".message")).to_have_count(50)
    thread.get_by_role("button", name="查找当前会话", exact=True).click()
    search = thread.locator(".chat-pending-search")
    expect(search).to_be_visible()
    search.get_by_label("历史类别", exact=True).select_option("link")
    expect(thread.locator(".message")).to_have_count(50)
    expect(thread.locator(".message").first).to_contain_text("待关联链接")
    expect(search.get_by_role("status")).to_contain_text("52 条")
    thread.get_by_role("button", name="更早的消息", exact=True).click()
    expect(thread.locator(".message")).to_have_count(2)
    expect(thread.locator(".message").first).to_contain_text("待关联链接 00")
    # Closing search clears the category and returns to the latest page.
    thread.get_by_role("button", name="查找当前会话", exact=True).click()
    expect(thread.locator(".message")).to_have_count(50)
    expect(thread.locator(".message").last).to_contain_text("待关联链接 51")
    expect(search).to_have_count(0)

    # Unfiled third chat.
    channel("third")
    row("+12025550152").click()
    thread = page.locator(".direct-desk .direct-thread")
    expect(thread.locator(".message")).to_have_count(5)
    thread.get_by_role("button", name="查找当前会话", exact=True).click()
    search = thread.locator(".chat-pending-search")
    search.get_by_label("历史类别", exact=True).select_option("link")
    expect(thread.locator(".message")).to_have_count(2)
    expect(thread.locator(".message").first).to_contain_text("待关联链接")

    # Support room: category select in the room header, count and two-page result.
    channel("support")
    row("客服搜索群").click()
    room = page.locator(".direct-desk .direct-thread")
    expect(room.locator(".message")).to_have_count(50)
    room.get_by_role("button", name="查找当前会话", exact=True).click()
    expect(room.get_by_role("searchbox", name="查找历史消息")).to_be_focused()
    select = room.get_by_label("历史类别", exact=True)
    select.select_option("link")
    expect(room.locator(".message")).to_have_count(50)
    expect(room.locator(".room-history")).to_contain_text("共 52 条")
    if shots:
        page.screenshot(path=str(shots / "history-room.png"), animations="disabled")
    page.set_viewport_size({"width": 1030, "height": 760})
    expect(select).to_be_visible()
    assert select.evaluate("""el => {
        const r = el.getBoundingClientRect(), bar = el.closest('.chat-pending-search').getBoundingClientRect()
        return r.top >= bar.top && r.bottom <= bar.bottom && r.right <= bar.right
    }"""), "Room history categories clipped by search bar"
    if shots:
        page.screenshot(path=str(shots / "history-room-1030.png"), animations="disabled")
    page.set_viewport_size({"width": 1500, "height": 950})
    room.get_by_role("button", name="更早的消息", exact=True).click()
    expect(room.locator(".message")).to_have_count(2)
    expect(room.locator(".message").first).to_contain_text("群链接 00")
    room.locator(".room-hit").first.click()
    expect(room.locator(".chat-anchor")).to_contain_text("群链接 00")
    expect(room.locator(".messages")).to_contain_text("普通群聊")
    room.get_by_role("button", name="返回搜索结果", exact=True).click()
    expect(select).to_have_value("link")
    expect(room.locator(".message")).to_have_count(2)
    expect(room.locator(".room-hit").first).to_be_focused()
    room.get_by_role("button", name="返回最新", exact=True).click()
    expect(room.locator(".message")).to_have_count(50)
    expect(room.locator(".message").last).to_contain_text("群链接 51")

    # VIP room uses the identical shared filter.
    channel("vip")
    row("VIP搜索群").click()
    room = page.locator(".direct-desk .direct-thread")
    expect(room.locator(".message")).to_have_count(5)
    room.get_by_role("button", name="查找当前会话", exact=True).click()
    room.get_by_label("历史类别", exact=True).select_option("link")
    expect(room.locator(".message")).to_have_count(2)
    expect(room.locator(".message").first).to_contain_text("群链接")


def check_api(ids):
    home = ids["home"]
    with workspace(home) as call:
        assert call("assistant.history", threadId=ids["thread"], kind="image")["total"] == 1
        assert call("assistant.history", threadId=ids["thread"], kind="document")["total"] == 1
        assert call("assistant.history", threadId=ids["thread"], kind="file")["total"] == 4
        assert call("assistant.history", threadId=ids["thread"], kind="link")["total"] == LINK_COUNT
        assert len(call("assistant.history", threadId=ids["thread"], kind="link", offset=50)["rows"]) == 2
        assert call("assistant.history", threadId=ids["thirdThread"], kind="link")["total"] == 1

        pending = call("assistant.pending", account="A", phone="+12025550151", kind="link", offset=50)
        assert pending["total"] == LINK_COUNT and len(pending["rows"]) == 2, (pending["total"], len(pending["rows"]))
        assert all("https://example.com/wait/" in r["body"] for r in pending["rows"])
        assert call("assistant.pending", account="T", phone="+12025550152", kind="link")["total"] == 2
        for role, account in [("support", "S"), ("vip", "V")]:
            rooms = call("assistant.rooms", role=role, account=account)["rooms"]
            assert len(rooms) == 1
            room = call("assistant.room", role=role, account=account, id=rooms[0]["id"], kind="link")
            assert room["total"] == (LINK_COUNT if role == "support" else 2)
            assert room["more"] == (role == "support")
            first = call("assistant.room", role=role, account=account, id=rooms[0]["id"], kind="link", offset=50)
            if role == "support":
                assert first["total"] == LINK_COUNT and len(first["messages"]) == 2
            else:
                assert first["total"] == 2 and len(first["messages"]) == 0
        assert call("maintenance.health")["integrity"]


def main():
    with TemporaryDirectory() as home, sync_playwright() as pw:
        ids = seed(home)
        ids["home"] = home
        browser = pw.chromium.launch(executable_path=which("chromium"))
        try:
            page, process, errors = workbench(
                browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home)
            page.set_default_timeout(15000)
            expect.set_options(timeout=15000)
            try:
                check(page, ids)
                assert not errors, errors
            except Exception:
                print(page.locator("body").inner_text()[-1800:])
                raise
            finally:
                page.close()
                process.stdin.close()
                process.wait(timeout=20)
        finally:
            browser.close()
        check_api(ids)
    print("PASS history categories and paging: linked assistant/third, unfiled assistant/third, support and VIP rooms")


if __name__ == "__main__":
    main()
