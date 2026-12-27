"""Four live columns, scoped navigation, real read markers and background changes."""
import shutil
from datetime import datetime
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from capture import group_customer, workspace, PASSWORD
from desktop import connect, shots
from seat_history import room


DAY = datetime.now().date()


def private(call, i, minute, body, outgoing=False):
    call("assistant.import", account="A", phone=f"096001000{i}", privateConfirmed=True,
         rows=[dict(stamp=f"{DAY} 06:{minute:02d}", body=body,
                    direction="回复" if outgoing else "来信", external=f"live-{i}-{minute}")])


def record(call, target, sender, text, outgoing=False):
    return call("assistant.room", **target, op="record", sender=sender, text=text, outgoing=outgoing)


def seed(home):
    with workspace(home, create=True) as call:
        call("assistant.authorize", account="A", archive=True)
        for i, (name, body) in enumerate([
            ("Riya Shah", "周六下午三点的活动还有名额吗？"), ("Vikram Rao", "好的，我把日程发给你。"),
            ("Neha Singh", "可以带一位朋友来吗？"), ("Aarav Patel", "等我下班后看一下。"),
            ("Diya Gupta", "下午两点方便吗？"), ("Karan Das", "谢谢，链接收到了。")
        ]):
            group_customer(call, name, f"096001000{i}")
            if not i:
                private(call, i, 12, "您好，想了解一下这周的活动。")
                private(call, i, 14, "这周有两场，周六和周日各一场。", True)
            private(call, i, 49-i, body, outgoing=i in (1, 3, 5))
        private(call, 7, 33, "还没有报名，能发一份流程吗？")
        items = {}
        for role, code, names in [
                ("support", "S", ["孟买交流 02", "新德里交流 01", "班加罗尔 03", "周末课堂 05", "浦那交流 02"]),
                ("vip", "V", ["核心会员 01", "周度策略会", "VIP 专享课堂", "研究分享 02", "金色成长计划"]),
                ("third", "T", ["Anika Das", "Meera Kapoor", "Rohan Mehta", "Sana Ali", "Rahul Jain"])]:
            for i in reversed(range(len(names))):
                name = names[i]
                if i == len(names)-1:
                    target = room(call, role, code, name)
                else:
                    key = dict(role=role, account=code, name=name)
                    target = dict(**key, **call("assistant.room", op="create", **key))
                items[name] = target
                sender = ["Riya", "Neha", "Diya", "Aarav", "Vikram"][i]
                body = {"support": ["请问今天的课程几点开始？", "报名链接已经发到群里了。", "我已经提交表格了。", "有今天的回放吗？", "请问在哪儿签到？"],
                        "vip": ["明天的分享会还有席位吗？", "本周的报告已收到，谢谢！", "下期主题是行业趋势分析。", "可以发一下会议纪要吗？", "请查收日程。"],
                        "third": ["资料整理好了。", "请帮我确认一下时间。", "好的，明天上午联系。", "名单已更新，请查收。", "地址发给我了吗？"]}[role][i]
                if not i and role == "support":
                    record(call, target, "Aarav", "周末也可以参加吗？")
                    record(call, target, "", "可以，周六下午还有一场。", True)
                record(call, target, sender, body, outgoing=i in (2, 4))
        other = room(call, "support", "S2", "孟买交流 02")
        record(call, other, "Vikram", "另一账号的会话")
        return items


def check(context, home, items):
    page, process, errors = connect(context, home)
    page.set_default_timeout(12000)
    nav = page.locator("nav [data-page=chat]")
    columns = page.locator(".live-column")
    total = page.locator(".live-total b")
    assistant, support, vip, third = [columns.nth(i) for i in range(4)]

    def verify(call):
        counts = call("chat.unread")
        amount = sum(counts.values())
        expect(total).to_have_text(str(amount), timeout=12000)
        expect(nav).to_have_attribute("aria-description", f"{amount} 条未读消息")
        for role, count in counts.items():
            badge = page.locator(f".live-channels [data-role={role}] .live-count")
            if count:
                expect(badge).to_have_text(str(count))
            else:
                expect(badge).to_have_count(0)
        return amount

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入", exact=True).click()
        nav.click()
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        with workspace(home) as call:
            for col, n in zip([assistant, support, vip, third], [7, 6, 5, 5]):
                expect(col.locator(".live-row")).to_have_count(n)
            positions = columns.evaluate_all("els=>els.map(el=>[el.offsetLeft,el.offsetTop])")
            assert len(set(x for x,y in positions)) == 4 and len(set(y for x,y in positions)) == 1
            before = verify(call)
            expect(assistant.locator(".live-row").first).to_contain_text("对方：周六")
            expect(assistant.locator(".live-row").nth(1)).to_contain_text("我：好的")
            expect(assistant.locator(".live-count").first).to_have_text("2")
            if shots:
                page.screenshot(path=shots/"live-board.png")
            support.locator("select").select_option("S")
            support.locator("input").fill("孟买")
            expect(support.locator(".live-row")).to_have_count(1)
            expect(support.locator(".live-row")).to_contain_text("Riya：请问")
            vip.get_by_text("未读", exact=True).click()
            expect(vip.locator(".live-row")).to_have_count(3)
            # Cross-channel search is temporary. Enter in this broad scope
            # never opens a result and moving focus cannot consume a message.
            page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
            page.keyboard.press("Control+f")
            search = page.get_by_label("搜索四栏会话", exact=True)
            expect(search).to_be_focused()
            search.fill("Riya")
            search.press("Enter")
            expect(page.locator(".live-row")).to_have_count(1)
            search.press("ArrowDown")
            expect(assistant.locator(".live-row")).to_be_focused()
            page.keyboard.press("ArrowUp")
            expect(search).to_be_focused()
            search.press("Escape")
            expect(support.locator("input")).to_have_value("孟买")
            expect(support.locator("select")).to_have_value("S")
            expect(vip.locator(".live-row")).to_have_count(3)
            search.fill("孟买")
            expect(support.locator(".live-row")).to_have_count(2)
            page.get_by_role("button", name="清空搜索并恢复各栏筛选").click()
            expect(support.locator(".live-row")).to_have_count(1)
            expect(page.locator(".chat-center .messages")).to_have_count(0)
            assert verify(call) == before
            record(call, items["Anika Das"], "", "新增记录")
            expect(third.locator(".live-row").first).to_contain_text("新增记录", timeout=12000)
            assert verify(call) == before+1
            support.locator("input").press("ArrowDown")
            expect(support.locator(".live-row")).to_be_focused()
            page.keyboard.press("Enter")
            messages = page.locator(".chat-center .messages")
            expect(messages).to_contain_text("对方 · Aarav")
            expect(messages).to_contain_text("我 · S")
            expect(messages).not_to_contain_text("另一账号的会话")
            expect(total).to_have_text(str(before-1))
            if shots:
                page.screenshot(path=shots/"live-group.png")
            record(call, items["核心会员 01"], "Meera", "另一渠道新消息")
            assert verify(call) == before
            page.get_by_text("四栏总览", exact=True).click()
            expect(support.locator("input")).to_have_value("孟买")
            expect(support.locator(".live-row")).to_have_count(1)
            expect(support.locator(".live-count")).to_have_count(0)
            expect(vip.locator(".live-row").first).to_contain_text("Meera：另一渠道")
            assistant.locator(".live-row").first.click()
            expect(messages).to_contain_text("我 · 助理 A")
            expect(messages).to_contain_text("对方 · Riya Shah")
            expect(total).to_have_text(str(before-2))
            expect(page.locator(".people .person[aria-current] i")).to_have_count(0)
            if shots:
                page.screenshot(path=shots/"live-private.png")
            # A covered chat must not consume a new arrival. Independent writes
            # still advance the badge while the larger workspace refresh waits.
            page.locator(".chat-switch").click()
            dialog = page.locator("dialog[open]")
            expect(dialog).to_be_visible()
            for minute in (52, 53):
                private(call, 0, minute, "弹窗期间收到 " + str(minute))
                assert verify(call) == before-2+(minute-51)
            expect(messages).not_to_contain_text("弹窗期间收到")
            dialog.get_by_role("button", name="关闭", exact=True).click()
            expect(messages).to_contain_text("弹窗期间收到 53", timeout=12000)
            expect(total).to_have_text(str(before-2), timeout=12000)
            # Reading history in another channel does not mark these private arrivals read.
            page.keyboard.press("Alt+2")
            expect(page.locator(".chat-seats")).to_be_visible()
            expect(messages).to_have_count(0)
            page.locator(".chat-seats .person").filter(has_text="孟买交流 02").click()
            expect(messages).to_contain_text("周末也可以参加吗？")
            for _ in range(2):
                private(call, 0, 56, "收到一次")
                private(call, 0, 57, "来自手机的回复", True)
            assert verify(call) == before-1
            page.get_by_text("四栏总览", exact=True).click()
            expect(assistant.locator(".live-row").first).to_contain_text("我：来自手机的回复")
            expect(assistant.locator(".live-count").first).to_have_text("1")
            # Returning to a scrolled-up channel must not mark new messages read.
            target = items["孟买交流 02"]
            for i in range(12):
                record(call, target, "Sana", "查看历史 " + str(i))
            expect(support.locator(".live-count")).to_have_text("12", timeout=12000)
            support.locator(".live-row").click()
            expect(total).to_have_text(str(before-1), timeout=12000)
            messages.evaluate("el=>el.scrollTop=0")
            expect(messages).to_have_class("messages scrolled-away")
            page.keyboard.press("Alt+4")
            expect(page.locator(".chat-seats")).to_contain_text("三方私聊")
            record(call, target, "Aarav", "切换期间的新消息")
            assert verify(call) == before
            page.keyboard.press("Alt+2")
            expect(page.locator(".chat-seats")).to_be_visible()
            expect(messages).to_have_count(0)
            page.locator(".chat-seats .person").filter(has_text="孟买交流 02").click()
            expect(messages).to_contain_text("切换期间的新消息")
            expect(messages).to_have_class("messages scrolled-away")
            assert messages.evaluate("el=>el.scrollTop") < 8
            assert verify(call) == before
            page.get_by_role("button", name="回到底部").click()
            expect(total).to_have_text(str(before-1), timeout=12000)
            page.get_by_text("四栏总览", exact=True).click()
            inp = assistant.locator("input")
            inp.fill("Neha")
            inp.fill("Riya")
            inp.press("Enter")
            expect(messages).to_contain_text("来自手机的回复")
            expect(messages.get_by_text("收到一次", exact=True)).to_have_count(1)
            expect(total).to_have_text(str(before-2))
            page.get_by_text("四栏总览", exact=True).click()
            for width, height in [(1152, 720), (720, 480), (390, 844)]:
                page.set_viewport_size({"width": width, "height": height})
                board = page.locator(".live-overview")
                expect(board).to_be_visible()
                assert board.evaluate("""el => {
                    const rows = [...el.querySelectorAll('.live-column')]
                    const tabs = [...el.querySelectorAll('.live-channels button')]
                    return document.documentElement.scrollWidth <= innerWidth &&
                        rows.length === 4 && rows.every((r,i) => r.clientHeight > 120 &&
                        Math.abs(r.getBoundingClientRect().left-tabs[i].getBoundingClientRect().left) < 1)
                }"""), width
                third.locator(".live-row").first.scroll_into_view_if_needed()
                expect(third.locator(".live-row").first).to_be_in_viewport()
            assert not errors, errors
    except Exception:
        if shots:
            page.screenshot(path=shots/"failure.png")
        print(errors)
        raise
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=10)


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as pw:
        items = seed(home)
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1620, "height": 980}), home, items)
        browser.close()
    print("Verified four parallel inboxes, message counts, direction, duplicate replay and channel isolation.")
