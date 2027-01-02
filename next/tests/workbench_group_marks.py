"""Star and pin on group messages. Synthetic direct seats and disposable data.

Both are marks of this workspace alone. Nothing is sent to the group or to the phone.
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
from seat_online import FIRST, SECOND, SELF, TITLE, VIP, wait, watch
from workbench_media_core import run_fixture
from workbench_private_polls import card

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
NAMED = "+12025550133"
OUTBOUND = ("group-send", "group-change", "desktop-change", "send")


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
    call("customers.save", phone=NAMED, name="王经理")
    page = lambda target=room, **extra: call("assistant.room", **(target | extra))
    rows = lambda target=room, **extra: {m["text"]: m for m in page(target, **extra)["messages"]}
    pins = lambda target=room: [p["text"] for p in page(target)["pins"]]

    def post(text, target=device, jid=FIRST, **extra):
        target.incoming(jid, text, id=extra.pop("id", text), **extra)
        place = vip_room if target is vip else other if jid == SECOND else room
        return wait(lambda: rows(place), lambda found: text in found)[text]

    def mark(message, op, value=True, target=room, **extra):
        return call("assistant.room", **(target | dict(op=op, messageId=message["id"], value=value) | extra))

    one, two, three, four = (post(text) for text in ("周五十点开会", "会议室改到三楼", "请带电脑", "收到"))
    assert one["canMark"] and not one["star"] and not one["pin"] and page()["pins"] == []

    # A repeated click changes nothing, and each mark is independent.
    assert mark(one, "star") | dict(pins=[]) == dict(id=one["id"], star=True, pin=False, pins=[])
    mark(one, "star")
    mark(one, "pin")
    mark(two, "pin")
    assert pins() == ["会议室改到三楼", "周五十点开会"]
    mark(one, "pin")
    assert pins() == ["会议室改到三楼", "周五十点开会"]
    top = page()["pins"][1]
    assert top["name"] == "王经理" and top["sender"] == NAMED and not top["outgoing"]
    assert rows()["周五十点开会"]["star"] and rows()["周五十点开会"]["pin"] and not rows()["会议室改到三楼"]["star"]

    # Three pins at most in one group, as on the phone. Another group has its own.
    mark(three, "pin")
    mark(four, "pin", reject=True)
    mark(one, "pin", False)
    mark(four, "pin")
    assert pins() == ["收到", "请带电脑", "会议室改到三楼"] and rows()["周五十点开会"]["star"]
    mark(post("另一个群", jid=SECOND), "pin", target=other)
    assert pins() == ["收到", "请带电脑", "会议室改到三楼"] and pins(other) == ["另一个群"]

    # Marks belong to a visible message of this very conversation and to the present account binding.
    foreign = post("贵宾消息", vip)
    for bad in (dict(target=other), dict(target=vip_room), dict(target=vip_room, id=room["id"]), dict(generation=room["generation"] + 1),
                dict(generation=None), dict(messageId=foreign["id"]), dict(messageId=0), dict(value="yes"), dict(value=None), dict(role="third"),
                dict(role="monitor")):
        mark(one, "star", **(dict(value=False) | bad), reject=True)
    assert rows()["周五十点开会"]["star"] and not rows(vip_room)["贵宾消息"]["star"]

    # Old marks stay reachable: as categories, and above the conversation.
    for n in range(52):
        device.incoming(FIRST, f"第{n}条", id=f"N{n}")
    wait(rows, lambda found: "第51条" in found)
    assert "周五十点开会" not in rows() and pins() == ["收到", "请带电脑", "会议室改到三楼"]
    starred, pinned = page(kind="star"), page(kind="pin")
    assert [m["text"] for m in starred["messages"]] == ["周五十点开会"] and starred["total"] == 1
    assert [m["text"] for m in pinned["messages"]] == ["会议室改到三楼", "请带电脑", "收到"] and pinned["total"] == 3
    assert not page(kind="star", query="没有")["messages"] and not page(other, kind="star")["messages"]

    # An edit keeps a mark and shows the new text. A recall removes it for good.
    def change(key, kind, **extra):
        device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id=key, author=NAMED[1:] + "@s.whatsapp.net",
                    outgoing=False, change=kind, at=int(time()), **extra)

    change("请带电脑", "edit", body="请带电脑和证件")
    wait(pins, lambda found: found == ["收到", "请带电脑和证件", "会议室改到三楼"])
    change("收到", "revoke")
    wait(pins, lambda found: found == ["请带电脑和证件", "会议室改到三楼"])
    mark(four, "pin", reject=True)
    mark(four, "star", reject=True)
    change("周五十点开会", "revoke")
    wait(lambda: page(kind="star")["messages"], lambda found: not found)

    # What a member or this account pinned for everyone stands before the marks made here.
    def phone_pin(key, at, member=NAMED, seconds=7 * 86400, source=device, **extra):
        who = dict(mine=True) if member == SELF else dict(mine=False, identity=member[1:] + "@s.whatsapp.net", phone=member)
        fields = dict(jid=FIRST, token=until(lambda: source.watch().get(FIRST)), id=key, outgoing=False, at=at, seconds=seconds) | who | extra
        source.emit("desktop-pin", **{name: value for name, value in fields.items() if value is not None})

    now = int(time()) * 1000 - 60_000
    phone_pin("N50", now)
    wait(pins, lambda found: found == ["第50条", "请带电脑和证件", "会议室改到三楼"])
    top = page()["pins"][0]
    assert top["shared"] and top["by"] == "王经理" and not top["mine"] and not top["local"] and not rows()["第50条"]["pin"]
    phone_pin("请带电脑", now + 1000, SELF)
    wait(lambda: page()["pins"][0], lambda p: p["text"] == "请带电脑和证件" and p["mine"] and p["local"])
    # An opaque address has no name yet, and the history can leave it out entirely.
    phone_pin("N49", now + 2000, identity="900@lid", phone="")
    phone_pin("N48", now + 3000, mine=None, identity=None, phone=None)
    wait(pins, lambda found: found == ["第48条", "第49条", "请带电脑和证件", "会议室改到三楼"])
    assert [p["by"] for p in page()["pins"][:2]] == ["", ""]
    for bad in (dict(token="0" * 32), dict(connectionId="old"), dict(jid=SECOND), dict(at=5), dict(seconds=None), dict(mine="yes"), dict(identity="x")):
        phone_pin(**(dict(key="N47", at=now + 9000) | bad))
    phone_pin("贵宾消息", now + 9000)
    post("核对")
    phone_pin("N47", now + 9000, source=vip)
    post("贵宾核对", vip)
    assert pins() == ["第48条", "第49条", "请带电脑和证件", "会议室改到三楼"] and not pins(vip_room)
    change("N48", "revoke")
    phone_pin("N48", now + 20000)
    for key in ("N49", "请带电脑", "N50"):
        phone_pin(key, now + 10000, seconds=0)
        phone_pin(key, now + 5000)
    wait(pins, lambda found: found == ["请带电脑和证件", "会议室改到三楼"])
    post("再核对")
    assert pins() == ["请带电脑和证件", "会议室改到三楼"] and not page()["pins"][0]["shared"]

    # The marks need no connection, and none of them left this computer.
    call("device.stop", ticket=seat["ticket"])
    mark(two, "star")
    assert rows(kind="star")["会议室改到三楼"]["pin"]
    mark(two, "star", False)
    mark(two, "pin", False)
    mark(three, "pin", False)
    assert not pins()
    assert not [c for c in OUTBOUND if device.commands(c) or vip.commands(c)]
    assert call("maintenance.health")["integrity"]
    seat = open_seat(call, device, "S", "support", SELF, send=True)
    watch(call, seat, FIRST, room["id"])
    for code, role, source in ("S", "support", seat), ("V", "vip", rooms["vip"][3]):
        row = call("device.poll", **source)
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
        banner = thread.get_by_role("region", name="置顶消息", exact=True)
        button = lambda name, area=page: area.get_by_role("button", name=name, exact=True)

        def shot(name):
            if shots:
                page.screenshot(path=shots / (name + ".png"), animations="disabled")

        def act(text, name):
            row = bubble(text)
            row.hover()
            button(name, row).click()

        modal = page.locator("dialog[open]").last
        bubble = lambda text: thread.locator(".message[data-live-id]").filter(has_text=text).last
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.evaluate("Object.defineProperty(navigator,'onLine',{value:true})")
            button("解锁并进入").click()
            button("查看客服消息").click()
            expect(button("切换到客服 S")).to_be_visible(timeout=15000)
            early = "*下周一* 上午九点在三楼会议室集合，请提前十分钟签到"
            device.incoming(FIRST, early, id="EARLY")
            for n in range(55):
                device.incoming(FIRST, f"报名 {n}", id=f"UI{n}")
            page.locator(".unified-list .live-row").first.click()
            expect(bubble("报名 54")).to_be_visible()
            expect(banner).to_have_count(0)

            act("报名 54", "星标消息")
            expect(bubble("报名 54").get_by_role("img", name="已星标", exact=True)).to_be_visible()
            # Reading an older part of this page stays where it is.
            bubble("报名 30").scroll_into_view_if_needed()
            before = thread.locator(".messages").evaluate("el => el.scrollTop")
            act("报名 30", "置顶消息")
            expect(banner).to_contain_text("王经理")
            expect(banner).to_contain_text("报名 30")
            after = thread.locator(".messages").evaluate("el => el.scrollTop")
            assert before > 0 and abs(after - before) < 60, (before, after)

            # A pin from before this page opens its own place in the history.
            button("查找当前会话", thread).click()
            thread.get_by_label("查找历史消息", exact=True).fill("签到")
            expect(thread.locator(".message[data-live-id]")).to_have_count(1)
            thread.locator(".message[data-live-id]").first.hover()
            button("置顶消息", thread).click()
            expect(banner).to_contain_text("下周一 上午九点")
            expect(banner).to_contain_text("1/2")
            shot("search")
            button("返回最新", thread).click()
            expect(bubble("报名 54")).to_be_visible()
            shot("pinned")
            banner.locator(".pinned-open").click()
            expect(thread.locator(".chat-anchor")).to_contain_text("签到")
            expect(banner).to_contain_text("2/2")
            expect(banner).to_contain_text("报名 30")
            button("返回最新", thread).click()

            category = thread.get_by_label("历史类别", exact=True)
            category.select_option(label="星标")
            expect(thread.locator(".message[data-live-id]")).to_have_count(1)
            act("报名 54", "取消星标")
            expect(thread.locator(".messages")).to_contain_text("没有匹配记录")
            category.select_option(label="置顶")
            expect(thread.locator(".message[data-live-id]")).to_have_count(2)
            button("返回最新", thread).click()
            button("查找当前会话", thread).click()

            # A poll is named by its question. The limit is explained, and a recall clears the banner.
            device.incoming(FIRST, "[投票，请在手机上查看]", id="POLL", poll=card("周六去哪里？"))
            poll = thread.locator(".message[data-live-id]").filter(has_text="周六去哪里？")
            poll.hover()
            button("置顶消息", poll).click()
            expect(banner).to_contain_text("投票：周六去哪里？")
            act("报名 53", "置顶消息")
            expect(page.get_by_text("每个群最多置顶 3 条消息，请先取消一条。")).to_be_visible()
            # Every action of a long message of ours stays inside a narrow window.
            button("开启本群回复").click()
            button("允许本次连接回复此群", modal).click()
            long = "请各位把报名表在周五中午之前交到前台，" * 6
            device.incoming(FIRST, long, id="OWN", outgoing=True, author=SELF[1:] + "@s.whatsapp.net")
            own = bubble(long)
            expect(button("撤回消息", own)).to_have_count(1)
            page.set_viewport_size({"width": 760, "height": 620})
            own.hover()
            actions = own.locator(".direct-actions")
            expect(actions.get_by_role("button")).to_have_count(8)
            assert actions.evaluate("el => el.getBoundingClientRect().left >= el.closest('.messages').getBoundingClientRect().left")
            shot("actions")
            assert banner.evaluate("el => el.scrollWidth <= el.clientWidth")
            bubble("报名 54").hover()
            shot("narrow")
            page.set_viewport_size({"width": 1440, "height": 900})
            button("切换至深色").click()
            shot("dark")
            device.emit("desktop-pin", jid=FIRST, token=device.watch()[FIRST], id="UI52", outgoing=False, mine=False, phone=NAMED,
                        identity=NAMED[1:] + "@s.whatsapp.net", at=int(time() * 1000), seconds=86400)
            expect(banner).to_contain_text("王经理 在手机上为所有人置顶")
            expect(banner).to_contain_text("1/4")
            expect(button("取消当前置顶", banner)).to_have_count(0)
            expect(bubble("报名 52").get_by_role("img", name="已在手机置顶", exact=True)).to_have_count(1)
            shot("shared")
            device.emit("desktop-pin", jid=FIRST, token=device.watch()[FIRST], id="UI52", outgoing=False, mine=True,
                        at=int(time() * 1000) + 1, seconds=0)
            expect(banner).to_contain_text("1/3")
            device.emit("group-change", jid=FIRST, token=device.watch()[FIRST], id="POLL", author=NAMED[1:] + "@s.whatsapp.net",
                        outgoing=False, change="revoke", at=int(time()))
            expect(banner).not_to_contain_text("周六去哪里？")
            for _ in range(2):
                button("取消当前置顶", banner).click()
                page.wait_for_timeout(300)
            expect(banner).to_have_count(0)
            assert not [c for c in OUTBOUND if device.commands(c)]
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-1100:], errors)
            shot("error")
            raise
        finally:
            context.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    run_fixture(verify, FAKE, after=ui)
    print("PASS group stars and pins: limit, order, categories, isolation, edit, recall, offline use and banner")
