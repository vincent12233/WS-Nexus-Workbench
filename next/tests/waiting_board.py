"""One timed waiting list for assistant and third-party chats on direct and loopback WAHA connections."""
from shutil import which
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, group_customer, workspace
from desktop import connect, shots
from device import CONTACT, SELF, grant, jid, message, probe, server
from device_direct import temporary_device, until
from device_history import HistoryDevice
from direct_groups import FAKE, bind
from seat_online import wait
from send_live import Replies

THIRD_ME, WAHA_ME = "+12025550201", "+12025550202"
FRESH, NOTE = "+12025550311", "+12025550312"


def start_direct(call, runtime, code, role, me):
    device = HistoryDevice(runtime).profile(me)
    ticket = call("device.probe", **grant(call, code), role=role, scope="all", me=me, consent=True)["ticket"]
    deadline = time() + 15
    while call("device.poll", ticket=ticket, role=role)["phase"] != "ready":
        assert time() < deadline
    call("device.start", ticket=ticket, role=role, scope="all", background=True, confirm=True)
    until(lambda: device.commands("sync-settings"))
    device.emit("archive-ready")
    return device, ticket


def check(context, home, runtime, mock):
    now = int(time())
    with workspace(home, create=True) as call:
        for code, role in (("A", "assistant"), ("T", "third")):
            bind(call, code, role)
            setting, = call("assistant.settings", role=role)
            call("assistant.authorize", account=code, role=role, generation=setting["generation"], archive=True)
        call("maintenance.account", operation="bind", code="W", role="assistant", binding="测试-W", scope="all", transport="waha")
        call("assistant.authorize", account="W", archive=True)
        group_customer(call, "长候客户", CONTACT)

    page, proc, errors = connect(context, home, secure=True)
    page.set_default_timeout(20000)
    assistant, support, vip, third = [page.locator(f".live-column[data-role={r}]") for r in ("assistant", "support", "vip", "third")]
    toolbar = page.locator(".live-waiting")

    def api(action, expect_error="", **args):
        data = page.evaluate("([action,args])=>dispatch({id:41945,action,args,session:window.sessionId})", [action, args])
        if expect_error:
            assert expect_error in data.get("error", ""), data
            return
        assert "error" not in data, data
        return data["result"]

    def queue(role="all", **args):
        return api("assistant.replyQueue", role=role, details=True, chats=True, **args)

    def settle(total, role="all"):
        return wait(lambda: queue(role), lambda q: q["total"] == total)["rows"]

    def refresh():
        page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")

    def click(label, area=page):
        area.get_by_role("button", name=label, exact=True).click()

    def snap(name):
        if shots:
            page.screenshot(path=shots / f"{name}.png")

    try:
        page.evaluate("""() => {
            const original = window.dispatch
            window.dispatch = async req => {
              const response = await original(req)
              if (response.result?.session) window.sessionId = response.result.session
              return response
            }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        expect(third).to_be_visible()
        expect(toolbar).to_have_count(0)
        # The same tab opens separate private and group queues.
        for column in (assistant, third, support, vip):
            expect(column.get_by_role("button", name="待回复", exact=True)).to_have_count(1)
        api("assistant.replyQueue", role="support", expect_error="助理或三方")
        api("assistant.replyQueue", expect_error="核对")

        a, ticket = start_direct(api, runtime, "A", "assistant", SELF)
        t, _ = start_direct(api, runtime, "T", "third", THIRD_ME)
        a.private("等了很久", phone=CONTACT, key="A1", at=now-48*60)
        a.private("刚来的消息", phone=FRESH, key="A2", at=now-120)
        t.private("三方来信", phone=CONTACT, key="A1", at=now-30*60)
        t.private("昨天以前", phone=NOTE, key="T0", at=now-25*3600)
        # The same contact on a third connection type stays a separate reminder.
        mock.phone = WAHA_ME
        mock.messages = {jid(CONTACT): [message(CONTACT, "W1", "WAHA 来信", stamp=now-20*60) | dict(to=jid(WAHA_ME))]}
        mock.chats = [dict(id=jid(CONTACT), archived=False)]
        waha, ready = probe(api, mock, grant(api, "W"))
        assert ready["phase"] == "ready", ready
        api("device.start", ticket=waha, scope="all", confirm=True, background=True)

        # Cross-day reminders survive the list refresh and only a genuine reply clears them.
        carried = settle(5)
        report = api("maintenance.supportReport")["text"]
        assert all(text in report for text in ("主资料库", "助理私聊", "三方私聊", "结果未知", "已读回传")), report
        assert not any(text in report for text in (CONTACT, FRESH, NOTE, SELF, THIRD_ME, WAHA_ME, "长候客户", "昨天以前", "等了很久", ticket)), report
        assert carried[0]["phone"] == NOTE and carried[0]["minutes"] >= 25 * 60
        assert queue("third", query=NOTE)["total"] == 1
        t.private("补答昨日", phone=NOTE, key="T0-out", outgoing=True, ack=2, at=now-10)
        rows = settle(4)
        assert [(r["account"], r["role"], r["phone"], r["unlinked"]) for r in rows] == [
            ("A", "assistant", CONTACT, False), ("T", "third", CONTACT, False),
            ("W", "assistant", CONTACT, False), ("A", "assistant", FRESH, True)]
        assert rows[0]["preview"] == "等了很久" and rows[0]["name"] == "长候客户" and rows[0]["minutes"] >= 48
        assert rows[3]["name"] == FRESH and rows[3]["preview"] == "刚来的消息" and rows[3]["unread"]
        assert [r["account"] for r in queue("third")["rows"]] == ["T"]
        assert queue("assistant")["total"] == 3 and queue("assistant", account="T")["total"] == 0
        assert queue(account="W")["total"] == 1 and queue(query="长候")["total"] == 3 and queue(query=FRESH[1:])["total"] == 1
        assert {(c["account"], c["role"], c["count"]) for c in queue()["counts"]} == {
            ("A", "assistant", 2), ("T", "third", 1), ("W", "assistant", 1)}
        # The signed-in web page may still prove assistants only.
        web = [dict(account="T", owner=THIRD_ME, generation=1)]
        assert not api("assistant.replyQueue", bindings=web)["total"]

        refresh()
        expect(toolbar).to_contain_text("待回复 4· 最久 48 分钟")
        expect(toolbar).to_have_attribute("data-late", "true")
        toolbar.click()
        chips = assistant.locator(".live-wait")
        expect(chips).to_have_count(3)
        expect(assistant.locator(".live-title strong")).to_have_text(["长候客户", "长候客户", FRESH])
        expect(assistant.locator(".live-title b")).to_have_text(["A", "W", "A"])
        assert [chips.nth(i).get_attribute("data-late") for i in range(3)] == ["true", "true", "false"]
        expect(chips.first).to_have_text("已等 48 分钟")
        expect(third.locator(".live-wait")).to_have_count(1)
        expect(page.locator(".live-behind")).to_have_count(0)
        snap("waiting-board")
        search = assistant.get_by_label("搜索助理私聊")
        search.fill(FRESH)
        expect(chips).to_have_count(1)
        search.fill("")
        expect(chips).to_have_count(3)
        assistant.locator("select").select_option("W")
        expect(chips).to_have_count(1)
        assistant.locator("select").select_option("")

        # The overview leads with the same queue and opens linked and unmatched chats directly.
        def overview():
            page.locator(".sidebar [data-page=home]").click()
            expect(waiting.locator(".waiting-row")).to_have_count(4)

        waiting = page.locator(".overview .waiting")
        overview()
        expect(page.locator(".waiting-total b")).to_have_text("4")
        expect(page.locator(".waiting-total")).to_contain_text("最久已等 48 分钟")
        expect(page.locator(".waiting-total")).to_have_attribute("data-late", "true")
        expect(waiting.locator(".live-wait").first).to_have_text("已等 48 分钟")
        expect(waiting.locator(".waiting-behind")).to_have_count(0)
        snap("waiting-overview")
        waiting.locator(".waiting-row").nth(1).click()
        expect(page.locator(".chat-private .messages")).to_contain_text("三方来信")
        overview()
        waiting.locator(".waiting-row").filter(has_text=FRESH).click()
        expect(page.locator(".chat-private .messages")).to_contain_text("刚来的消息")
        assert queue()["total"] == 4
        toolbar.click()
        expect(chips).to_have_count(3)

        # An unmatched number opens its own waiting conversation. Reading is not a reply.
        assistant.locator(".live-row").filter(has_text=FRESH).click()
        expect(page.locator(".chat-private .messages")).to_contain_text("刚来的消息")
        assert queue()["total"] == 4
        click("四栏总览")
        expect(chips).to_have_count(3)

        # A failed or uncertain send keeps the reminder and says why.
        a.private("失败的回复", phone=CONTACT, key="OUT", outgoing=True, ack=0, at=now-60)
        wait(lambda: queue(account="A"), lambda q: q["rows"][0]["replyIssue"] == "unconfirmed")
        a.emit("desktop-ack", id="OUT", phone=CONTACT, outgoing=True, ack=-1)
        wait(lambda: queue(account="A"), lambda q: q["rows"][0]["replyIssue"] == "failed")
        refresh()
        expect(chips.first).to_have_text("发送失败 · 已等 48 分钟")
        snap("waiting-board-failed")
        a.private("真正的回复", phone=CONTACT, key="OUT2", outgoing=True, ack=2, at=now-30)
        settle(3)
        refresh()
        expect(chips).to_have_count(2)
        expect(toolbar).to_contain_text("待回复 3")

        # A stopped receiver keeps its customers visible and states the limit.
        t.private("已回复三方", phone=CONTACT, key="T2", outgoing=True, ack=2, at=now-20)
        settle(2)
        api("device.stop", ticket=ticket)
        refresh()
        expect(page.locator(".live-behind")).to_contain_text("助理 A 未连接")
        expect(third.locator(".live-empty")).to_contain_text("暂无待回复")
        page.locator(".sidebar [data-page=home]").click()
        expect(waiting.locator(".waiting-row")).to_have_count(2)
        expect(waiting.locator(".waiting-behind")).to_contain_text("助理 A 未连接")
        page.locator(".sidebar [data-page=chat]").click()
        api("assistant.authorize", account="W", archive=False)
        assert [r["account"] for r in settle(1)] == ["A"]
        click("清除筛选并显示全部", third)
        expect(third.locator(".live-row")).to_have_count(2)
        expect(third.locator(".live-wait")).to_have_count(0)
        assert not any(d.commands("send") for d in (a, t)) and not mock.posts
        assert not errors, errors
    except Exception:
        print(errors, page.locator("body").inner_text()[-1500:])
        raise
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=20000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        context = browser.new_context(offline=True, viewport={"width": 1480, "height": 900})
        with temporary_device(FAKE) as runtime, server() as mock, TemporaryDirectory() as home:
            mock.RequestHandlerClass, mock.posts, mock.delay, mock.code = Replies, [], False, 201
            check(context, home, runtime, mock)
        browser.close()
    print("PASS one waiting list for direct, WAHA and third-party chats, with send issues and stopped receivers")
