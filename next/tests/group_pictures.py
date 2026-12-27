"""Synthetic group portraits. No network images, shared group IDs, or real accounts."""
from shutil import which
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

from capture import workspace, PASSWORD
from desktop import connect
from device import solid_png
from device_direct import temporary_device, until
from direct_groups import FAKE, Fixture, bind, open_seat
from group_sync import PIXEL, GRANT, SELF as MONITOR, wait_background
from seat_online import FIRST, SECOND, SELF, VIP, watch, wait

BLUE = "data:image/png;base64," + solid_png()


def key(call, room):
    return call("assistant.room", **room).get("picture")


def photo(call, picture):
    return call("assistant.groupPicture", picture=picture)["photo"]


def picture(dev, image, jid=FIRST, token=None):
    current = until(lambda: dev.watch().get(jid))
    assert dev.commands("watch-groups")[-1]["pictures"]
    dev.emit("group-picture", jid=jid, token=token or current, data=image.split(",")[-1])


def seed(call, runtime):
    for code, role, phone, img in (("S", "support", SELF, BLUE), ("V", "vip", VIP, PIXEL)):
        bind(call, code, role)
        device = Fixture(runtime)
        seat = open_seat(call, device, code, role, phone)
        first = watch(call, seat, FIRST)
        second = watch(call, seat, SECOND)
        until(lambda: SECOND in device.watch())
        assert not key(call, first) and not key(call, second)
        picture(device, img)
        tag = until(lambda: key(call, first))
        assert photo(call, tag) == img
        picture(device, BLUE, SECOND)
        old = until(lambda: key(call, second))
        assert tag != old
        picture(device, "", SECOND)
        wait(lambda: key(call, second), lambda value: not value)
        assert not photo(call, old)
        token = device.watch()[FIRST]
        call("seat.unwatch", **first)
        assert not key(call, first) and not photo(call, tag)
        watch(call, seat, FIRST, first["id"])
        until(lambda: device.watch().get(FIRST) not in (None, token))
        picture(device, BLUE, token=token)
        picture(device, "https://invalid.example/portrait")
        device.incoming(FIRST, "收到消息", mentionsMe=True)
        wait(lambda: call("assistant.room", **first), lambda result: result["unread"] == 1)
        assert not key(call, first)
        picture(device, img)
        current = until(lambda: key(call, first))
        assert photo(call, current) == img and current != tag
        task, = call("assistant.groupReplies", role=role)["rows"]
        assert task["picture"] == current
        call("device.stop", **seat)

    bind(call, "", "monitor")
    dev = Fixture(runtime).profile(MONITOR)
    ticket = call("groupSync.probe", **GRANT, transport="device", me=MONITOR, consent=True)["ticket"]
    wait(lambda: call("groupSync.poll", ticket=ticket), lambda state: state["phase"] == "ready")
    call("groupSync.start", ticket=ticket, phone=MONITOR, confirm=True, events=True, confirmEvents=True,
         background=True, interval=15, confirmBackground=True)
    wait_background(call, lambda state: state["rows"] and state["rows"][0]["eventStatus"] == "live")
    picture(dev, BLUE)
    rows = wait(lambda: call("groups.directory")["rows"], lambda rows: any(r.get("picture") for r in rows))
    target, = [r for r in rows if r["externalId"] == FIRST]
    assert photo(call, target["picture"]) == BLUE
    assert not next(r for r in rows if r["externalId"] == SECOND).get("picture")
    call("groupSync.stop", ticket=ticket)
    return call("chat.unread")


def check(home, runtime, context):
    with workspace(home, create=True) as call:
        unread = seed(call, runtime)
    page, proc, errors = connect(context, home)
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator(".page-switch select").select_option("chat")
        page.locator(".live-mode").get_by_text("四栏总览", exact=True).click()
        for role, img in (("support", BLUE), ("vip", PIXEL)):
            col = page.locator(".live-column[data-role=" + role + "]")
            expect(col.locator(".group-picture img")).to_have_attribute("src", img)
            expect(col.locator(".group-picture svg")).to_have_count(1)
        page.locator(".live-waiting").click()
        expect(page.locator(".live-column[data-role=vip] .group-picture img")).to_have_attribute("src", PIXEL)
        page.locator(".live-column[data-role=support] .live-row").click()
        expect(page.locator(".chat-seats .chat-bar .group-picture img")).to_have_attribute("src", BLUE)
        page.locator("nav [data-page=groups]").click()
        expect(page.locator(".grp-links .group-picture img")).to_have_attribute("src", BLUE)
        assert not errors, errors
    finally:
        context.close()
        proc.stdin.close()
        proc.wait(timeout=15)
    with workspace(home) as call:
        assert call("chat.unread") == unread
        task, = call("assistant.groupReplies", role="support")["rows"]
        call("maintenance.account", operation="revoke", code="S", role="support", revision=1, confirm=True)
        assert not photo(call, task["picture"])
        vip, = call("assistant.groupReplies", role="vip")["rows"]
        assert photo(call, vip["picture"]) == PIXEL


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with temporary_device(FAKE) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(home, runtime, browser.new_context(offline=True, viewport={"width": 1440, "height": 900}))
        browser.close()
    print("PASS local monitor, support and VIP group portraits, revocation, restart and row isolation")
