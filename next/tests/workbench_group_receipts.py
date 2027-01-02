"""Who received and read our own group message. Synthetic direct seats and disposable data.

Only receipts that arrive are listed. Everyone else stays unknown, and no receipt creates a customer.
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
NAMED, PLAIN, LATER, SECRET = "+12025550133", "+12025550134", "+12025550135", "+12025550136"


def receipt(device, key, phone, read=False, jid=FIRST, **extra):
    fields = dict(jid=jid, token=until(lambda: device.watch().get(jid)), id=key, identity=phone[1:] + "@s.whatsapp.net",
                  phone=phone, read=read, at=int(time()))
    device.emit("group-receipt", **(fields | extra))


def verify(call, runtime):
    rooms = {}
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone, send=True)
        room, other = watch(call, seat, FIRST), watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        rooms[role] = device, dict(room, **identity), dict(other, **identity), seat
    device, room, other, seat = rooms["support"]
    vip, vip_room, _, _ = rooms["vip"]
    now = int(time())
    call("customers.save", phone=NAMED, name="王经理")
    call("maintenance.exclude", phone=SECRET)
    people = call("registry.list")["total"]

    def shown(text, target=room):
        return wait(lambda: {m["text"]: m for m in call("assistant.room", **target)["messages"]}, lambda rows: text in rows)[text]

    def details(message, target=room, **extra):
        return call("assistant.room", **(target | dict(op="receipts", messageId=message["id"]) | extra))

    def who(message, target=room):
        rows = details(message, target)
        return [[p["name"] or p["phone"] for p in rows[k]] for k in ("read", "delivered")]

    def settles(message, expected, target=room):
        return wait(lambda: who(message, target), lambda found: found == expected)

    def barrier(target, jid, key):
        target.incoming(jid, key, id=key)
        shown(key, room if target is device else vip_room)

    call("seat.enableText", **room, confirm=True)
    proof = review(call, draft(call, room, "明天十点开会"))
    call("seat.send", **proof)
    wait(lambda: call("seat.poll", **proof), lambda r: r["phase"] == "sent")
    sent = device.commands("group-send")[0]["id"]
    message = shown("明天十点开会")
    assert message["canInspect"] and who(message) == [[], []]

    # Each member moves from delivered to read. A late or repeated delivery never takes that back.
    receipt(device, sent, NAMED, at=now-30)
    receipt(device, sent, PLAIN, at=now-20)
    settles(message, [[], ["王经理", PLAIN]])
    receipt(device, sent, PLAIN, read=True, at=now-10)
    settles(message, [[PLAIN], ["王经理"]])
    receipt(device, sent, PLAIN, read=True, at=now-5)
    receipt(device, sent, PLAIN, at=now-25)
    row = wait(lambda: details(message)["read"][0], lambda p: p["delivered"])
    first = row["read"]
    receipt(device, sent, NAMED, read=True, at=now-1)
    settles(message, [[PLAIN, "王经理"], []])
    assert details(message)["read"][0]["read"] == first and details(message)["read"][1]["customer"]

    # A number found later replaces its opaque address instead of adding a second member.
    receipt(device, sent, "", identity="900@lid", at=now-9)
    settles(message, [[PLAIN, "王经理"], [""]])
    receipt(device, sent, LATER, read=True, identity="900:4@lid", at=now)
    settles(message, [[PLAIN, "王经理", LATER], []])
    assert details(message)["read"][2]["delivered"]

    # Nothing else is listed: an excluded number, ourselves, a stale grant, damage or another account.
    for bad in (dict(phone=SECRET), dict(phone=SELF), dict(phone="+12025550140", token="0"*32), dict(phone="+12025550141", jid=SECOND),
                dict(phone="+12025550142", connectionId="old"), dict(phone="+12025550143", read="yes"), dict(phone="+12025550144", at=5),
                dict(phone="+12025550145", at=None), dict(phone="+12025550146", identity="x"), dict(phone="+12025550147", key="a b"),
                dict(phone="+12025550148", identity="12025550149@s.whatsapp.net"), dict(phone="bad", identity="901@lid")):
        receipt(device, bad.pop("key", sent), **(dict(read=True) | bad))
    barrier(device, FIRST, "R1")
    receipt(vip, sent, PLAIN, read=True)
    barrier(vip, FIRST, "R2")
    assert who(message) == [[PLAIN, "王经理", LATER], []]
    call("maintenance.exclude", phone=LATER)
    assert who(message) == [[PLAIN, "王经理"], []]
    call("maintenance.exclude", phone=LATER, remove=True)

    # Receipts can overtake the message itself. They wait for it, and not for an incoming one.
    receipt(device, "ECHO", PLAIN, read=True)
    receipt(device, "THEIRS", NAMED, read=True)
    barrier(device, FIRST, "R3")
    device.incoming(FIRST, "手机发出", id="ECHO", outgoing=True, author=SELF[1:] + "@s.whatsapp.net")
    echo = shown("手机发出")
    settles(echo, [[PLAIN], []])
    device.incoming(FIRST, "成员发言", id="THEIRS")
    theirs = shown("成员发言")
    assert not theirs["canInspect"]

    # Only our own visible message in this very conversation has details.
    details(theirs, reject=True)
    details(message, other, reject=True)
    details(message, vip_room, id=room["id"], reject=True)

    # After the group is selected again, a receipt needs the new grant.
    old = device.watch()[FIRST]
    call("seat.unwatch", **room)
    watch(call, seat, FIRST, room["id"])
    until(lambda: device.watch().get(FIRST) not in (None, old))
    receipt(device, "ECHO", NAMED, read=True, token=old)
    receipt(device, "ECHO", LATER)
    settles(echo, [[PLAIN], [LATER]])

    device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id="ECHO", author=SELF[1:] + "@s.whatsapp.net",
                outgoing=True, change="revoke", at=int(time()))
    wait(lambda: [m for m in call("assistant.room", **room)["messages"] if m["id"] == echo["id"]][0], lambda m: not m["canInspect"])
    details(echo, reject=True)
    assert call("registry.list")["total"] == people
    assert len(device.commands("group-send")) == 1
    for code, role in ("S", "support"), ("V", "vip"):
        row = call("device.poll", **rooms[role][3])
        call("device.autoResume", ticket=row["ticket"], generation=row["generation"], account=code, role=role, enabled=role == "support", confirm=True)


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
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        group = lambda name: modal.get_by_role("region", name=name, exact=True)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            device.incoming(FIRST, "收到请回复", id="UI", outgoing=True, author=SELF[1:] + "@s.whatsapp.net")
            device.incoming(FIRST, "好的", id="ANSWER")
            page.locator(".unified-list .live-row").filter(has_text="好的").click()
            own = thread.locator(".message").filter(has_text="收到请回复")
            answer = thread.locator(".message").filter(has_text="好的")
            expect(answer).to_be_visible()
            answer.hover()
            expect(button("消息详情", answer)).to_have_count(0)
            own.hover()
            button("消息详情", own).click()
            expect(modal).to_contain_text("收到请回复")
            expect(group("已读")).to_contain_text("还没有收到已读回执")
            expect(modal).to_contain_text("无回执")
            expect(modal).to_contain_text("其他成员状态未知，不代表未收到或未读。")
            # The open window follows new receipts by itself.
            receipt(device, "UI", NAMED)
            receipt(device, "UI", PLAIN, read=True)
            receipt(device, "UI", "", identity="77@lid")
            expect(group("已读").locator("li")).to_have_count(1)
            expect(group("已读").locator("li")).to_contain_text(PLAIN)
            expect(group("已送达").locator("li")).to_have_count(2)
            expect(group("已送达")).to_contain_text("王经理")
            expect(group("已送达")).to_contain_text("未核实成员")
            expect(modal).not_to_contain_text("77@lid")
            expect(modal).not_to_contain_text("无回执")
            shot("receipts")
            page.set_viewport_size({"width": 760, "height": 620})
            assert modal.evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("receipts-narrow")
            page.set_viewport_size({"width": 1440, "height": 900})
            device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id="UI", author=SELF[1:] + "@s.whatsapp.net",
                        outgoing=True, change="revoke", at=int(time()))
            expect(modal.get_by_role("alert")).to_contain_text("原消息已变化")
            expect(group("已读")).to_have_count(0)
            page.keyboard.press("Escape")
            expect(modal).to_have_count(0)
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("receipts-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group receipts: named members, order, early and late arrival, exclusions, isolation, regrant, recall and details window")
