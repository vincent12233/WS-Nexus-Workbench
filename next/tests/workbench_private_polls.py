"""Poll results in private chats through the Release Bridge, an isolated synthetic device and the desktop UI.

Votes arrive sealed, as on the platform, and are opened only by the encrypted workspace.
"""
from base64 import b64encode
from hashlib import sha256
import json
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
from time import time

from playwright.sync_api import expect

from capture import workspace
from device import CONTACT, OTHER, SELF, grant, poll as device_poll, rejected
from device_direct import temporary_device, until
from online_sync import wait
from private_changes import change, start
from private_reactions import REACTION_DEVICE
from reaction_ui import run

NAME, OPTIONS = "周五去哪里？", ["海边", "山上", "不去"]
SECRET = bytes(range(32))
ME, ME_LID, THEM, THEM_LID = SELF[1:] + "@s.whatsapp.net", "8888@lid", CONTACT[1:] + "@s.whatsapp.net", "9999@lid"
# The same scheme as the SDK's own decryption, which test-polls.mjs checks against this construction.
SEAL = """
const {createCipheriv,createHash,createHmac}=require('node:crypto')
const {secret,id,creator,voter,names}=JSON.parse(process.argv[1])
const mac=(key,data)=>createHmac('sha256',key).update(data).digest()
const key=mac(mac(Buffer.alloc(32),Buffer.from(secret,'base64')),id+creator+voter+'Poll Vote\\x01'),iv=Buffer.alloc(12,5)
const box=createCipheriv('aes-256-gcm',key,iv).setAAD(Buffer.from(id+'\\0'+voter))
const text=Buffer.concat(names.flatMap(name=>[Buffer.from([10,32]),createHash('sha256').update(name).digest()]))
const payload=Buffer.concat([box.update(text),box.final(),box.getAuthTag()])
console.log(JSON.stringify({iv:iv.toString('base64'),payload:payload.toString('base64')}))
"""


def seal(key, creator, voter, names, secret=SECRET):
    data = dict(secret=b64encode(secret).decode(), id=key, creator=creator, voter=voter, names=names)
    return json.loads(subprocess.check_output([which("node"), "-e", SEAL, json.dumps(data)], text=True))


def card(name=NAME, options=OPTIONS, most=1, secret=SECRET):
    return dict(name=name, options=options, max=most, **(dict(secret=b64encode(secret).decode()) if secret else {}))


def digest(name):
    return b64encode(sha256(name.encode()).digest()).decode()


def tally(poll):
    return poll["people"], [(o["count"], o["mine"]) for o in poll["options"]]


def vote(device, key, names, at, mine=False, outgoing=False, creator=None, voter=None, **extra):
    own, peer = [ME, ME_LID], [THEM, THEM_LID]
    creators, voters = own if outgoing else peer, own if mine else peer
    # The phone may have sealed it for either address.
    box = seal(key, creator or creators[1], voter or voters[0], names)
    device.emit("desktop-vote", **(dict(phone=CONTACT, id=key, outgoing=outgoing, mine=mine, at=at, creators=creators,
                                        voters=voters, **box) | extra))


def check(home, runtime):
    with workspace(home, create=True) as call:
        target, device, ticket = start(call, runtime)
        stamp = int(time()) - 600
        at = stamp * 1000
        rows = lambda: {m["text"]: m for m in call("workspace.thread", **target)["messages"]}
        shown = lambda text: wait(rows, lambda found: text in found)[text]
        result = lambda text=NAME: tally(rows()[text]["poll"])
        settles = lambda expected, text=NAME: wait(lambda: result(text), lambda found: found == expected)

        def barrier(key):
            device.private(key, key=key)
            shown(key)

        # A vote can overtake its poll. The question stays an ordinary text and the secret never leaves the core.
        vote(device, "P1", ["山上"], at + 1000)
        device.private(NAME, key="P1", at=stamp, poll=card())
        message = shown(NAME)
        settles((1, [(0, False), (1, False), (0, False)]))
        poll = rows()[NAME]["poll"]
        assert poll["name"] == NAME and not poll["multiple"] and poll["readable"] and [o["text"] for o in poll["options"]] == OPTIONS
        assert b64encode(SECRET).decode() not in json.dumps(call("workspace.thread", **target))

        # Each side keeps its latest vote. An older one never returns, and an empty one withdraws it.
        vote(device, "P1", ["海边"], at + 2000)
        vote(device, "P1", ["海边"], at + 2500, mine=True)
        settles((2, [(2, True), (0, False), (0, False)]))
        vote(device, "P1", ["山上"], at + 1500)
        vote(device, "P1", [], at + 3000)
        settles((1, [(1, True), (0, False), (0, False)]))
        vote(device, "P1", ["海边"], at + 2900)

        # Nothing else counts: a foreign seal, too many choices, an unknown one, damage or another scope.
        good = dict(key="P1", names=["不去"], at=at + 9000)
        for bad in (dict(creator="777@lid"), dict(voter="12025550177@s.whatsapp.net"), dict(names=["海边", "山上"]), dict(names=["别处"]),
                    dict(payload="AAAA"), dict(iv="AAAA"), dict(payload=5), dict(creators=[]), dict(voters="x"), dict(at=5),
                    dict(mine="yes"), dict(phone=OTHER), dict(connectionId="old"), dict(outgoing=True), dict(key="P2"), dict(chosen=["x"], iv=None),
                    dict(creators=None, voters=None, iv=None, payload=None)):
            vote(device, **(good | bad))
        barrier("甲")
        assert result() == (1, [(1, True), (0, False), (0, False)])

        # History can bring votes that the phone had already opened.
        device.emit("desktop-vote", phone=CONTACT, id="P1", outgoing=False, mine=False, at=at + 4000, chosen=[digest("不去")])
        settles((2, [(1, True), (0, False), (1, False)]))
        update, = call("workspace.receipts", **target, ids=[message["id"]])["polls"]
        assert update["id"] == message["id"] and tally(update["poll"]) == result()

        # Several choices, and a poll whose secret only comes with a later copy.
        device.private("带什么", key="P3", outgoing=True, ack=3, at=stamp + 5, poll=card("带什么", ["水", "伞", "饼干"], 0, None))
        poll = shown("带什么")["poll"]
        assert poll["multiple"] and not poll["readable"]
        vote(device, "P3", ["水"], at + 6000, outgoing=True)
        barrier("乙")
        assert result("带什么")[0] == 0
        device.private("带什么", key="P3", outgoing=True, ack=3, at=stamp + 5, poll=card("带什么", ["水", "伞", "饼干"], 0))
        wait(lambda: rows()["带什么"]["poll"], lambda p: p["readable"])
        vote(device, "P3", ["饼干", "水"], at + 7000, outgoing=True)
        settles((1, [(1, False), (0, False), (1, False)]), "带什么")
        # The question is not a text that an edit could replace.
        own = rows()["带什么"]
        source = dict(target, generation=call("workspace.thread", **target)["generation"], messageId=own["id"], expectedText=own["text"])
        assert not call("send.changeStatus", **source)["edit"]
        rejected(lambda: call("send.changePrepare", **source, change="edit", text="带伞"), "投票")

        # A damaged poll is only its text.
        for index, bad in enumerate((card(options=[]), card(options=["同", "同"]), card(most=3), card(name=""), dict(name="x"), "x", card(options=[1]))):
            device.private(f"坏{index}", key=f"BAD{index}", poll=bad)
            assert shown(f"坏{index}")["poll"] is None

        # A number that is not filed yet keeps its votes when it is linked to a customer later.
        device.private("几点出发", key="W1", phone=OTHER, at=stamp, poll=card("几点出发", ["八点", "九点"]))
        peer = OTHER[1:] + "@s.whatsapp.net"
        vote(device, "W1", ["九点"], at + 100, creator=peer, voter=peer, creators=[peer], voters=[peer], phone=OTHER)
        waiting = lambda: call("assistant.pending", account="A", phone=OTHER)["rows"]
        row = wait(waiting, lambda found: found and found[0]["poll"]["people"])[0]
        assert tally(row["poll"]) == (1, [(0, False), (1, False)])

        # A recall removes the question, the choices and the votes, and a late vote brings nothing back.
        change(device, "P1")
        wait(lambda: call("workspace.thread", **target)["messages"][0], lambda m: m["change"] == "revoke")
        vote(device, "P1", ["海边"], at + 20000)
        device.private(NAME, key="P1", at=stamp, poll=card())
        barrier("丙")
        assert call("workspace.thread", **target)["messages"][0]["poll"] is None
        assert call("maintenance.health")["integrity"] and not call("device.list")["errors"]
        assert not device.commands("send") and not device.commands("desktop-change")
        call("device.stop", ticket=ticket)

    with workspace(home) as call:
        rows = {m["text"]: m for m in call("workspace.thread", **target)["messages"]}
        assert tally(rows["带什么"]["poll"]) == (1, [(1, False), (0, False), (1, False)])
        # After a restart the stored secret still opens a changed vote.
        scope = dict(scope="all", includeArchived=True)
        ticket = call("device.probe", **grant(call), **scope, me=SELF, consent=True)["ticket"]
        assert device_poll(call, ticket)["phase"] == "ready"
        call("device.start", **scope, ticket=ticket, background=True, send=True, confirm=True)
        until(lambda: len(device.commands("sync-settings")) >= 2)
        device.emit("archive-ready")
        wait(lambda: call("send.available", account="A", peer=CONTACT), lambda r: r["available"])
        vote(device, "P3", ["伞"], at + 8000, outgoing=True)
        wait(lambda: [m["poll"] for m in call("workspace.thread", **target)["messages"] if m["text"] == "带什么"][0],
             lambda p: tally(p) == (1, [(0, False), (1, False), (0, False)]))
        # Deleting the local copy deletes its poll as well, and what was pinned for everyone.
        pin = lambda at: device.emit("desktop-pin", phone=CONTACT, id="P3", outgoing=True, mine=False, at=at, seconds=86400)
        pin(int(time() * 1000))
        wait(lambda: [p["text"] for p in call("workspace.thread", **target)["pins"]], lambda found: found == ["带什么"])
        call("assistant.message", **target, ids=[rows["带什么"]["id"]], op="delete", confirm=True)
        vote(device, "P3", ["水"], at + 9000, outgoing=True)
        pin(int(time() * 1000) + 1)
        device.private("丁", key="丁")
        wait(lambda: call("workspace.thread", **target)["messages"], lambda found: found[-1]["text"] == "丁")
        last = call("workspace.thread", **target)
        assert all(m["poll"] is None for m in last["messages"]) and not last["pins"]
        call("device.stop", ticket=ticket)


def screen(page, device, button, snap, read):
    now = int(time())
    device.private("下午见。", key="ASK", at=now - 90)
    device.private(NAME, key="P1", at=now - 80, poll=card())
    device.private("带什么", key="P2", outgoing=True, ack=3, at=now - 60, poll=card("带什么", ["水", "伞", "饼干"], 0, None))
    page.evaluate("window.dispatchEvent(new Event('nexus-devices'))")
    page.locator("nav [data-page=chat]").click()
    page.locator(".live-focus").click()
    page.locator(".chat-private .person").first.click()
    chat = page.locator(".chat-private")
    messages = chat.locator(".message")
    expect(messages).to_have_count(3, timeout=10000)
    first, last = messages.nth(1), messages.last
    poll = first.get_by_role("group", name="投票：" + NAME, exact=True)
    expect(poll).to_contain_text("本机尚未收到投票")
    expect(poll).to_contain_text("单选")
    expect(first.get_by_text(NAME, exact=True)).to_have_count(1)
    expect(last).to_contain_text("未取得投票密钥，结果请在手机上查看")
    expect(messages.first.locator(".message-poll")).to_have_count(0)
    draft = chat.get_by_label("回复草稿", exact=True)
    draft.fill("我都可以。")
    # An open conversation follows a vote without reloading.
    vote(device, "P1", ["山上"], now * 1000)
    vote(device, "P1", ["山上"], now * 1000, mine=True)
    option = poll.get_by_role("listitem")
    expect(option.nth(1)).to_contain_text("我、对方", timeout=10000)
    expect(poll).to_contain_text("仅显示本机已收到的投票")
    vote(device, "P1", ["海边"], now * 1000 + 1)
    device.emit("desktop-vote", phone=CONTACT, id="P2", outgoing=True, mine=False, at=now * 1000, chosen=[digest("水"), digest("伞")])
    expect(last.get_by_role("listitem").nth(1)).to_contain_text("对方", timeout=10000)
    expect(option.nth(0)).to_contain_text("对方", timeout=10000)
    expect(option.nth(1)).to_contain_text("我")
    expect(option.nth(1)).not_to_contain_text("对方")
    expect(draft).to_have_value("我都可以。")
    first.scroll_into_view_if_needed()
    snap("poll")
    button("切换至深色").click()
    page.set_viewport_size(dict(width=780, height=650))
    assert poll.evaluate("el => el.scrollWidth <= el.clientWidth")
    snap("poll-dark")
    change(device, "P1")
    expect(chat.locator(".message-poll")).to_have_count(1, timeout=10000)
    assert not device.commands("send")


if __name__ == "__main__":
    with TemporaryDirectory() as home, temporary_device(REACTION_DEVICE) as runtime:
        check(home, runtime)
    run(screen, "poll")
    print("PASS private polls: sealed votes, order, withdrawal, damage, history, late secret, filing, recall, restart, deletion and bubbles")
