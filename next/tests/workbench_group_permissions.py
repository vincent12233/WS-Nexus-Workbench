"""Support/VIP group permissions: only the current admin/owner edits announce/restrict."""
import json
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import shots
from device_direct import temporary_device, until
from direct_groups import Fixture, bind
from quick_pairing import SCRIPT as QUICK
from seat_online import FIRST, SECOND, TITLE
from workbench_modes import workbench

INFO_OLD = """        const info=config.groupInfo?.[jid]
        if(info==='delay')continue
        emit('group-info',{jid,token,request,ok:true,data:info??{id:jid,title:'',description:'',owner:'',ownerPhone:'',
            size:0,complete:true,members:[],myRole:'',announce:false,restrict:false,memberAdd:false,
            joinApproval:false,ephemeral:null,community:'',created:null}})"""
INFO_NEW = r"""        const stateFile=path('group-state')
        const st={role:'admin',announce:false,restrict:true,title:'权限测试群'}
        if(existsSync(stateFile))Object.assign(st,JSON.parse(readFileSync(stateFile)))
        const owner={identity:'12025550131@s.whatsapp.net',phone:'+12025550131',name:'林晨',role:'owner'}
        const me={identity:'9901@lid',phone,name:'安然',role:st.role}
        emit('group-info',{jid,token,request,ok:true,data:{id:jid,title:st.title||'权限测试群',
            description:'权限测试群说明',size:4,owner:owner.identity,ownerPhone:owner.phone,
            members:[owner,me,{identity:'9902@lid',phone:'',name:'小周',role:'member'},
                {identity:'9903@lid',phone:'+12025550132',name:'程雨',role:'member'}],
            self:1,myRole:st.role,announce:st.announce,restrict:st.restrict,memberAdd:true,
            joinApproval:false,ephemeral:86400,community:'',created:1700000000}})"""
EDIT = r"""    }else if(q.action==='group-info-edit'){
        const {jid,token,request,field,before,value,role}=q
        assert(!monitor && ready && watch.get(jid)===token && token)
        assert.match(request,/^[0-9a-f]{32}$/)
        assert(['announce','restrict'].includes(field) && typeof before==='boolean' &&
            typeof value==='boolean' && ['owner','admin'].includes(role))
        const stateFile=path('group-state')
        const st={role:'admin',announce:false,restrict:true,title:'权限测试群'}
        if(existsSync(stateFile))Object.assign(st,JSON.parse(readFileSync(stateFile)))
        if(existsSync(path('hold-group-edit'))){
            writeFileSync(path('held-group-edit'),JSON.stringify({request,field,before,value,role}))
            while(!existsSync(path('release-group-edit')))await new Promise(resolve=>setTimeout(resolve,20))
        }
        if(existsSync(path('edit-uncertain'))){
            emit('group-info-edit',{jid,token,request,field,before,value,role,result:'uncertain',reason:'timeout'})
            continue
        }
        if(st.role!==role || !['owner','admin'].includes(st.role)){
            emit('group-info-edit',{jid,token,request,field,before,value,role,result:'stale',reason:'role',
                currentRole:st.role})
            continue
        }
        if(st[field]!==before){
            emit('group-info-edit',{jid,token,request,field,before,value,role,result:'stale',current:st[field]})
            continue
        }
        if(!existsSync(path('edit-keep-old'))){
            st[field]=value
            writeFileSync(stateFile,JSON.stringify(st))
        }
        emit('group-info-edit',{jid,token,request,field,before,value,role,result:'accepted'})
    }else if(q.action==='group-profile'){"""
assert INFO_OLD in QUICK
SCRIPT = QUICK.replace(INFO_OLD, INFO_NEW, 1).replace("    }else if(q.action==='group-profile'){", EDIT, 1)

PHONES = {'S': '+12025550210', 'V': '+12025550211'}
LABEL = {'announce': '谁能发言', 'restrict': '谁能编辑群资料'}
TEXT = {False: '所有成员', True: '仅管理员'}


def check(context, home, runtime):
    with workspace(home, create=True) as call:
        bind(call, 'S', 'support')
        bind(call, 'V', 'vip')
        call("desk.save", revision=0, options={"start": "chat"})
    page, proc, errors = workbench(context, home, device=True)
    page.set_default_timeout(12000)
    expect.set_options(timeout=12000)
    desk = page.locator(".direct-desk")
    chat = desk.locator(".direct-thread")
    card = page.get_by_role("dialog", name="群资料", exact=True)
    devices = {}

    def state_file(code):
        return devices[code].run / "group-state"

    def state(code):
        base = {'role': 'admin', 'announce': False, 'restrict': True, 'title': '权限测试群'}
        file = state_file(code)
        if file.exists():
            base.update(json.loads(file.read_text(encoding='utf-8')))
        return base

    def set_state(code, **fields):
        file = state_file(code)
        data = json.loads(file.read_text(encoding='utf-8')) if file.exists() else state(code)
        data.update(fields)
        file.write_text(json.dumps(data), encoding='utf-8')

    def edits(code):
        return devices[code].commands("group-info-edit")

    def pair(code):
        dev = devices[code] = Fixture(runtime).profile(PHONES[code], qr=True)
        desk.get_by_role("button", name="关联设备", exact=True).click()
        page.locator('[data-connect-account="' + code + '"]').click()
        setup = page.locator("dialog[open]").last
        setup.get_by_role("button", name="扫码登录 WhatsApp", exact=True).click()
        expect(setup.get_by_alt_text("本机会话配对码")).to_be_visible()
        dev.emit("online")
        expect(setup).to_have_count(0)
        until(lambda: dev.watch().get(FIRST))
        dev.incoming(FIRST, "权限编辑" + code, fresh=True, author="12025550131@s.whatsapp.net")
        desk.locator(".unified-list .live-row").filter(has_text="权限编辑" + code).click()
        expect(chat).to_contain_text("权限编辑" + code)

    def open_permissions():
        chat.locator(".group-title").click()
        expect(card).to_be_visible()
        expect(card.get_by_role("button", name="群权限")).to_be_visible()
        card.get_by_role("button", name="群权限").click()

    def preview(code, field, value, old, new, count):
        label = LABEL[field]
        assert new == value and old != new
        card.get_by_role('button', name='修改' + label, exact=True).click()
        box = card.get_by_role('group', name='群权限修改预览')
        expect(box).to_be_visible()
        expect(box).to_contain_text(TEXT[old])
        expect(box).to_contain_text(TEXT[new])
        expect(box).to_contain_text('客服群聊 · S' if code == 'S' else 'VIP 群聊 · V')
        expect(box).to_contain_text(FIRST)
        expect(box).to_contain_text('管理员' if state(code)['role'] == 'admin' else
                                    '群主' if state(code)['role'] == 'owner' else '成员')
        assert len(edits(code)) == count, 'preview must not send an update'
        return box

    def check_command(code, field, before, value, role, count):
        rows = edits(code)
        assert len(rows) == count, (code, len(rows), count)
        row = rows[-1]
        assert row['jid'] == FIRST and row['token'] == devices[code].watch()[FIRST]
        assert row['field'] == field and row['before'] is before and row['value'] is value and row['role'] == role
        assert 'phone' not in row and row['connectionId']

    try:
        page.evaluate("""() => {
          const send=window.dispatch
          window.dispatch=async req=>{
            const r=await send(req)
            if(req.action==='workbench.groupInfo')window.lastInfo={args:req.args,error:r.error}
            if(req.action==='workbench.groupEdit'){
              window.lastEdit={args:req.args,error:r.error,result:r.result}
              window.editCalls=window.editCalls||[]
              window.editCalls.push({args:req.args,error:r.error,result:r.result})
            }
            if(req.action==='session.unlock')window.sessionKey=r.result.session
            return r
          }
          let i=996000
          window.callGroupInfo=args=>send({session:window.sessionKey,action:'workbench.groupInfo',args,id:++i})
          window.callGroupEdit=args=>send({session:window.sessionKey,action:'workbench.groupEdit',args,id:++i})
          window.editPreview=async args=>{
            let r=await window.callGroupEdit(args)
            if(r.error)return r
            let request=r.result?.request
            for(let i=0;i<40;i++){
              const p=await window.callGroupEdit({...args,request})
              if(p.error||p.result?.done)return p
              await new Promise(resolve=>setTimeout(resolve,50))
            }
            return {error:'preview timeout'}
          }
        }""")
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()

        pair('S')
        set_state('S', role='admin', announce=False, restrict=True)
        open_permissions()
        expect(card.get_by_label('修改谁能发言')).to_be_visible()
        expect(card.get_by_label('修改谁能编辑群资料')).to_be_visible()
        assert not edits('S')

        # A completed preview is revoked at the broker when dismissed or left.
        base = page.evaluate("window.lastInfo.args")
        base.pop('request', None)
        for leave in ['cancel', 'members']:
            box = preview('S', 'announce', True, False, True, 0)
            token = page.evaluate("window.lastEdit.result.token")
            if leave == 'cancel':
                box.get_by_role('button', name='取消修改').click()
            else:
                card.get_by_role('button', name='群成员', exact=True).click()
                card.get_by_role('button', name='群权限', exact=True).click()
            page.wait_for_function("t=>window.editCalls.some(c=>c.args.token===t && c.result?.cancelled)", arg=token)
            replay = base | dict(op='commit', token=token, confirm=True)
            assert page.evaluate("args=>window.callGroupEdit(args)", replay).get('error')
            assert not edits('S')

        # Even a same-ID group rename requires the operator to review again.
        box = preview('S', 'announce', True, False, True, 0)
        set_state('S', title='变更后的群')
        box.get_by_role('button', name='确认提交').click()
        expect(card.get_by_role('alert')).to_contain_text('本次未提交')
        assert not edits('S')
        set_state('S', title='权限测试群')
        card.get_by_role('button', name='刷新群资料').click()
        expect(card.get_by_label('修改谁能发言')).to_be_enabled()

        # The watched administrator updates announce, then restrict, and reads back.
        box = preview('S', 'announce', True, False, True, 0)
        expect(box).to_contain_text('权限测试群')
        expect(box).to_contain_text('客服群聊 · S')
        expect(box).to_contain_text('管理员')
        expect(box).to_contain_text('影响全群成员')
        if shots:
            page.screenshot(path=shots/"group-preview.png", animations="disabled")
        page.set_viewport_size(dict(width=390, height=720))
        box.scroll_into_view_if_needed()
        assert card.evaluate("d=>d.scrollWidth<=d.clientWidth+1")
        assert box.evaluate("d=>d.scrollWidth<=d.clientWidth+1")
        if shots:
            page.screenshot(path=shots/"group-compact.png", animations="disabled")
        page.set_viewport_size(dict(width=1500, height=950))
        box.get_by_role('button', name='确认提交', exact=True).click()
        expect(card.get_by_text('谁能发言已更新，并已重新读取核对。')).to_be_visible()
        expect(card.locator('.group-perms>div').nth(0)).to_contain_text('仅管理员')
        if shots:
            page.screenshot(path=shots/"group-result.png", animations="disabled")
        check_command('S', 'announce', False, True, 'admin', 1)
        page.wait_for_timeout(180)
        assert len(edits('S')) == 1
        assert card.get_by_role('group', name='群权限修改预览').count() == 0

        box = preview('S', 'restrict', False, True, False, 1)
        box.get_by_role('button', name='确认提交', exact=True).click()
        expect(card.get_by_text('谁能编辑群资料已更新，并已重新读取核对。')).to_be_visible()
        expect(card.locator('.group-perms>div').nth(1)).to_contain_text('所有成员')
        check_command('S', 'restrict', True, False, 'admin', 2)

        # A phone-side change to the old value after preview stops the submit.
        box = preview('S', 'announce', False, True, False, 2)
        set_state('S', announce=False)
        box.get_by_role('button', name='确认提交', exact=True).click()
        expect(card.get_by_text('账号、群或权限已变化，本次未提交。请刷新群资料后重新预览并确认。')).to_be_visible()
        assert len(edits('S')) == 2
        expect(card.locator('.group-perms>div').nth(0)).to_contain_text('所有成员')
        assert card.get_by_label('修改谁能发言').is_disabled()
        card.get_by_role('button', name='刷新群资料').click()
        expect(card.get_by_label('修改谁能发言')).to_be_enabled()

        # A role change after preview is refused before any update.
        box = preview('S', 'announce', True, False, True, 2)
        set_state('S', role='member')
        box.get_by_role('button', name='确认提交', exact=True).click()
        expect(card.get_by_text('账号、群或权限已变化，本次未提交。请刷新群资料后重新预览并确认。')).to_be_visible()
        assert len(edits('S')) == 2
        expect(card).to_contain_text('只有当前群管理员或群主可以修改群权限。')
        expect(card.get_by_label('修改谁能发言')).to_have_count(0)
        set_state('S', role='admin')
        card.get_by_role('button', name='刷新群资料').click()
        expect(card.get_by_label('修改谁能发言')).to_be_visible()

        # A resolved SDK call whose post-submit read still shows the old value is not success.
        (devices['S'].run / 'edit-keep-old').write_text('1')
        box = preview('S', 'announce', True, False, True, 2)
        box.get_by_role('button', name='确认提交', exact=True).click()
        expect(card.get_by_text('已提交，但还未核实新权限。请刷新群资料核对，不会自动重试。')).to_be_visible()
        assert len(edits('S')) == 3
        expect(card.locator('.group-perms>div').nth(0)).to_contain_text('所有成员')
        page.wait_for_timeout(250)
        assert len(edits('S')) == 3
        (devices['S'].run / 'edit-keep-old').unlink()
        card.get_by_role('button', name='刷新群资料').click()
        expect(card.get_by_label('修改谁能发言')).to_be_enabled()

        # An uncertain helper result is never retried.
        (devices['S'].run / 'edit-uncertain').write_text('1')
        box = preview('S', 'restrict', True, False, True, 3)
        box.get_by_role('button', name='确认提交', exact=True).click()
        expect(card.get_by_text('提交结果不明或超时。请刷新群资料并核对，不会自动重试。')).to_be_visible()
        assert len(edits('S')) == 4
        page.wait_for_timeout(300)
        assert len(edits('S')) == 4
        (devices['S'].run / 'edit-uncertain').unlink()
        card.get_by_role('button', name='刷新群资料').click()
        expect(card.get_by_label('修改谁能发言')).to_be_enabled()

        # Double click while the helper holds the reply: exactly one update.
        (devices['S'].run / 'hold-group-edit').write_text('1')
        box = preview('S', 'announce', True, False, True, 4)
        box.get_by_role('button', name='确认提交', exact=True).evaluate("""b => {
            const click = () => b.dispatchEvent(new MouseEvent('click', {bubbles:true,cancelable:true}))
            click(); click()
        }""")
        until(lambda: (devices['S'].run / 'held-group-edit').exists())
        assert len(edits('S')) == 5
        (devices['S'].run / 'release-group-edit').write_text('1')
        expect(card.get_by_text('谁能发言已更新，并已重新读取核对。')).to_be_visible()
        check_command('S', 'announce', False, True, 'admin', 5)
        for name in ('hold-group-edit', 'release-group-edit', 'held-group-edit'):
            file = devices['S'].run / name
            if file.exists():
                file.unlink()
        page.set_viewport_size(dict(width=390, height=720))
        assert card.evaluate("d=>d.scrollWidth<=d.clientWidth+1")
        page.set_viewport_size(dict(width=1500, height=950))

        # Argument tampering and a member's own same-group attempt are rejected.
        base = page.evaluate("window.lastInfo.args")
        base.pop('request', None)
        for change in [dict(generation=-2), dict(approval=-1), dict(jid=SECOND), dict(id=-1),
                       dict(role='monitor'), dict(account='V'), dict(phone=PHONES['S'])]:
            assert page.evaluate("args=>window.callGroupEdit(args)", base | change).get('error')
        commit_without_confirm = base | dict(op='commit', field='announce', value=False, confirm=False,
                                              token='0' * 32, request='')
        assert page.evaluate("args=>window.callGroupEdit(args)", commit_without_confirm).get('error')
        assert len(edits('S')) == 5

        # A preview is discarded on disconnect; the platform is never called.
        box = preview('S', 'announce', False, True, False, 5)
        preview_result = page.evaluate("""() => [...(window.editCalls||[])].reverse()
          .find(c=>c.args?.op==='preview' && c.result?.done)?.result""")
        stolen = preview_result['token']
        devices['S'].emit('reconnecting')
        expect(card.get_by_text('该账号上线后可查看群成员和群权限。')).to_be_visible()
        assert len(edits('S')) == 5
        assert card.get_by_role('group', name='群权限修改预览').count() == 0
        page.keyboard.press('Escape')
        expect(card).to_have_count(0)

        # The same group seen by the VIP member is read-only, including the broker.
        pair('V')
        set_state('V', role='member', announce=True, restrict=False)
        open_permissions()
        expect(card).to_contain_text('只有当前群管理员或群主可以修改群权限。')
        expect(card.get_by_label('修改谁能发言')).to_have_count(0)
        expect(card.get_by_label('修改谁能编辑群资料')).to_have_count(0)
        assert not edits('V')
        member = page.evaluate("window.lastInfo.args")
        member.pop('request', None)
        denied = page.evaluate("args=>window.editPreview(args)",
                               member | dict(op='preview', field='announce', value=True, request=''))
        assert denied.get('error'), denied
        stolen_commit = member | dict(op='commit', field='announce', value=True, confirm=True,
                                      token=stolen, request='')
        assert page.evaluate("args=>window.callGroupEdit(args)", stolen_commit).get('error')
        assert not edits('V')
        # An owner using the same group over the VIP seat has an independent grant.
        set_state('V', role='owner', announce=None)
        card.get_by_role('button', name='刷新群资料').click()
        expect(card.locator('.group-perms>div').first).to_contain_text('未知')
        expect(card.get_by_label('修改谁能发言')).to_have_count(0)
        box = preview('V', 'restrict', True, False, True, 0)
        box.get_by_role('button', name='确认提交').click()
        expect(card.get_by_text('谁能编辑群资料已更新，并已重新读取核对。')).to_be_visible()
        check_command('V', 'restrict', False, True, 'owner', 1)
        assert len(edits('S')) == 5
        assert not errors, errors
    except Exception:
        print("Diagnostic", errors, page.evaluate("window.lastEdit"), flush=True)
        print("EditCalls", page.evaluate("window.editCalls"), flush=True)
        print("Commands", {c: {'info': len(dev.commands('group-info')), 'edit': len(edits(c)),
                               'watch': dev.watch().get(FIRST)} for c, dev in devices.items()}, flush=True)
        raise
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=20)


if __name__ == "__main__":
    with temporary_device(SCRIPT) as runtime, TemporaryDirectory() as home, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport=dict(width=1500, height=950)), home, runtime)
        browser.close()
    print("PASS admin announce/restrict edits, role/old-value/unknown protection, duplicate, disconnect, member read-only")
