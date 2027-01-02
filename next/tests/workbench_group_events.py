"""Group events in the timeline and "@member" mentions, with two synthetic direct seats.

Events are lines between messages: never unread, never a customer. A mention is the number in
the text itself, reviewed by name before it is sent, and only for a member of that group.
"""
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD
from device_direct import until
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, draft, review, wait, watch
from workbench_formatting import browser_log
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
ASKER, OTHER, QUIET, SECRET = "+12025550133", "+12025550134", "+12025550135", "+12025550136"
person = lambda phone: dict(identity=phone[1:] + "@s.whatsapp.net", phone=phone)
ME = dict(me=True)


def notice(device, jid, key, kind, people=(), actor=None, **extra):
    fields = dict(jid=jid, token=until(lambda: device.watch().get(jid)), id=key, kind=kind, at=int(time()))
    if people:
        fields |= dict(people=list(people), total=len(people))
    if actor:
        fields["actor"] = actor
    device.emit("group-notice", **(fields | extra))


def profile(jid, *phones):
    rows = [person(p) | dict(name=name, username="", role="member") for p, name in phones]
    return dict(id=jid, title=TITLE, description="", owner="", ownerPhone="", size=len(rows) + 1, complete=True, self=len(rows),
                members=rows + [person(SELF) | dict(name="", username="", role="member")], myRole="member", announce=False,
                restrict=False, memberAdd=False, joinApproval=False, ephemeral=None, community="", created=None)


def verify(call, runtime):
    rooms = {}
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        device.group_info = {FIRST: profile(FIRST, (ASKER, "提问者"), (QUIET, "没说过话"))}
        seat = open_seat(call, device, code, role, phone, send=True, send_files=True)
        room, other = watch(call, seat, FIRST), watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        rooms[role] = device, dict(room, **identity), dict(other, **identity)
    device, room, other = rooms["support"]
    vip, vip_room, _ = rooms["vip"]
    now = int(time())

    page = lambda target=room, **extra: call("assistant.room", **dict(target, **extra))
    messages = lambda target=room: {m["text"]: m for m in page(target)["messages"]}
    shown = lambda text, target=room: wait(lambda: messages(target), lambda rows: text in rows)[text]

    def barrier(key):
        device.incoming(FIRST, key, id=key)
        return shown(key)

    def lines(target=room, **extra):
        return [(n["kind"], [p["phone"] or p["me"] for p in n["people"]], n["text"]) for n in page(target, **extra)["notices"]]

    # Events are kept per watched group. They never count as unread or create a customer.
    people = call("registry.list")["total"]
    notice(device, FIRST, "add/0", "add", [person(ASKER), ME], person(OTHER), at=now-50)
    notice(device, FIRST, "add/0", "add", [person(QUIET)], at=now-50)
    notice(device, FIRST, "name/0", "subject", actor=person(SELF), text="新群名", at=now-40)
    notice(device, FIRST, "old/0", "leave", [person(QUIET)], token="0"*32)
    for bad in (dict(kind="rename"), dict(kind="add", people=[]), dict(kind="leave", people=[{}]), dict(kind="subject", text=""),
                dict(kind="locked", at=5), dict(kind="locked", key="a b")):
        notice(device, FIRST, bad.pop("key", "bad/0"), **bad)
    saved = wait(lambda: page()["notices"], lambda rows: len(rows) == 2)
    barrier("B1")
    assert lines() == [("add", [ASKER, True], ""), ("subject", [], "新群名")], lines()
    assert saved[0]["actor"]["phone"] == OTHER and saved[1]["actor"]["me"]
    assert not page(other)["notices"] and not page(vip_room)["notices"]
    assert page()["unread"] == 1 and call("registry.list")["total"] == people
    assert not page(query="新群名")["messages"] and not page(query="新群名")["notices"]

    # Names follow the customer record. An excluded person disappears, and stays out from then on.
    call("customers.save", phone=ASKER, name="王经理")
    assert page()["notices"][0]["people"][0]["name"] == "王经理"
    call("maintenance.exclude", phone=SECRET)
    notice(device, FIRST, "secret/0", "leave", [person(SECRET)])
    notice(device, FIRST, "mixed/0", "remove", [person(SECRET), person(QUIET)], person(SECRET))
    mixed = wait(lambda: page()["notices"], lambda rows: len(rows) == 3)[2]
    assert [p["phone"] for p in mixed["people"]] == [QUIET] and mixed["total"] == 1 and mixed["actor"] is None
    call("maintenance.exclude", phone=QUIET)
    assert len(page()["notices"]) == 2
    call("maintenance.exclude", phone=QUIET, remove=True)
    assert len(page()["notices"]) == 3

    # Every event is on exactly one page, next to the messages of its time.
    for i in range(60):
        device.incoming(SECOND, f"第{i}条", id=f"P{i}", at=now-6000+i*10, notify=False)
    notice(device, SECOND, "first/0", "locked", at=now-7000)
    notice(device, SECOND, "early/0", "join", [person(ASKER)], at=now-5995)
    notice(device, SECOND, "edge/0", "join", [person(OTHER)], at=now-5905)
    notice(device, SECOND, "late/0", "join", [person(QUIET)], at=now-10)
    newest = wait(lambda: page(other), lambda r: len(r["messages"]) == 50 and r["messages"][-1]["text"] == "第59条"
                  and len(r["notices"]) == 1)
    assert newest["messages"][0]["text"] == "第10条" and lines(other) == [("join", [QUIET], "")]
    older = page(other, offset=50, through=newest["through"])
    assert [n["kind"] for n in older["notices"]] == ["locked", "join", "join"] and len(older["messages"]) == 10

    # Incoming mentions name the number. An opaque one is resolved once any message reveals it.
    device.incoming(FIRST, "@900 @12025550133 @55 看一下", id="M1",
                    mentions=[dict(token="900"), dict(token="12025550133", phone=ASKER), dict(token="x"), 5])
    first = shown("@900 @12025550133 @55 看一下")["mentions"]
    assert first == [dict(token="12025550133", name="王经理", phone=ASKER, me=False), dict(token="900", name="", phone="", me=False)], first
    device.incoming(FIRST, "@900 @4242", id="M2", mentionsMe=True, mentions=[dict(token="900", phone=OTHER), dict(token="4242", me=True)])
    assert [(m["token"], m["me"], m["phone"]) for m in shown("@900 @4242")["mentions"]] == [("4242", True, ""), ("900", False, OTHER)]
    assert shown("@900 @12025550133 @55 看一下")["mentions"][1]["phone"] == OTHER
    device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id="M2", author=person(ASKER)["identity"], outgoing=False,
                change="revoke", at=int(time()))
    assert shown("[消息已撤回]")["mentions"] == []

    # A draft addresses people who wrote here or are on the opened member list. The rest stays text.
    call("seat.enableText", **room, confirm=True)
    unread = sorted(m["id"] for m in page()["messages"] if m["unread"])
    page(op="read", visible=unread, last=unread[-1])
    words = "请@12025550133 @12025550135 @12025550199 a@12025550136 看"
    preview = call("seat.prepare", **draft(call, room, words))
    assert [(m["phone"], m["name"]) for m in preview["mentions"]] == [(ASKER, "王经理")], preview
    assert preview["unmatched"] == [QUIET, "+12025550199"], preview
    lookup = {k: room[k] for k in ("ticket", "generation", "approval", "role", "account", "id", "jid")}
    request = call("workbench.groupInfo", **lookup)["request"]
    wait(lambda: call("workbench.groupInfo", **lookup, request=request), lambda r: "members" in r)
    proof = draft(call, room, words)
    preview = call("seat.prepare", **proof)
    assert [m["phone"] for m in preview["mentions"]] == [ASKER, QUIET] and preview["unmatched"] == ["+12025550199"]
    proof |= dict(operation=preview["operation"], confirm=True)
    call("seat.send", **proof)
    wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] == "sent")
    command, = device.commands("group-send")
    assert command["text"] == words and command["mentions"] == [ASKER, QUIET]
    sent = shown(words)
    assert {m["token"] for m in sent["mentions"]} == {"12025550133", "12025550135"} and sent["canRevoke"] and not sent["canEdit"]
    # Someone who left is reported before anything is sent. The draft stays.
    proof = review(call, draft(call, room, "@12025550133 离开"))
    call("seat.send", **proof)
    failed = wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] != "sending")
    assert failed["phase"] == "failed" and "仍在群里" in failed["error"] and page()["draft"] == "@12025550133 离开", failed
    # Ordinary text carries no mention field at all.
    proof = review(call, draft(call, room, "好的 @123"))
    call("seat.send", **proof)
    wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] == "sent")
    assert device.commands("group-send")[-1]["mentions"] is None and shown("好的 @123")["canEdit"]
    assert not vip.commands("group-send") and not call("device.list")["errors"]
    # The same workspace is opened again below, with its reception restored.
    call("device.autoResume", **{k: room[k] for k in ("account", "role", "generation", "ticket")}, enabled=True, confirm=True)


def ui(home, binary, env):
    opened = browser_log(home)
    device = Fixture(binary.parent / "Device").profile(
        SELF, group_info={FIRST: profile(FIRST, (ASKER, "提问者"), (OTHER, "王小明"), (QUIET, "李静"))})
    command = ["dotnet", str(binary), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], env=env, cwd=home, text=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900}, device_scale_factor=2 if shots else 1)
        html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
        with patch.object(desktop, "html", html):
            page, process, errors = desktop.connect(context, home, secure=True, test_command=[*command, "pipe"])
        page.set_default_timeout(20000)
        expect.set_options(timeout=12000)
        thread = page.locator(".direct-thread")
        modal = page.locator("dialog[open]").last
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        lines = thread.locator(".room-notice")
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            now = int(time())
            device.incoming(FIRST, "今晚开会", id="A", at=now-60)
            notice(device, FIRST, "a/0", "add", [person(QUIET), person(OTHER)], person(ASKER), at=now-30)
            device.incoming(FIRST, "@4242 @12025550135 收到请回", id="B", at=now, mentionsMe=True,
                            mentions=[dict(token="4242", me=True), dict(token="12025550135", phone=QUIET)])
            page.locator(".unified-list .live-row").filter(has_text="收到请回").click()
            added = f"王经理 添加了 {QUIET}、{OTHER}"
            expect(lines.filter(has_text=added)).to_have_count(1)
            order = thread.locator(".messages > *").evaluate_all("rows=>rows.map(r=>r.innerText)")
            place = [next(i for i, row in enumerate(order) if text in row) for text in ("今晚开会", added, "收到请回")]
            assert place == sorted(place), order
            asked = thread.locator(".message").last
            expect(asked.locator(".room-mention")).to_have_text(["@我", "@" + QUIET])
            # Marks are drawn around a reminder. A card says only that it came, without who or what is in it.
            device.incoming(FIRST, "*重要 @4242* 看 https://example.com/a", id="C", at=now+1, mentionsMe=True,
                            mentions=[dict(token="4242", me=True)])
            device.incoming(FIRST, "[位置，请在手机上查看]", id="D", at=now+2)
            marked = thread.locator(".message").filter(has_text="重要")
            expect(marked.locator("strong .room-mention")).to_have_text("@我")
            expect(marked.locator(".message-link")).to_have_text("https://example.com/a")
            marked.locator(".message-link").click()
            button("在浏览器打开", modal).click()
            expect(modal).to_have_count(0)
            assert until(opened) == ["https://example.com/a"]
            card = thread.locator(".message").last
            expect(card.locator(".privacy-notice")).to_have_text("位置，请在手机上查看")
            expect(button("转发", marked)).to_have_count(1)
            expect(button("转发", card)).to_have_count(0)
            # A search marks the hit inside the drawn text. A search for the marks shows the text as it was written.
            button("查找当前会话", thread).click()
            find = page.locator(".room-find:enabled")
            find.fill("重要")
            expect(thread.locator(".message strong mark")).to_have_text("重要")
            find.fill("*重要")
            expect(thread.locator(".message mark")).to_have_text("*重要")
            expect(thread.locator(".message strong:not(.room-mention)")).to_have_count(0)
            button("查找当前会话", thread).click()
            expect(card).to_contain_text("位置")
            if shots:
                page.screenshot(path=shots / "marks.png")
            # A line that arrives while reading the end follows it, without an unread mark.
            notice(device, FIRST, "b/0", "subject", actor=person(ASKER), text="周会群")
            expect(lines.last).to_have_text(f"王经理 将群名改为「周会群」")
            expect(lines.last).to_be_in_viewport()

            button("开启本群回复").click()
            button("允许本次连接回复此群", modal).click()
            field = thread.get_by_label("回复草稿", exact=True)
            expect(field).to_be_editable()
            # "@" opens the member list. Enter fills in the chosen one and never sends.
            field.press_sequentially("麻烦 @")
            options = thread.get_by_role("listbox", name="选择要提醒的成员").get_by_role("option")
            expect(options).to_have_count(3)
            assert len(device.commands("group-info")) == 1
            if shots:
                page.screenshot(path=shots / "mention-picker.png")
            page.keyboard.press("ArrowDown")
            expect(options.nth(1)).to_have_attribute("aria-selected", "true")
            page.keyboard.press("Enter")
            expect(field).to_have_value("麻烦 @12025550134 ")
            expect(options).to_have_count(0)
            expect(page.locator("dialog[open]")).to_have_count(0)
            expect(thread.locator(".direct-keys")).to_contain_text("将提醒 王小明")
            # An address is no mention. Chinese text needs no space before one.
            field.press_sequentially("a@李")
            expect(options).to_have_count(0)
            for _ in "a@李":
                page.keyboard.press("Backspace")
            field.press_sequentially("和@静")
            expect(options).to_have_text(["李静" + QUIET])
            for _ in "和@静":
                page.keyboard.press("Backspace")
            expect(options).to_have_count(0)
            field.press_sequentially("@李")
            expect(options).to_have_text(["李静" + QUIET])
            page.keyboard.press("Escape")
            expect(options).to_have_count(0)
            expect(field).to_have_value("麻烦 @12025550134 @李")
            page.keyboard.press("Backspace")
            expect(options).to_have_count(0)
            page.keyboard.press("Backspace")
            field.press_sequentially("@")
            options.filter(has_text="李静").click()
            expect(field).to_have_value("麻烦 @12025550134 @12025550135 ")
            expect(field).to_be_focused()
            field.press_sequentially("确认 @12025550177")
            assert len(device.commands("group-info")) == 1

            page.keyboard.press("Enter")
            expect(modal.locator(".seat-mentions")).to_contain_text(f"将提醒 2 人：王小明（{OTHER}）、李静（{QUIET}）")
            expect(modal.locator(".seat-warning")).to_contain_text("@12025550177 未核实为本群成员")
            if shots:
                page.screenshot(path=shots / "mention-review.png")
            assert not device.commands("group-send")
            modal.get_by_role("checkbox").check()
            button("确认发送这一条", modal).click()
            expect(modal).to_have_count(0)
            mine = thread.locator(".message.outgoing").last
            expect(mine.locator(".room-mention")).to_have_text(["@" + OTHER, "@" + QUIET])
            expect(mine).to_contain_text("@12025550177")
            assert device.commands("group-send")[0]["mentions"] == [OTHER, QUIET]
            if shots:
                page.screenshot(path=shots / "group-events.png")
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-950:], errors)
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group events and mentions: order, paging, isolation, exclusions, names, picker, review and send")
