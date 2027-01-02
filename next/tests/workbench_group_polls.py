"""Poll results in group chats. Synthetic direct seats and disposable data.

Only votes that arrive are counted. Everyone else stays unknown, and no vote creates a customer.
"""
from base64 import b64encode
import json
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
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, wait, watch
from workbench_media_core import run_fixture
from workbench_private_polls import NAME, OPTIONS, SECRET, card, digest, seal, tally

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
NAMED, PLAIN, LATER, HIDDEN = "+12025550133", "+12025550134", "+12025550135", "+12025550136"
BODY = "[投票，请在手机上查看]"
address = lambda phone: phone[1:] + "@s.whatsapp.net"


def vote(device, key, phone, names, at, jid=FIRST, creator=address(NAMED), **extra):
    """A vote of a member, or of this account for phone=SELF."""
    voter = extra.pop("voter", None) or address(phone)
    fields = dict(jid=jid, token=until(lambda: device.watch().get(jid)), id=key, outgoing=False, mine=phone == SELF, at=at,
                  voters=["5@lid", voter], creators=[creator, "6@lid"])
    if phone != SELF:
        fields |= dict(identity=voter, phone=phone)
    device.emit("desktop-vote", **(fields | seal(key, creator, voter, names) | extra))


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
    now = int(time() * 1000)
    call("customers.save", phone=NAMED, name="王经理")
    call("maintenance.exclude", phone=HIDDEN)
    people = call("registry.list")["total"]
    messages = lambda target=room: call("assistant.room", **target)["messages"]
    found = lambda name=NAME, target=room: next((m for m in messages(target) if m["poll"] and m["poll"]["name"] == name), None)
    result = lambda name=NAME: tally(found(name)["poll"])
    settles = lambda expected, name=NAME: wait(lambda: result(name), lambda value: value == expected)
    details = lambda message, target=room, **extra: call("assistant.room", **(target | dict(op="poll", messageId=message["id"]) | extra))

    def who(name=NAME):
        return [["我" if p["me"] else p["name"] or p["phone"] for p in o["voters"]] for o in details(found(name))["options"]]

    def barrier(target, key):
        target.incoming(FIRST, key, id=key)
        place = room if target is device else vip_room
        wait(lambda: messages(place), lambda rows: any(m["text"] == key for m in rows))

    # A vote can overtake its poll, and the text of the message stays the earlier notice.
    vote(device, "P1", PLAIN, ["山上"], now)
    device.incoming(FIRST, BODY, id="P1", poll=card())
    message = wait(found, bool)
    assert message["text"] == BODY and message["privacyNotice"] and not message["canQuote"] and not message["canForward"]
    settles((1, [(0, False), (1, False), (0, False)]))
    assert b64encode(SECRET).decode() not in json.dumps([messages(), details(message)])

    # One latest vote per person. Names are read for the details only.
    vote(device, "P1", NAMED, ["山上"], now + 10)
    vote(device, "P1", SELF, ["海边"], now + 20)
    settles((3, [(1, True), (2, False), (0, False)]))
    assert who() == [["我"], [PLAIN, "王经理"], []]
    assert all(o["voters"] is None for o in found()["poll"]["options"])
    vote(device, "P1", PLAIN, ["不去"], now + 30)
    vote(device, "P1", PLAIN, ["海边"], now + 25)
    settles((3, [(1, True), (1, False), (1, False)]))
    vote(device, "P1", PLAIN, [], now + 40)
    settles((2, [(1, True), (1, False), (0, False)]))

    # A number found later replaces its opaque address instead of adding a second voter.
    vote(device, "P1", "", ["不去"], now + 50, voter="900@lid")
    settles((3, [(1, True), (1, False), (1, False)]))
    assert who()[2] == [""]
    vote(device, "P1", LATER, ["海边"], now + 60, voter="900@lid")
    settles((3, [(2, True), (1, False), (0, False)]))
    assert who()[0] == ["我", LATER]

    # Nothing else counts: an excluded number, a foreign seal, a stale grant, damage or another account.
    extra = "+12025550140"
    for bad in (dict(phone=HIDDEN), dict(creator="777@s.whatsapp.net", creators=["778@lid"]), dict(names=["别处"]), dict(names=["海边", "山上"]),
                dict(token="0" * 32), dict(connectionId="old"), dict(jid=SECOND), dict(at=5), dict(identity="x"), dict(phone=""),
                dict(identity=address(LATER)), dict(mine="yes"), dict(payload="AAAA"), dict(creators=["bad"])):
        bad = dict(phone=extra, names=["海边"], at=now + 70) | bad
        if bad["phone"] == "":
            bad |= dict(voter=address(extra), phone="bad")
        vote(device, "P1", bad.pop("phone"), bad.pop("names"), bad.pop("at"), **bad)
    barrier(device, "R1")
    vote(vip, "P1", PLAIN, ["海边"], now + 80)
    barrier(vip, "R2")
    assert result() == (3, [(2, True), (1, False), (0, False)]) and not found(target=vip_room)
    call("maintenance.exclude", phone=LATER)
    assert result() == (2, [(1, True), (1, False), (0, False)]) and who()[0] == ["我"]
    call("maintenance.exclude", phone=LATER, remove=True)

    # Our own poll, several choices and the votes that the phone had already opened.
    device.incoming(FIRST, BODY, id="P2", outgoing=True, author=address(SELF), poll=card("带什么", ["水", "伞"], 0))
    wait(lambda: found("带什么"), bool)
    vote(device, "P2", PLAIN, ["伞", "水"], now, creator=address(SELF), outgoing=True)
    device.emit("desktop-vote", jid=FIRST, token=device.watch()[FIRST], id="P2", outgoing=True, mine=False, at=now + 1,
                identity=address(NAMED), phone=NAMED, chosen=[digest("伞")])
    settles((2, [(1, False), (2, False)]), "带什么")

    # Details belong to a visible poll in this very conversation.
    plain = next(m for m in messages() if m["text"] == "R1")
    details(plain, reject=True)
    details(message, other, reject=True)
    details(message, vip_room, id=room["id"], reject=True)

    # A recall removes the question, the choices and the votes. A late vote brings nothing back.
    device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id="P1", author=address(NAMED), outgoing=False,
                change="revoke", at=int(time()))
    wait(found, lambda m: not m)
    vote(device, "P1", PLAIN, ["海边"], now + 90)
    device.incoming(FIRST, BODY, id="P1", poll=card())
    barrier(device, "R3")
    assert not found()
    details(message, reject=True)

    # After the group is selected again, a vote needs the new grant.
    old = device.watch()[FIRST]
    call("seat.unwatch", **room)
    watch(call, seat, FIRST, room["id"])
    until(lambda: device.watch().get(FIRST) not in (None, old))
    vote(device, "P2", LATER, ["水"], now + 100, creator=address(SELF), outgoing=True, token=old)
    vote(device, "P2", SELF, ["水"], now + 100, creator=address(SELF), outgoing=True)
    settles((3, [(2, True), (2, False)]), "带什么")

    assert call("registry.list")["total"] == people and not device.commands("group-send")
    assert call("maintenance.health")["integrity"]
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
        option = lambda name: modal.get_by_role("region", name=name, exact=True)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            name = "周六团建定在哪里？"
            device.incoming(FIRST, "大家投一下票。", id="BEFORE")
            device.incoming(FIRST, BODY, id="UI", poll=card(name))
            row = page.locator(".unified-list .live-row").first
            expect(row).to_contain_text("投票")
            row.click()
            poll = thread.get_by_role("group", name="投票：" + name, exact=True)
            expect(poll).to_contain_text("本机尚未收到投票")
            expect(button("查看投票", poll)).to_have_count(0)
            expect(poll).not_to_contain_text(BODY)
            at = int(time() * 1000)
            vote(device, "UI", NAMED, ["海边"], at)
            vote(device, "UI", PLAIN, ["海边"], at + 1)
            vote(device, "UI", SELF, ["山上"], at + 2)
            rows = poll.get_by_role("listitem")
            expect(poll).to_contain_text("本机已收到 3 人的投票")
            expect(rows.nth(0).get_by_label("2 票")).to_be_visible()
            expect(rows.nth(1).get_by_label("1 票")).to_be_visible()
            expect(rows.nth(1).locator("svg")).to_have_count(1)
            expect(rows.nth(0).locator("svg")).to_have_count(0)
            shot("group-poll")
            button("查看投票", poll).click()
            expect(modal).to_contain_text(name)
            expect(option("海边").locator("li")).to_have_count(2)
            expect(option("海边")).to_contain_text("王经理")
            expect(option("山上")).to_contain_text("我")
            expect(option("不去")).to_contain_text("本机尚未收到此选项的投票")
            expect(modal).to_contain_text("其他成员状态未知，不代表未投票。")
            # The open window follows new votes by itself.
            vote(device, "UI", "", ["不去"], at + 3, voter="77@lid")
            expect(option("不去").locator("li")).to_have_count(1)
            expect(option("不去")).to_contain_text("未核实成员")
            expect(modal).not_to_contain_text("77@lid")
            shot("group-poll-voters")
            page.set_viewport_size({"width": 760, "height": 620})
            assert modal.evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("group-poll-narrow")
            page.set_viewport_size({"width": 1440, "height": 900})
            device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id="UI", author=address(NAMED), outgoing=False,
                        change="revoke", at=int(time()))
            expect(modal.get_by_role("alert")).to_contain_text("投票已变化")
            expect(option("海边")).to_have_count(0)
            page.keyboard.press("Escape")
            expect(modal).to_have_count(0)
            expect(poll).to_have_count(0)
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("group-poll-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group polls: sealed votes, order, withdrawal, exclusions, isolation, regrant, recall, bubbles and voters")
