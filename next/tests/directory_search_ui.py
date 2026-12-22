"""Typing in CRM and business keeps the old page in place but never actionable."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from ledger_export import ledger, open_ledger, window


def check(page):
    page.evaluate("""async () => {
        const rows=Array.from({length:36},(_,i)=>({name:'名单'+String(i).padStart(2,'0'),phone:'096001'+String(i).padStart(4,'0')}))
        const {revision}=await local('customers.preview',{rows})
        await local('customers.apply',{rows,revision})
        for (const [index,{name}] of rows.entries())
            await local('business.save',{customer:index+2,day:'2025-10-03',kind:'开户',title:name})
        const send=window.dispatch
        window.dispatch=async req=>{
            const reply=await send(req)
            if(req.action===window.holdAction && req.args?.q==='名单' && !window.releaseSearch)
                await new Promise(resolve=>window.releaseSearch=resolve)
            return reply
        }
    }""")
    failures=[]
    for action in ('customers.list','business.entries'):
        customer=action=='customers.list'
        if customer:
            page.locator('nav [data-page=customers]').click()
            board=page.locator('.crm-directory')
            board.get_by_label('每页客户数').select_option('50')
            query=board.get_by_label('查找客户')
            table=board.locator('.crm-board-list')
        else:
            open_ledger(page)
            board=ledger(page)
            query=board.get_by_label('客户、产品或备注')
            table=board.locator('.module-table')
        rows=table.locator('tbody tr')
        expect(rows).to_have_count(37 if customer else 36)
        if customer:
            rows.nth(2).locator('[data-field=phase]').click()
            expect(board.locator('.crm-side-name')).to_contain_text('名单33')
        table.evaluate("""(el,action)=>{
            window.holdAction=action
            window.releaseSearch=null
            window.previous=el
            el.scrollTop=174
            window.originTop=el.getBoundingClientRect().top
        }""",action)
        original=query.bounding_box()
        query.fill('名单')
        page.wait_for_function("() => !!window.releaseSearch")
        expect(query).to_be_focused()
        state=page.evaluate("""()=>({
            connected:previous.isConnected,
            scroll:previous.scrollTop,
            shift:previous.getBoundingClientRect().top-originTop,
            blocked:!!previous.closest('[inert]')
        })""")
        if state!={'connected':True,'scroll':174,'shift':0,'blocked':True}:
            failures.append((action,state))
        if customer:
            if '名单33' not in board.locator('.crm-side-name').inner_text():
                failures.append((action,'sidebar switched before response'))
        else:
            expect(board.get_by_role('button',name='导出结果')).to_be_disabled()
        query.fill('名单09')
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('名单09')
        page.evaluate("() => window.releaseSearch()")
        page.wait_for_timeout(100)
        expect(rows).to_have_count(1)
        expect(query).to_be_focused()
        query.fill('未命中的关键词')
        expect(rows).to_have_count(0)
        expect(query).to_be_focused()
        if original!=query.bounding_box():
            failures.append((action,'empty search moved input',original,query.bounding_box()))
        query.fill('')
        expect(rows).to_have_count(37 if customer else 36)
        expect(query).to_be_focused()
        page.evaluate("() => window.releaseSearch=null")
        query.fill('名单')
        page.wait_for_function("() => !!window.releaseSearch")
        if customer:
            board.get_by_label('负责助理',exact=True).select_option('未登记')
        else:
            board.get_by_label('全部类型').select_option('入金')
        query.fill('名单09')
        expect(rows).to_have_count(1 if customer else 0)
        page.evaluate("() => window.releaseSearch()")
        page.wait_for_timeout(120)
        expect(rows).to_have_count(1 if customer else 0)
    assert not failures, failures


if __name__=='__main__':
    with TemporaryDirectory() as home, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=which('chromium'))
        with window(browser.new_context(offline=True,viewport={'width':1360,'height':800}),home) as page:
            check(page)
        browser.close()
    print('PASS stable customer and business search, focus, scroll, stale actions and late replies')
