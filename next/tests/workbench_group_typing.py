"""Who is writing in the one open group. Two synthetic direct seats, same-name groups and disposable data."""
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import sleep
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD
from device_direct import until
from direct_groups import FAKE, Fixture, bind, open_seat
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, wait, watch
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
NAMED, PLAIN, SECRET = "+12025550133", "+12025550134", "+12025550136"
SWITCH = "显示对方在线状态"


def asked(device):
    return device.commands("group-presence")


def started(device, before=0):
    return until(lambda: next((q for q in asked(device)[before:] if q["watch"]), None))


def stopped(device, request):
    return until(lambda: next((q for q in asked(device) if not q["watch"] and q["request"] == request["request"]), None))


def tell(device, view, member, state="composing", identity=None, **extra):
    fields = {k: view[k] for k in ("request", "jid", "token")}
    device.emit("group-presence", **(fields | dict(result="ok", phone=member, typing=state,
                                                   identity=member[1:] + "@s.whatsapp.net" if identity is None else identity) | extra))


def verify(call, runtime):
    rooms = {}
    for code, role, phone in [("S", "support", SELF), ("V", "vip", VIP)]:
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone)
        room, other = watch(call, seat, FIRST), watch(call, seat, SECOND)
        row = call("device.poll", **seat)
        identity = dict(generation=row["generation"], approval=row["approval"], title=TITLE, expectedSender=phone)
        rooms[role] = device, dict(room, **identity), dict(other, **identity), seat
    device, room, other, seat = rooms["support"]
    vip, vip_room, _, _ = rooms["vip"]
    call("customers.save", phone=NAMED, name="王经理")
    call("maintenance.exclude", phone=SECRET)
    people = call("registry.list")["total"]

    def look(target=room, **changes):
        return call("workbench.presence", **(target | changes))

    def refused(target=room, **changes):
        call("workbench.presence", **(target | changes), reject=True)

    def seen(expected, target=room):
        return wait(lambda: look(target), lambda r: [p["name"] or p["phone"] for p in r["people"]] == expected)

    # Off by default. Receiving the group is enough afterwards, sending is not needed.
    refused()
    assert not asked(device)
    settings = call("workbench.preferences")
    assert settings["presence"] is False
    call("workbench.preferences", field="presence", enabled=True, revision=settings["revision"], confirm=True)
    assert look() | dict(request="") == dict(request="", state="", total=0, people=[])
    first = started(device)
    assert first["jid"] == FIRST and first["token"] == device.watch()[FIRST] and len(first["request"]) == 32
    assert look()["request"] == first["request"] and len(asked(device)) == 1

    tell(device, first, PLAIN)
    tell(device, first, NAMED, "recording")
    tell(device, first, SECRET)
    rows = seen([PLAIN, "王经理"])
    assert rows["total"] == 2 and rows["state"] == "typing" and [p["voice"] for p in rows["people"]] == [False, True]
    # A member without a verified number is counted, never named.
    tell(device, first, "", identity="77@lid")
    assert seen([PLAIN, "王经理", ""])["total"] == 3
    # Foreign, old and damaged packets, and this account itself, change nothing.
    for wrong in (dict(request="0"*32), dict(jid=SECOND), dict(token="0"*32), dict(typing="available"), dict(phone="123"),
                  dict(identity=""), dict(result="other"), dict(phone=SELF), dict(connectionId="old")):
        tell(device, first, "+12025550139", **(dict(identity="88@lid") | wrong))
    tell(device, first, PLAIN, "")
    assert seen(["王经理", ""])["total"] == 2
    # The message ends its author's notice, whichever identity it names. Another group's message does not.
    device.incoming(SECOND, "别的群", author=NAMED[1:] + "@s.whatsapp.net")
    device.incoming(FIRST, "说完了", author="77@lid")
    seen(["王经理"])
    device.incoming(FIRST, "我也说完了", author=NAMED[1:] + "@s.whatsapp.net")
    seen([])
    # A damaged flag is counted by the receiver, not lost on the way.
    invalid = call("device.poll", **seat)["invalid"]
    device.incoming(FIRST, "损坏的标志", notify="false")
    wait(lambda: call("device.poll", **seat), lambda r: r["invalid"] == invalid + 1)
    tell(device, first, "", result="unnamed")
    assert wait(look, lambda r: r["state"])["state"] == "unnamed"
    tell(device, first, NAMED)
    seen(["王经理"])

    # Any wrong identity is refused and ends the current view.
    refused(role="vip")
    stopped(device, first)
    for wrong in (dict(role="assistant"), dict(account="V"), dict(ticket="stale"), dict(ticket=vip_room["ticket"]), dict(generation=999),
                  dict(approval=-1), dict(expectedSender=VIP), dict(id=other["id"]), dict(jid=SECOND), dict(title="错群")):
        refused(**wrong)
    assert len([q for q in asked(device) if q["watch"]]) == 1

    # One conversation at a time, also between accounts. News of the former one is dropped.
    second = look(other)
    started(device, 2)
    look(vip_room)
    stopped(device, second)
    request = started(vip)
    tell(vip, request, NAMED)
    assert seen(["王经理"], vip_room)["total"] == 1
    look()
    stopped(vip, request)
    tell(vip, request, PLAIN)
    assert seen([])["total"] == 0
    call("workbench.presence", request=look()["request"], cancel=True)

    # Leaving the group, a new connection and switching off each end it.
    current = look(other)
    until(lambda: any(q["request"] == current["request"] for q in asked(device)))
    call("seat.unwatch", **other)
    refused(other)
    look()
    device.emit("online")
    row = wait(lambda: call("device.poll", ticket=seat["ticket"]), lambda r: r["approval"] != room["approval"] and r["catalogReady"])
    refused()
    renewed = room | dict(approval=row["approval"])
    last = look(renewed)
    settings = call("workbench.preferences")
    call("workbench.preferences", field="presence", enabled=False, revision=settings["revision"], confirm=True)
    stopped(device, last)
    refused(renewed)
    assert call("registry.list")["total"] == people
    assert not device.commands("group-send") and not device.commands("group-read")
    for d, code, role, r in ((device, "S", "support", row), (vip, "V", "vip", None)):
        r = r or call("device.poll", **rooms["vip"][3])
        call("device.autoResume", ticket=r["ticket"], generation=r["generation"], account=code, role=role, enabled=role == "support", confirm=True)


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
        typing = thread.locator(".chat-bar .chat-presence")
        rows = page.locator(".unified-list .live-row")
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def switch(on):
            button("消息设置").click()
            toggle = modal.get_by_role("switch", name=SWITCH)
            toggle.click()
            expect(toggle).to_be_checked(checked=on)
            expect(toggle).to_be_enabled()
            page.keyboard.press("Escape")
            expect(modal).not_to_be_visible()

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            device.incoming(FIRST, "周日休息吗", author=PLAIN[1:] + "@s.whatsapp.net")
            rows.filter(has_text="周日休息吗").click()
            expect(thread.locator(".message").filter(has_text="周日休息吗")).to_be_visible()
            sleep(1.5)
            assert not asked(device)
            switch(True)
            first = started(device)
            assert first["jid"] == FIRST
            expect(typing).to_have_count(0)
            height = thread.locator(".chat-bar").bounding_box()["height"]
            tell(device, first, NAMED)
            expect(typing).to_have_text("王经理 正在输入…")
            tell(device, first, PLAIN)
            expect(typing).to_have_text("王经理、" + PLAIN + " 正在输入…")
            shot("group-typing")
            # The line stays inside the header and never covers or moves the conversation.
            box, bar = typing.bounding_box(), thread.locator(".chat-bar").bounding_box()
            assert bar["height"] == height and box["y"] >= bar["y"] and box["y"] + box["height"] <= bar["y"] + bar["height"], (box, bar, height)
            assert typing.evaluate("el => el.scrollWidth <= el.clientWidth")
            # A narrow window shortens the line and keeps every button of the header.
            page.set_viewport_size({"width": 760, "height": 700})
            expect(button("查找当前会话", thread)).to_be_in_viewport(ratio=1)
            assert thread.locator(".chat-bar").evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("group-typing-narrow")
            page.set_viewport_size({"width": 1440, "height": 900})
            tell(device, first, "", identity="77@lid")
            expect(typing).to_have_text("3 位成员正在输入…")
            tell(device, first, "", "", identity="77@lid")
            tell(device, first, PLAIN, "")
            tell(device, first, NAMED, "recording")
            expect(typing).to_have_text("王经理 正在录音…")
            device.incoming(FIRST, "好的")
            expect(typing).to_have_count(0)
            # Without a fresh signal the notice goes away by itself.
            tell(device, first, PLAIN)
            expect(typing).to_have_text(PLAIN + " 正在输入…")
            expect(typing).to_have_count(0, timeout=32000)
            page.evaluate("document.hasFocus=()=>false;window.dispatchEvent(new Event('blur'))")
            stopped(device, first)
            before = len(asked(device))
            page.evaluate("document.hasFocus=()=>true;window.dispatchEvent(new Event('focus'))")
            second = started(device, before)
            switch(False)
            stopped(device, second)
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors, asked(device)[-4:])
            shot("group-typing-error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group typing: opt-in, one watched group in front, verified names only, ended by message, expiry, leave and reconnect")
