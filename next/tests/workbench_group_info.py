"""The visible direct group panel must use this seat, never the monitor or speakers."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import shots
from device_direct import temporary_device, until
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT
from seat_online import FIRST, SECOND, TITLE
from workbench_modes import workbench

ACTION = "group-info"
ROLES = {"support": "S", "vip": "V"}
PHONES = {"S": "+12025550210", "V": "+12025550211"}


def snapshot(code, size=4):
    mine = "admin" if code == "S" else "member"
    people = [
        dict(identity="12025550131@s.whatsapp.net", phone="+12025550131", name="林晨", role="owner"),
        dict(identity="9901@lid", phone=PHONES[code], name="安然", role=mine),
        dict(identity="9902@lid", phone="", name="小周", username="zhou", role="member"),
        dict(identity="9903@lid", phone="+12025550132", name="程雨" if code == "S" else "徐晓", role="member"),
    ]
    people.extend(dict(identity=str(10000+i)+"@lid", phone="", name="测试成员"+str(i), role="member")
                  for i in range(4,size))
    return dict(id=FIRST, title=TITLE, description="每周五核对样品和物流进度。", size=size,
                owner=people[0]["identity"],ownerPhone=people[0]["phone"], members=people, self=1,
                myRole=mine, announce=code=="S", restrict=False, memberAdd=True, joinApproval=True,
                ephemeral=86400, created=1700000000)


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        for role, code in ROLES.items():
            bind(call, code, role)
        call("desk.save", revision=0, options={"start": "chat"})
    page, proc, errors = workbench(context, home, device=True)
    page.set_default_timeout(12000)
    expect.set_options(timeout=12000)
    desk = page.locator(".direct-desk")
    chat = desk.locator(".direct-thread")
    card = page.get_by_role("dialog", name="群资料", exact=True)
    people = card.locator(".group-member-list li")
    search = card.get_by_label("搜索群成员")
    devices = {}

    def latest(code, count):
        def poll():
            page.wait_for_timeout(60)
            requests = [q for q in devices[code].commands(ACTION) if not q.get("cancel")]
            return len(requests)>=count and requests[-1]
        return until(poll)

    def answer(code, q, data, **extra):
        devices[code].emit(ACTION, **(dict(jid=q["jid"],token=q["token"],request=q["request"],ok=True,data=data)|extra))

    def shot(name):
        if shots:
            page.screenshot(path=str(shots/(name+".png")), animations="disabled")

    def dismiss():
        page.keyboard.press("Escape")
        expect(card).to_have_count(0)

    def open_panel():
        chat.get_by_role("button", name="群资料",exact=True).click()
        expect(card).to_be_visible()

    try:
        page.evaluate("""() => {
          const send=window.dispatch
          window.dispatch=async req=>{
            const r=await send(req)
            if(req.action==='workbench.groupInfo')window.lastInfo={args:req.args,error:r.error}
            if(req.action==='session.unlock')window.sessionKey=r.result.session
            return r
          }
          let i=995000
          window.audit=args=>send({session:window.sessionKey,action:'workbench.groupInfo',args,id:++i})
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        for role,code in ROLES.items():
            dev=devices[code]=Fixture(runtime).profile(PHONES[code],qr=True,group_info={FIRST:"delay"})
            desk.get_by_role("button",name="关联设备",exact=True).click()
            page.locator('[data-connect-account="'+code+'"]').click()
            setup=page.locator("dialog[open]").last
            setup.get_by_role("button",name="扫码登录 WhatsApp",exact=True).click()
            expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
            dev.emit("online")
            expect(setup).to_have_count(0)
            until(lambda:dev.watch().get(FIRST))
            assert not dev.commands("watch-groups")[-1].get("members")
            dev.incoming(FIRST,"样品已寄出，预计周五送达。"+code,fresh=True,author="12025550131@s.whatsapp.net")
            desk.locator(".unified-list .live-row").filter(has_text="周五送达。"+code).click()
            expect(chat).to_contain_text("周五送达。"+code)
            assert not dev.commands(ACTION)
            dev.incoming(FIRST,"[一次性内容未保存]",fresh=True,author="12025550131@s.whatsapp.net")
            notice=chat.locator(".message").filter(has_text="[一次性内容未保存]")
            expect(notice.locator(".privacy-notice")).to_be_visible()
            expect(notice.get_by_role("button",name="在线引用回复")).to_have_count(0)
            chat.locator(".group-title").click()
            q=latest(code,1)
            answer(code,q,snapshot(code))
            expect(people).to_have_count(4)
            expect(card).to_contain_text("安然（你）")
            expect(card).to_contain_text("小周")
            expect(card).not_to_contain_text("@lid")
            expect(card).to_contain_text("程雨" if code=="S" else "徐晓")
            expect(card).not_to_contain_text("徐晓" if code=="S" else "程雨")
            if code=="S":
                shot("group-members")
            search.fill("＋１ (２０２) 555‑0132")
            expect(people).to_have_count(1)
            search.fill("@ZHOU")
            expect(people).to_have_count(1)
            expect(people).to_contain_text("小周")
            search.fill("林晨")
            expect(people).to_have_count(1)
            expect(people).to_contain_text("群主")
            search.fill("")
            card.get_by_label("按成员角色筛选").select_option("admins")
            expect(people).to_have_count(2 if code=="S" else 1)
            card.get_by_role("button",name="群权限").click()
            expect(card.locator(".group-facts")).to_contain_text("1 天")
            expect(card.locator(".group-perms>div").first).to_contain_text("仅管理员" if code=="S" else "所有成员")
            if code=="S":
                shot("group-permissions")
            card.get_by_role("button",name="群成员",exact=True).click()
            expect(card.get_by_label("按成员角色筛选")).to_have_value("admins")
            args=page.evaluate("window.lastInfo.args")
            args.pop("request",None)
            for wrong in [dict(generation=-2),dict(approval=-1),dict(jid=SECOND),dict(id=-1),
                          dict(role="monitor"),dict(account="V" if code=="S" else "S")]:
                assert page.evaluate("x=>window.audit(x)",args|wrong).get("error")
            assert len(dev.commands(ACTION))==1
            dismiss()
            desk.get_by_role("button",name="在线群目录",exact=True).click()
            catalog=page.get_by_role("dialog",name="在线群目录")
            group=catalog.get_by_label("搜索在线群名或群编号")
            group.fill(SECOND)
            expect(catalog.locator(".seat-choices button")).to_have_count(1)
            expect(catalog.locator(".seat-choices button")).to_contain_text(SECOND)
            group.fill(FIRST)
            catalog.locator(".seat-choices button").filter(has_text=FIRST).click()
            expect(catalog).to_have_count(0)
            expect(chat).to_contain_text("周五送达。"+code)
            assert len(dev.commands(ACTION))==1

        open_panel()
        old=latest("V",2)
        dismiss()
        open_panel()
        fresh=latest("V",3)
        assert fresh["request"]!=old["request"]
        answer("V",old,snapshot("S"))
        answer("V",fresh,snapshot("V"),token="f"*32)
        answer("V",fresh,snapshot("V",108))
        expect(people).to_have_count(100)
        card.get_by_role("button",name="下一页").click()
        expect(people).to_have_count(8)
        search.fill("测试成员107")
        expect(people).to_have_count(1)
        assert not card.locator(".group-member-pages").count()
        card.get_by_role("button",name="刷新群资料").click()
        q=latest("V",4)
        answer("V",q,snapshot("V")|dict(id=SECOND))
        expect(card.get_by_role("alert")).to_be_visible()
        expect(people).to_have_count(0)
        card.get_by_role("button",name="刷新群资料").click()
        answer("V",latest("V",5),snapshot("S"))
        expect(card.get_by_role("alert")).to_be_visible()
        expect(people).to_have_count(0)
        card.get_by_role("button",name="刷新群资料").click()
        answer("V",latest("V",6),snapshot("V")|dict(size=10))
        expect(card).to_contain_text("名单不完整")
        page.set_viewport_size(dict(width=390,height=720))
        assert card.evaluate("d=>d.scrollWidth<=d.clientWidth+1")
        shot("group-compact")
        card.get_by_role("button",name="刷新群资料").click()
        q=latest("V",7)
        page.evaluate("window.dispatchEvent(new Event('nexus-lock'))")
        expect(card).to_have_count(0)
        page.wait_for_function("() => window.lastInfo?.args.cancel")
        answer("V",q,snapshot("V"))
        expect(desk).not_to_contain_text("徐晓")
        assert not errors, errors
        assert all(not d.commands(a) for d in devices.values() for a in ("group-send","group-read","group-profile","monitor-action"))
    except Exception:
        print("Diagnostic",errors,page.evaluate("window.lastInfo"),page.locator("body").inner_text()[-900:],flush=True)
        raise
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=20)


if __name__=="__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True,viewport=dict(width=1500,height=950)),home,runtime)
        browser.close()
    print("PASS group profile, distinct grants, silent members, normalized search, 108 rows, stale/cancel/invalid, narrow width")
