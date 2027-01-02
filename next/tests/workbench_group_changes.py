"""React to, edit, pin for everyone and recall verified group messages with two synthetic direct seats.

Changes from members are accepted only from their author, or from a verified group admin for a
recall. Outgoing ones need this group's grant and one confirmation each.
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
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
ASKER, OTHER = "+12025550133", "+12025550134"
JID = lambda phone: phone[1:] + "@s.whatsapp.net"
REVOKED = "[消息已撤回]"


def change(device, jid, key, kind, author=ASKER, **extra):
    fields = dict(jid=jid, token=until(lambda: device.watch().get(jid)), id=key, author=author if author == "我" else JID(author),
                  outgoing=author == "我", change=kind, at=int(time()))
    if kind == "react":
        fields["at"] = int(time()*1000)
    device.emit("group-change", **(fields | extra))


def verify(call, runtime):
    rooms = {}
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone, send=True, send_files=True)
        room, other = watch(call, seat, FIRST), watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        rooms[role] = device, dict(room, **identity), dict(other, **identity)
    device, room, other = rooms["support"]
    vip, vip_room, _ = rooms["vip"]

    def messages(target=room):
        return {m["text"]: m for m in call("assistant.room", **target)["messages"]}

    def shown(text, test=lambda m: True, target=room):
        return wait(lambda: messages(target), lambda rows: text in rows and test(rows[text]))[text]

    def barrier(key):
        """A later packet of the same stream proves that the earlier one was handled."""
        device.incoming(FIRST, key, id=key)
        return shown(key)

    now = int(time())
    for target, seat in ((FIRST, device), (SECOND, device), (FIRST, vip)):
        seat.incoming(target, "几点开门？", id="ASK", at=now)
    for target in (room, other, vip_room):
        shown("几点开门？", target=target)
    asked = shown("几点开门？")
    # Receiving alone shows changes. It never allows one.
    assert asked["canReact"] and not asked["canEdit"] and not asked["canRevoke"] and asked["reactions"] == []
    request = lambda m, kind, text="", target=room, **extra: dict(
        target, messageId=m["id"], expectedText=m["text"], change=kind, text=text, **extra)
    call("seat.changePrepare", **request(asked, "react", "👍"), reject=True)

    # Members react. Only the newest reaction of each person counts.
    sets = lambda *pairs: lambda m: {(r["sender"], r["emoji"]) for r in m["reactions"]} == set(pairs)
    change(device, FIRST, "ASK", "react", OTHER, emoji="👍", at=now*1000+5)
    change(device, FIRST, "ASK", "react", OTHER, emoji="😂", at=now*1000)
    change(device, FIRST, "ASK", "react", emoji="🙏")
    shown("几点开门？", sets((OTHER, "👍"), (ASKER, "🙏")))
    change(device, FIRST, "ASK", "react", OTHER, emoji="")
    change(device, FIRST, "ASK", "react", "我", emoji="❤️")
    shown("几点开门？", sets(("S", "❤️"), (ASKER, "🙏")))
    for target in (other, vip_room):
        assert messages(target)["几点开门？"]["reactions"] == []

    # Nobody edits or recalls for somebody else. Malformed and unknown changes do nothing.
    change(device, FIRST, "ASK", "edit", OTHER, body="伪造")
    change(device, FIRST, "ASK", "edit", "我", body="伪造")
    change(device, FIRST, "ASK", "revoke", OTHER)
    change(device, FIRST, "ASK", "edit", body=" ")
    change(device, FIRST, "ASK", "react", emoji="abc")
    change(device, FIRST, "ASK", "edit", body="伪造", outgoing=True)
    change(device, FIRST, "MISSING", "revoke")
    change(device, FIRST, "ASK", "edit", body="伪造", token="0"*32)
    barrier("B1")
    assert shown("几点开门？")["change"] == ""
    count = len(messages())

    change(device, FIRST, "ASK", "edit", body="明天几点开门？")
    asked = shown("明天几点开门？")
    assert asked["change"] == "edit" and asked["unread"] and len(asked["reactions"]) == 2
    # The platform can deliver the original again after its edit.
    device.incoming(FIRST, "几点开门？", id="ASK", at=now)
    change(device, FIRST, "ASK", "edit", body="更早的修改", at=now-100)
    barrier("B2")
    assert len(messages()) == count + 1 and "明天几点开门？" in messages()

    # A quote shows the current words, and a recall leaves neither words nor reactions.
    device.incoming(FIRST, "同问", id="QUOTE", replyTo="ASK", author=JID(OTHER))
    assert shown("同问")["reply"]["text"] == "明天几点开门？"
    change(device, FIRST, "QUOTE", "revoke", ASKER, admin=True)
    gone = shown(REVOKED)
    assert gone["change"] == "revoke" and gone["sender"] == OTHER and not gone["reply"]
    assert not any(gone[k] for k in ("canReact", "canEdit", "canRevoke", "canQuote"))
    change(device, FIRST, "QUOTE", "edit", OTHER, body="复活")
    change(device, FIRST, "QUOTE", "react", emoji="👍")
    device.incoming(FIRST, "同问", id="QUOTE", replyTo="ASK", author=JID(OTHER))
    barrier("B3")
    assert "复活" not in messages() and "同问" not in messages() and shown(REVOKED)["reactions"] == []
    assert not call("assistant.room", **dict(room, query="同问"))["messages"]
    assert not device.commands("group-change")

    # Outgoing changes need this group's grant, the same words and one confirmation.
    call("seat.enableText", **room, confirm=True)
    call("seat.enableText", **vip_room, confirm=True)
    device.incoming(FIRST, "早上九点", id="OLD", outgoing=True, author="我", at=now-3600)
    device.incoming(FIRST, "一周前", id="WEEK", outgoing=True, author="我", at=now-7*86400, notify=False)
    old, week = shown("早上九点"), shown("一周前")
    assert old["canRevoke"] and not old["canEdit"] and week["canReact"] and not week["canRevoke"]
    unread = sorted(m["id"] for m in call("assistant.room", **room)["messages"] if m["unread"])
    call("assistant.room", **room, op="read", visible=unread, last=unread[-1])
    proof = review(call, draft(call, room, "九点开门"))
    call("seat.send", **proof)
    wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] == "sent")
    mine = shown("九点开门")
    assert mine["canEdit"] and mine["canRevoke"] and mine["canReact"]
    for bad in (request(asked, "edit", "替对方改"), request(asked, "revoke"), request(old, "edit", "太晚"),
                request(week, "revoke"), request(mine, "edit", "九点开门"), request(mine, "edit", ""),
                request(mine, "edit", "请联系 {客户姓名}"), request(mine, "revoke", "x"), request(mine, "react", "abc"),
                request(mine, "react", ""), request(asked, "react", "❤️"), request(gone, "react", "👍"),
                request(mine, "delete"), request(mine, "react", "👍") | dict(expectedText="旧文字"),
                request(mine, "react", "👍") | dict(id=other["id"]), request(mine, "react", "👍", target=other),
                request(mine, "react", "👍", target=vip_room), request(mine, "react", "👍", quoteId=1),
                request(mine, "react", "👍", file={"filename": "x.txt"}), request(mine, "react", "👍") | dict(approval=-1)):
        call("seat.changePrepare", **bad, reject=True)

    def start(item, phase="sent"):
        proof = item | dict(operation=call("seat.changePrepare", **item)["operation"], confirm=True)
        call("seat.changeStart", **proof)
        result = wait(lambda: call("seat.poll", role=item["role"], account=item["account"], operation=proof["operation"]),
                      lambda r: r["phase"] != "sending")
        assert result["phase"] == phase, result
        call("seat.changeStart", **proof, reject=True)

    item = request(mine, "edit", "八点半开门")
    preview = call("seat.changePrepare", **item)
    assert (preview["jid"], preview["phone"], preview["text"], preview["body"]) == (FIRST, SELF, "八点半开门", "九点开门")
    for patch_ in ({"confirm": False}, {"text": "九点半开门"}, {"operation": "0"*32}, {"change": "react"}):
        call("seat.changeStart", **(item | dict(operation=preview["operation"], confirm=True) | patch_), reject=True)
        preview = call("seat.changePrepare", **item)
    assert not device.commands("group-change")
    start(item)
    sent, = device.commands("group-change")
    assert (sent["change"], sent["text"], sent["outgoing"], sent["sender"], sent["jid"]) == ("edit", "八点半开门", True, "", FIRST)
    edited = shown("八点半开门")
    assert edited["change"] == "edit" and edited["outgoing"] and "九点开门" not in messages()
    start(request(asked, "react", "👍"))
    sent = device.commands("group-change")[-1]
    assert (sent["originalId"], sent["outgoing"], sent["sender"], sent["text"]) == ("ASK", False, ASKER, "👍")
    shown("明天几点开门？", sets(("S", "👍"), (ASKER, "🙏")))
    start(request(asked, "react", ""))
    shown("明天几点开门？", sets((ASKER, "🙏")))
    # A pin for the whole group: one of the phone's lengths, for anyone's message, in this group only.
    shared = lambda target=room: [(p["text"], p["mine"]) for p in call("assistant.room", **target)["pins"] if p["shared"]]
    assert asked["canPin"] and not gone["canPin"]
    for bad in (request(asked, "pin", ""), request(asked, "pin", "60"), request(asked, "pin", "0"), request(asked, "unpin"),
                request(asked, "unpin", "86400"), request(gone, "pin", "86400"), request(asked, "pin", "86400", target=other)):
        call("seat.changePrepare", **bad, reject=True)
    start(request(asked, "pin", "86400"))
    sent = device.commands("group-change")[-1]
    assert (sent["change"], sent["originalId"], sent["outgoing"], sent["sender"], sent["text"]) == ("pin", "ASK", False, ASKER, "86400")
    assert shared() == [("明天几点开门？", True)] and not shared(other) and not shared(vip_room)
    call("seat.changePrepare", **request(asked, "pin", "604800"), reject=True)
    # The phone keeps three, and the preview names the one that a further pin replaces.
    pin = lambda key, offset, **extra: device.emit("desktop-pin", jid=FIRST, token=device.watch()[FIRST], id=key, outgoing=False, mine=False,
        identity=JID(ASKER), phone=ASKER, at=int(time()*1000)+offset, seconds=604800, **extra)
    for index, key in enumerate(("B1", "B2")):
        assert call("seat.changePrepare", **request(mine | dict(text="八点半开门"), "pin", "604800"))["replaces"] is None
        pin(key, index)
        wait(shared, lambda found: len(found) == index + 2)
    item = request(mine | dict(text="八点半开门"), "pin", "604800")
    preview = call("seat.changePrepare", **item)
    assert preview["replaces"] == "明天几点开门？"
    # A pin made meanwhile changes what would be replaced, so the preview no longer holds.
    pin("B3", 2)
    wait(shared, lambda found: len(found) == 3 and found[0][0] == "B3")
    count = len(device.commands("group-change"))
    call("seat.changeStart", **item, operation=preview["operation"], confirm=True, reject=True)
    assert len(device.commands("group-change")) == count
    start(item)
    assert shared()[0] == ("八点半开门", True) and len(shared()) == 3
    start(request(mine | dict(text="八点半开门"), "unpin"))
    assert ("八点半开门", True) not in shared()
    # In a locked group only an admin may pin. The device refuses before anything is sent.
    (device.run / "locked").touch()
    proof = request(asked, "pin", "86400")
    proof |= dict(operation=call("seat.changePrepare", **proof)["operation"], confirm=True)
    call("seat.changeStart", **proof)
    result = wait(lambda: call("seat.poll", role="support", account="S", operation=proof["operation"]), lambda r: r["phase"] != "sending")
    assert result["phase"] == "failed" and "管理员" in result["error"], result
    (device.run / "locked").unlink()

    # An unconfirmed or refused change leaves the message alone and blocks nothing.
    start(request(edited, "edit", "interrupt"), "unknown")
    start(request(edited, "edit", "refuse"), "failed")
    assert shown("八点半开门")["canEdit"]
    start(request(edited, "revoke"))
    rows = call("assistant.room", **room)["messages"]
    assert sorted(m["outgoing"] for m in rows if m["change"] == "revoke") == [False, True]
    assert not vip.commands("group-change") and not device.commands("group-read")
    # A prepared change dies with its grant.
    item = request(asked, "react", "👍")
    operation = call("seat.changePrepare", **item)["operation"]
    call("seat.unwatch", **room)
    call("seat.changeStart", **item, operation=operation, confirm=True, reject=True)
    call("device.autoResume", **{k: room[k] for k in ("account", "role", "generation", "ticket")},
         enabled=True, confirm=True)
    watch(call, {k: room[k] for k in ("account", "role", "ticket")}, FIRST, room["id"])


def ui(home, binary, env):
    device = Fixture(binary.parent / "Device").profile(SELF)
    command = ["dotnet", str(binary), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], env=env, cwd=home, text=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(offline=True, viewport={"width": 1440, "height": 900})
        html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
        with patch.object(desktop, "html", html):
            page, process, errors = desktop.connect(context, home, secure=True, test_command=[*command, "pipe"])
        page.set_default_timeout(20000)
        expect.set_options(timeout=12000)
        thread = page.locator(".direct-thread")
        modal = page.locator("dialog[open]").last
        bubble = lambda text: thread.locator(".message").filter(has_text=text)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        sent = lambda: device.commands("group-change")
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            device.incoming(FIRST, "周六营业吗？", id="SAT")
            device.incoming(FIRST, "营业到五点", id="MINE", outgoing=True, author="我")
            page.locator(".unified-list .live-row").filter(has_text="营业到五点").click()
            question, answer = bubble("周六营业吗？"), bubble("营业到五点")
            expect(question).to_be_visible()
            # Nothing can be changed before this group's grant.
            question.hover()
            expect(button("回应", question)).to_have_count(0)
            button("开启本群回复").click()
            button("允许本次连接回复此群", modal).click()
            expect(thread.get_by_label("回复草稿", exact=True)).to_be_editable()

            change(device, FIRST, "SAT", "react", emoji="🙏")
            change(device, FIRST, "SAT", "react", OTHER, emoji="👍")
            expect(question.locator(".chat-react")).to_have_count(2)
            question.hover()
            expect(button("编辑消息", question)).to_have_count(0)
            expect(button("撤回消息", question)).to_have_count(0)
            button("回应", question).click()
            question.get_by_role("group", name="选择回应").get_by_role("button", name="回应 赞", exact=True).click()
            for label in (SELF, FIRST, TITLE, "周六营业吗？", "全群可见"):
                expect(modal).to_contain_text(label)
            assert not sent()
            if shots:
                page.screenshot(path=shots / "group-react-confirm.png")
            button("确认回应", modal).click()
            expect(modal).to_have_count(0)
            expect(question.locator(".chat-react.mine")).to_have_text("👍 2")
            expect(question.locator(".chat-react.mine")).to_have_attribute("aria-label", "👍 2 人回应：我、" + OTHER)
            assert sent()[-1]["text"] == "👍" and sent()[-1]["sender"] == ASKER

            answer.hover()
            button("编辑消息", answer).click()
            text = modal.get_by_label("修改后的消息")
            expect(text).to_have_value("营业到五点")
            expect(button("核对修改", modal)).to_be_disabled()
            text.fill("营业到六点")
            button("核对修改", modal).click()
            expect(modal).to_contain_text("营业到五点")
            expect(modal).to_contain_text("营业到六点")
            button("返回修改", modal).click()
            expect(text).to_have_value("营业到六点")
            button("核对修改", modal).click()
            button("确认编辑", modal).click()
            expect(modal).to_have_count(0)
            answer = bubble("营业到六点")
            expect(answer.locator("time")).to_contain_text("已编辑")
            expect(bubble("营业到五点")).to_have_count(0)
            if shots:
                answer.hover()
                page.screenshot(path=shots / "group-changes.png")
                page.evaluate("document.querySelector('.shell').classList.add('dark')")
                page.screenshot(path=shots / "group-changes-dark.png", animations="disabled")
                page.evaluate("document.querySelector('.shell').classList.remove('dark')")

            # Everyone in the group would see this pin, so it has its own button and its own confirmation.
            banner = thread.get_by_role("region", name="置顶消息", exact=True)
            count = len(sent())
            question.hover()
            button("为全群置顶", question).click()
            length = modal.get_by_role("group", name="置顶时长")
            expect(length.get_by_label("7 天")).to_be_checked()
            for label in (SELF, FIRST, TITLE, "周六营业吗？", "全群成员都会看到这条置顶"):
                expect(modal).to_contain_text(label)
            length.get_by_label("24 小时").check()
            length.get_by_label("30 天").check()
            expect(button("确认为全群置顶", modal)).to_be_enabled()
            assert len(sent()) == count
            if shots:
                page.screenshot(path=shots / "group-pin-confirm.png")
            button("确认为全群置顶", modal).click()
            expect(modal).to_have_count(0)
            assert (sent()[-1]["change"], sent()[-1]["text"]) == ("pin", "2592000") and len(sent()) == count + 1
            expect(banner).to_contain_text("周六营业吗？")
            expect(banner).to_contain_text("我为所有人置顶")
            expect(button("取消当前置顶", banner)).to_have_count(0)
            question.hover()
            if shots:
                page.screenshot(path=shots / "group-pinned.png")
            button("为全群取消置顶", question).click()
            expect(modal).to_contain_text("将为全群取消这条置顶")
            button("确认为全群取消置顶", modal).click()
            expect(modal).to_have_count(0)
            expect(question.get_by_role("img", name="已为所有人置顶", exact=True)).to_have_count(0)
            assert sent()[-1]["change"] == "unpin" and len(sent()) == count + 2
            (device.run / "locked").touch()
            question.hover()
            button("为全群置顶", question).click()
            button("确认为全群置顶", modal).click()
            expect(modal.get_by_role("alert")).to_contain_text("只允许管理员")
            button("返回会话", modal).click()
            (device.run / "locked").unlink()

            # An unconfirmed result stays in view and is never repeated on its own.
            button("编辑消息", answer).click()
            text.fill("interrupt")
            button("核对修改", modal).click()
            button("确认编辑", modal).click()
            expect(modal.get_by_role("alert")).to_contain_text("请先在手机核对")
            button("返回会话", modal).click()
            expect(answer).to_be_visible()
            count = len(sent())
            answer.hover()
            button("撤回消息", answer).click()
            expect(modal).to_contain_text("撤回后无法恢复")
            button("取消", modal).click()
            assert len(sent()) == count
            answer.hover()
            button("撤回消息", answer).click()
            button("确认撤回", modal).click()
            expect(modal).to_have_count(0)
            expect(answer).to_have_count(0)
            expect(thread.locator(".message.outgoing").last.locator(".revoked-note")).to_be_visible()
            assert sent()[-1]["change"] == "revoke" and len(sent()) == count + 1
            change(device, FIRST, "SAT", "revoke")
            expect(question).to_have_count(0)
            if shots:
                page.screenshot(path=shots / "group-revoked.png")
            assert not device.commands("group-send") and not errors, errors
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
    print("PASS group reactions, edits and recalls: authorship, admins, replays, grants, previews and results")
