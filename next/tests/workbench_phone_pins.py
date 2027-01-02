"""Messages that somebody pinned for everyone on a phone, in private chats. Synthetic device and disposable data.

The workbench only shows them. It never pins or unpins for the other person.
"""
from pathlib import Path
from shutil import which
import subprocess
import sys
from time import time
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright

import desktop
from capture import PASSWORD, group_chat
from device import CONTACT, OTHER, SELF, grant, poll
from device_direct import until
from device_history import HistoryDevice
from direct_groups import bind
from private_reactions import REACTION_DEVICE
from seat_online import wait
from workbench_media_core import run_fixture

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
WEEK = 7 * 86400
OUTBOUND = ("send", "media-send", "desktop-react", "desktop-change")


def pin(device, key, chat, at, mine=False, seconds=WEEK, **extra):
    fields = dict(phone=chat, id=key, outgoing=False, mine=mine, at=at, seconds=seconds) | extra
    device.emit("desktop-pin", **{name: value for name, value in fields.items() if value is not None})


def verify(call, runtime):
    for code, role in ("A", "assistant"), ("B", "assistant"):
        bind(call, code, role)
    call("assistant.authorize", account="A", role="assistant", archive=True)
    person = group_chat(call, "陈女士", OTHER)
    generation = grant(call, "A")["generation"]
    filed = dict(role="assistant", account="A", phone=OTHER, threadId=person["threadId"], customerId=person["id"], generation=generation)
    unfiled = dict(role="assistant", account="A", phone=CONTACT, waiting=True, generation=generation)
    ticket = None

    def connect():
        nonlocal ticket
        device = HistoryDevice(runtime).profile(SELF)
        ticket = call("device.probe", **grant(call, "A"), scope="all", me=SELF, consent=True)["ticket"]
        assert poll(call, ticket)["phase"] == "ready"
        call("device.start", scope="all", ticket=ticket, confirm=True, background=True, resume=True)
        until(lambda: device.commands("sync-settings"))
        device.emit("archive-ready")
        wait(lambda: call("device.poll", ticket=ticket), lambda r: r["phase"] == "online")
        return device

    def page(target):
        if target.get("waiting"):
            return call("assistant.pending", account="A", phone=target["phone"])
        return call("workspace.thread", **target)

    texts = lambda target: [m.get("text", m.get("body")) for m in page(target).get("messages") or page(target).get("rows")]
    pins = lambda target: [p["text"] for p in page(target)["pins"]]
    settles = lambda target, expected: wait(lambda: pins(target), lambda found: found == expected)

    def barrier(target, key):
        device.private(key, key=target["phone"] + key, phone=target["phone"])
        wait(lambda: texts(target), lambda found: key in found)

    device = connect()
    start = int(time()) - 9000
    now = start * 1000
    for target, prefix in (filed, "F"), (unfiled, "U"):
        phone = target["phone"]
        send = lambda key, *args, **extra: pin(device, prefix + key, phone, *args, **extra)
        # A pin can overtake its message.
        send("0", now + 1000)
        for index, text in enumerate(("周五十点开会", "会议室改到三楼", "请带电脑", "收到")):
            device.private(text, phone=phone, key=prefix + str(index), at=start + index)
        settles(target, ["周五十点开会"])
        top, = page(target)["pins"]
        assert top["shared"] and top["peer"] and not top["mine"] and not top["local"]

        # The latest word on a message counts, by either side. Late packets change nothing.
        send("0", now + 3000, seconds=0, mine=True)
        settles(target, [])
        send("0", now + 2000)
        send("1", now + 4000, mine=True)
        settles(target, ["会议室改到三楼"])
        assert page(target)["pins"][0]["mine"]

        # Three at most, the newest first, as on the phone. An expired pin is not shown.
        send("0", now + 5000)
        send("2", now + 6000, mine=None)
        settles(target, ["请带电脑", "周五十点开会", "会议室改到三楼"])
        assert not page(target)["pins"][0]["mine"] and not page(target)["pins"][0]["peer"]
        send("3", now + 7000)
        settles(target, ["收到", "请带电脑", "周五十点开会"])
        send("3", now + 8000, seconds=60)
        settles(target, ["请带电脑", "周五十点开会", "会议室改到三楼"])

        # History that repeats a pin can add who made it, and never takes the name away.
        send("2", now + 6000)
        wait(lambda: page(target)["pins"][0]["peer"], bool)
        send("2", now + 6000, mine=None)

        # Nothing else counts: another chat, connection or side, a bad time or length.
        good = dict(key="3", at=now + 20000)
        for bad in (dict(connectionId="old"), dict(outgoing=True), dict(phone="+12025550199"), dict(at=5), dict(at=None), dict(mine="yes"),
                    dict(seconds=None), dict(seconds=-1), dict(seconds="60"), dict(seconds=10**9), dict(id=""), dict(outgoing=None),
                    dict(at=int(time() * 1000) + 3 * 86_400_000)):
            fields = good | bad
            send(fields.pop("key"), fields.pop("at"), **fields)
        barrier(target, "甲")
        assert pins(target) == ["请带电脑", "周五十点开会", "会议室改到三楼"] and page(target)["pins"][0]["peer"]

        # A mark of this workspace stands on its own: it follows the shared pins and survives the unpin.
        row = next(m for m in page(target).get("messages") or page(target)["rows"] if m.get("text", m.get("body")) == "收到")
        assert not row["pin"]
        result = call("workbench.mark", **target, op="pin", messageId=row["id"], value=True)
        assert [(p["text"], p["shared"], p["local"]) for p in result["pins"]][-1] == ("收到", False, True) and len(result["pins"]) == 4
        send("3", now + 30000)
        wait(lambda: page(target)["pins"][0], lambda p: p["text"] == "收到" and p["shared"] and p["local"])
        send("3", now + 31000, seconds=0)
        settles(target, ["请带电脑", "周五十点开会", "会议室改到三楼", "收到"])

        # A recalled message leaves the list, and a late pin brings nothing back.
        device.emit("desktop-change", phone=phone, id=prefix + "0", outgoing=False, at=int(time()), change="revoke")
        settles(target, ["请带电脑", "会议室改到三楼", "收到"])
        send("0", now + 40000)
        barrier(target, "乙")
        assert pins(target) == ["请带电脑", "会议室改到三楼", "收到"]

    # Filing the chat keeps both kinds, and the phone can still change its own.
    customer = group_chat(call, "后来建档", CONTACT)
    linked = dict(unfiled, threadId=customer["threadId"], customerId=customer["id"])
    del linked["waiting"]
    assert pins(linked) == ["请带电脑", "会议室改到三楼", "收到"]
    pin(device, "U1", CONTACT, now + 50000, seconds=0)
    settles(linked, ["请带电脑", "收到"])
    assert not [c for c in OUTBOUND if device.commands(c)]
    assert call("maintenance.health")["integrity"] and not call("device.list")["errors"]
    call("desk.save", revision=0, options={"start": "chat"})
    call("device.stop", ticket=ticket)
    assert pins(filed) == ["请带电脑", "会议室改到三楼", "收到"]
    connect()


def ui(home, binary, env):
    device = HistoryDevice(binary.parent / "Device").profile(SELF)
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
        desk = page.locator(".direct-desk")
        thread = desk.locator(".direct-thread")
        banner = thread.get_by_role("region", name="置顶消息", exact=True)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)
        bubble = lambda text: thread.locator("[data-live-id]").filter(has_text=text).last
        now = lambda: int(time() * 1000)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        try:
            page.locator("input[name=password]").fill(PASSWORD)
            # A saved login only resumes while the network is up.
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            expect(desk).to_be_visible()
            for _ in range(300):
                if device.commands("sync-settings"):
                    break
                page.wait_for_timeout(50)
            device.emit("archive-ready")

            # A filed chat: both kinds side by side, and only the own mark has a way to take it off.
            device.private("合同今天寄出", phone=OTHER, key="NEW")
            desk.locator(".live-row").filter(has_text="合同今天寄出").click()
            expect(bubble("合同今天寄出")).to_be_visible()
            expect(banner).to_contain_text("请带电脑")
            expect(banner).to_contain_text("陈女士 在手机上为所有人置顶")
            expect(banner).to_contain_text("1/3")
            expect(button("取消当前置顶", banner)).to_have_count(0)
            expect(bubble("请带电脑").get_by_role("img", name="已在手机置顶", exact=True)).to_be_visible()
            pin(device, "NEW", OTHER, now(), mine=True)
            expect(banner).to_contain_text("我在手机上为所有人置顶")
            expect(banner).to_contain_text("合同今天寄出")
            shot("filed")
            for index in range(2, 5):
                banner.locator(".pinned-open").click()
                expect(banner).to_contain_text(f"{index}/4")
            expect(banner.locator(".pinned-origin")).to_have_count(0)
            expect(banner).to_contain_text("收到")
            button("取消当前置顶", banner).click()
            expect(banner).to_contain_text("1/3")
            pin(device, "NEW", OTHER, now() + 1, seconds=0)
            expect(banner).to_contain_text("1/2")
            expect(bubble("合同今天寄出").get_by_role("img", name="已在手机置顶", exact=True)).to_have_count(0)

            # A chat without a customer, in a narrow window and in the dark.
            device.private("请问报价单在哪里", phone="+12025550177", key="W1")
            desk.locator(".live-row").filter(has_text="请问报价单在哪里").click()
            expect(bubble("请问报价单在哪里")).to_be_visible()
            expect(banner).to_have_count(0)
            pin(device, "W1", "+12025550177", now())
            expect(banner).to_contain_text("在手机上为所有人置顶")
            expect(bubble("请问报价单在哪里").get_by_role("img", name="已在手机置顶", exact=True)).to_be_visible()
            shot("unfiled")
            page.set_viewport_size({"width": 760, "height": 620})
            assert banner.evaluate("el => el.scrollWidth <= el.clientWidth")
            shot("narrow")
            page.set_viewport_size({"width": 1440, "height": 900})
            button("切换至深色").click()
            shot("dark")
            assert not [c for c in OUTBOUND if device.commands(c)]
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1300:], errors)
            shot("error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, REACTION_DEVICE, after=ui)
    print("PASS private pins for everyone: order, limit, expiry, scope, own marks, recall, filing and banner")
