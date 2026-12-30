"""Exercise the direct inbox with more than two pages of synthetic private chats."""
from datetime import datetime, timedelta
from shutil import which
from tempfile import TemporaryDirectory
from time import perf_counter

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import more_action, shots
from direct_groups import bind
from workbench_modes import workbench


ACCOUNTS = "ABCDE"
CONTACTS = 30
DEPTH = 100
PAGE = 60


def seed(home):
    # Each customer has five threads. Distinct last-message times let us
    # predict ordering from the input data, independently of the SQL queries.
    expected = []
    with workspace(home, create=True) as call:
        for code in ACCOUNTS:
            bind(call, code, "assistant")
            call("assistant.authorize", account=code, archive=True)
        for index in range(CONTACTS):
            phone = f"+120255501{index:02d}"
            prefix = "南区" if index < 13 else "East-" if index < 25 else "北区"
            name = prefix + f"客户{index:02d}"
            customer = group_customer(call, name, phone)
            for code in ACCOUNTS:
                thread = call("workspace.start", account=code, customerId=customer["id"])["threadId"]
                start = datetime(2026, 1, 1, 8) + timedelta(seconds=len(expected) * DEPTH)
                rows = [dict(stamp=(start + timedelta(seconds=n)).isoformat(" "),
                             external=f"page-{index}-{code}-{n}", body=f"记录 {index} {code} {n}", direction="来信")
                        for n in range(DEPTH)]
                result = call("assistant.import", account=code, phone=phone, privateConfirmed=True, rows=rows)
                assert result["linked"] == DEPTH, result
                expected.append((f"assistant/{code}/thread/{thread}", f"{name} · 助理 {code}"))
        call("desk.save", revision=0, options={"start": "chat"})
        before = call("chat.unread")
    return list(reversed(expected)), before


def check(context, home, expected):
    page, process, errors = workbench(context, home)
    page.set_default_timeout(15000)
    feed = page.locator(".direct-desk .unified-list")
    search = feed.get_by_label("搜索全部会话", exact=True)
    more = feed.get_by_role("button", name="加载更多会话", exact=True)

    def verify(items, limit=PAGE):
        ready = feed.locator('.live-rows[aria-busy="false"]')
        ready.wait_for()
        assert not feed.locator(".unified-error").count()
        rows = ready.locator(".live-row").evaluate_all("els => els.map(e => [e.dataset.key, e.title])")
        actual = [tuple(row) for row in rows]
        wanted = items[:limit]
        assert actual == wanted, (search.input_value(), len(actual), len(wanted), actual[:2], wanted[:2])
        assert more.count() == int(len(items) > limit), (len(items), limit)
        assert not page.locator(".direct-thread").count()

    def lookup(text, items):
        started = perf_counter()
        search.fill(text)
        verify(items)
        print(f"search {text!r}: {len(items)} matches, {(perf_counter()-started)*1000:.0f}ms", flush=True)

    def load(items, limit):
        more.click()
        verify(items, limit)

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        expect(search).to_be_visible(timeout=15000)
        nav = page.locator('.sidebar .nav-item[data-page="chat"]')
        total = f"{len(expected) * DEPTH} 条未读消息"
        expect(nav.locator("[data-slot]")).to_have_text("99+")
        expect(nav).to_have_attribute("aria-description", total)
        assert total in nav.get_attribute("title")
        assert nav.locator(".full-label").evaluate("""el => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return range.getClientRects().length === 1
        }""")
        verify(expected)
        load(expected, 120)
        load(expected, 180)
        south = [row for row in expected if "南区" in row[1]]
        lookup("南区", south)
        load(south, 120)
        # Exactly one full page should not offer another page.
        lookup("east-", [row for row in expected if "East-" in row[1]])
        one = [row for row in south if "客户01" in row[1]]
        lookup("南区客户01", one)
        lookup("5550101", one)
        lookup("+1 (202) 555-0101", one)
        lookup("未录入的联系人", [])
        search.press("Escape")
        expect(search).to_have_value("")
        verify(expected)
        lookup("+120255501", expected)
        load(expected, 120)
        load(expected, 180)
        lookup("", expected)
        # Pasted phone numbers can contain narrow spaces and non-breaking
        # hyphens. Punctuation alone must not match every conversation.
        pasted = "+1\u202f(202)\u00a0555\u20110101"
        lookup(pasted, one)
        if shots:
            page.screenshot(path=str(shots / "search-number.png"), animations="disabled")
        lookup("＋１（２０２）５５５－０１０１", one)
        lookup("---", [])
        lookup("", expected)
        account = feed.get_by_label("收件箱账号", exact=True)
        account.select_option("assistant/B")
        only_b = [row for row in expected if row[0].startswith("assistant/B/")]
        verify(only_b)
        lookup(pasted, [row for row in one if row in only_b])
        lookup("", only_b)
        account.select_option("")
        verify(expected)

        more_action(feed, "四栏总览", "聊天菜单")
        column = page.locator('.live-column[data-role="assistant"]')
        board_search = column.get_by_role("searchbox")

        def board_page(rows):
            result = column.locator('.live-rows[aria-busy="false"]')
            result.wait_for()
            keys = result.locator(".live-row").evaluate_all("els => els.map(e => e.dataset.key)")
            assert keys == [key.removeprefix("assistant/") for key, _ in rows], keys[:3]

        board_search.fill("南区")
        board_page(south[:PAGE])
        column.get_by_role("button", name="下一页").click()
        board_page(south[PAGE:])
        expect(column.get_by_role("button", name="下一页")).to_be_disabled()
        column.get_by_role("button", name="上一页").click()
        board_page(south[:PAGE])
        board_search.fill(pasted)
        board_page(one)
        board_search.fill("")
        board_page(expected[:PAGE])
        page.get_by_role("button", name="返回聊天", exact=True).click()
        verify(expected)
        expect(nav).to_have_attribute("aria-description", total)
        assert not page.evaluate("window.testWebCalls")
        assert not errors, errors
    finally:
        context.close()
        process.stdin.close()
        process.wait(timeout=20)


if __name__ == "__main__":
    with TemporaryDirectory() as home:
        expected, unread = seed(home)
        print(f"seeded {len(expected)} conversations, {len(expected)*DEPTH} messages", flush=True)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=which("chromium"))
            try:
                check(browser.new_context(offline=True, viewport={"width": 1500, "height": 950}), home, expected)
            finally:
                browser.close()
        with workspace(home) as call:
            assert call("chat.unread") == unread
            assert call("maintenance.health")["integrity"]
    print("PASS direct search: exact order, account isolation, name and phone, pagination, clearing, unread")
