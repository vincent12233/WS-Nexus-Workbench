"""Cross-window group navigation, identity conflicts and live member/event refresh."""
import csv
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect
from group_sync import FIRST, SECOND, PIXEL

PHONE = "+12025550143"


def seed(call):
    first, second, crowd = [call("groups.save", name=name, externalId=key)["id"]
                            for name, key in [("同名群", FIRST), ("同名群", SECOND), ("日常群", "daily")]]
    call("customers.save", name="档案姓名", phone=PHONE, photo=PIXEL, channel="专属渠道", vip=True)
    call("groups.roster", groupId=first, batch="名册",
         rows=[dict(phone=PHONE, identity="opaque", name="群内昵称")])
    call("groups.roster", groupId=crowd, batch="名册", stamp="2025-01-02 12:00:00",
         rows=[dict(name=f"成员{i:02d}", phone=f"+12025552{i:03d}") for i in range(42)])
    return first, second, crowd


def conflict_visibility(call):
    first, second, _ = seed(call)
    person, = call("groups.list", groupId=first)["rows"]
    call("customers.save", id=person["customer"], version=person["version"], hot=True)
    post = dict(groupId=first, customerId=person["customer"], authorized=True, body="仅供已核实成员")
    call("groups.speech", source="before", **post)
    track = call("groups.track", groupId=first, own=True, message="指定本人消息")["trackId"]
    receipt = dict(groupId=first, customerId=person["customer"], trackId=track, state="delivered")

    def rows(tab, **args):
        return call("groups.list", tab=tab, groupId=first, **args)["rows"]

    def visible(allowed, excluded=False):
        full = call("groups.directory", groupId=first)
        sidebar = call("groups.directory", groupId=first, selectedStatsOnly=True)
        assert full["selected"] == sidebar["selected"]
        exported = next(row for row in full["rows"] if row["id"] == first)
        assert exported["hot"] == sidebar["selected"]["hot"] == int(allowed)
        assert exported["members"] == sidebar["selected"]["members"] == int(not excluded)
        for tab in ("events", "syncLog"):
            if excluded:
                assert not rows(tab)
                continue
            event, = rows(tab)
            assert event["name"] == "群内昵称"
            assert bool(event["customer"]) == bool(event["customerName"]) == allowed, event
            assert bool(rows(tab, query="档案姓名")) == allowed
        assert bool(rows("speech")) == bool(rows("targets", trackId=track)) == allowed
        assert rows("tracks")[0]["targets"] == int(allowed)

    visible(True)
    call("groups.event", groupId=second, source="矛盾", kind="join", identity="opaque", phone="+12025550144")
    visible(False)
    call("groups.speech", source="after", **post, expect_error="已核实")
    call("groups.receipt", **receipt, expect_error="检查追踪")
    call("groups.trackPreview", groupId=first, own=True, message="另一条", expect_error="已核实")
    pending, = call("groups.list", groupId=second, tab="identity")["rows"]
    call("groups.ignore", groupId=second, ids=[pending["id"]])
    visible(True)
    assert call("groups.receipt", **receipt)["count"] == 1
    call("groups.exclude", phones=[PHONE])
    visible(False, excluded=True)
    assert not rows("members")
    call("groups.restore", phones=[PHONE[1:]])
    visible(True)


def check(context, home, call):
    first, second, crowd = seed(call)
    page, proc, errors = connect(context, home)
    group = page.locator(".grp:visible")
    links = group.locator(".grp-links button")
    search = group.get_by_label("群名、标识或渠道")
    table = group.locator(".grp-main .module-table")
    members = table.locator(".grp-member")
    side = group.locator(".grp-side")

    def click(name):
        group.get_by_role("button", name=name, exact=True).click()

    try:
        page.locator("input[name=password]").fill(PASSWORD)
        page.get_by_role("button", name="解锁并进入").click()
        page.locator("nav [data-page=groups]").click()
        search.fill(FIRST)
        expect(links).to_have_count(1)
        expect(members.locator("img.avatar")).to_be_visible()
        expect(side).to_contain_text("档案姓名")
        expect(side).to_contain_text("专属渠道")

        # An unresolved reassignment in a different group invalidates the
        # CRM identity even though the original member version did not change.
        assert call("groups.event", groupId=second, source="冲突", kind="join",
                    identity="opaque", phone="+12025550144")["pending"] == 1
        expect(table).to_contain_text("待核实")
        # Searching or filtering must not reveal the historic CRM profile either.
        def roster(**filters):
            return call("groups.list", groupId=first, tab="members", **filters)
        member, = roster()["rows"]
        assert member["observedName"] == "群内昵称"
        assert not any(member[key] for key in ("linked", "name", "named", "vip", "hot", "locked",
                                                "avatar", "hasAvatar", "channel")), member
        for filters in (dict(query="档案姓名"), dict(query="专属渠道"), dict(vip=True), dict(nonVip=True)):
            assert roster(**filters)["total"] == 0, filters
        assert roster(query="群内昵称")["total"] == 1
        expect(members.locator("img.avatar")).to_have_count(0)
        expect(members).to_contain_text("群昵称 · 群内昵称")
        expect(side.get_by_role("button", name="查看档案")).to_be_disabled()
        expect(side).to_contain_text("群内昵称")
        assert not any(word in group.inner_text() for word in ("档案姓名", "专属渠道", "VIP")), group.inner_text()
        with page.expect_download() as export:
            click("导出筛选结果")
        with export.value.path().open(encoding="utf-8-sig") as stream:
            row, = csv.DictReader(stream)
        assert row["成员"] == "群内昵称" and not row["客户姓名"] and not row["建档渠道"], row
        pending, = call("groups.list", groupId=second, tab="identity")["rows"]
        call("groups.ignore", groupId=second, ids=[pending["id"]])
        expect(members.locator("img.avatar")).to_be_visible()
        expect(side).to_contain_text("档案姓名")

        # The second verified membership now requires an explicit designation.
        # It must leave the first membership available as historical evidence.
        call("groups.roster", groupId=second, batch="名册",
             rows=[dict(phone=PHONE, identity="opaque", name="群内昵称")])
        review = call("groups.conflicts")
        conflict, = review["rows"]
        assert {r["groupId"] for r in conflict["groups"]} == {first, second}
        assert not call("groups.list", groupId=second)["rows"]
        call("groups.designate", generation=review["generation"], phone=conflict["phone"],
             revision=conflict["revision"], groupId=second)

        # The destination of a membership link can be outside a narrowed
        # directory and have the exact same title as the current group.
        destination = side.locator(".grp-memberships button:enabled")
        expect(destination).to_contain_text(SECOND)
        destination.click()
        expect(group.locator(".grp-heading")).to_contain_text(SECOND)
        expect(group.locator(".grp-links button[aria-current]")).to_contain_text(SECOND)
        expect(side).to_contain_text("档案姓名")
        # While the new directory query is in flight, old group controls
        # must not open an editor or trigger a retry for the wrong group.
        page.evaluate("""() => {
          const dispatch=window.dispatch
          window.dispatch=async req=>{
            const response=await dispatch(req)
            if(req.action==='groups.directory'&&req.args.query==='daily'){
              window.dispatch=dispatch
              document.documentElement.dataset.directoryHeld='yes'
              await new Promise(resolve=>window.finishDirectory=resolve)
            }
            return response
          }
        }""")
        search.fill("daily")
        expect(page.locator("html")).to_have_attribute("data-directory-held", "yes")
        expect(group.locator(".grp-heading")).to_have_count(0)
        expect(group.get_by_role("button", name="补查资料")).to_have_count(0)
        expect(side).to_have_count(0)
        page.evaluate("window.finishDirectory()")
        expect(links).to_have_count(1)
        expect(members).to_have_count(10)
        selected = table.get_by_label("选择成员41", exact=True)
        selected.check()
        table.get_by_label("选择成员32", exact=True).check()
        members.last.click()
        expect(side).to_contain_text("成员32")
        call("groups.event", groupId=crowd, source="加一人", kind="join", phone="+12025550201", name="新成员")
        expect(members.first).to_contain_text("新成员")
        expect(selected).to_be_checked()
        expect(group.get_by_role("button", name="指定所选成员阅读")).to_have_count(0)
        click("清空选择")
        expect(selected).not_to_be_checked()
        expect(side).to_have_count(0)
        expect(group.locator(".grp-placeholder-side")).to_contain_text("所选成员已不在本页，请重新选择。")
        members.first.click()
        expect(side).to_contain_text("新成员")
        page.set_viewport_size(dict(width=1600, height=700))
        side.evaluate("el => el.scrollTop = 120")
        selected.check()
        call("groups.event", groupId=crowd, source="再加一人", kind="join", phone="+12025550205", name="另一个人")
        expect(members.first).to_contain_text("另一个人")
        expect(selected).to_be_checked()
        expect(group.get_by_role("button", name="指定所选成员阅读")).to_be_visible()
        selected.uncheck()
        expect(side).to_contain_text("新成员")
        assert side.evaluate("el => el.scrollTop") >= 100

        click("进退动态")
        expect(table.locator("tbody tr")).to_have_count(44)
        table.evaluate("el => el.scrollTop = 320")
        call("groups.event", groupId=crowd, source="退群", kind="leave", phone="+12025550202", name="后续动态")
        expect(table.locator("tbody tr")).to_have_count(45)
        assert table.evaluate("el => el.scrollTop") >= 300
        assert not errors, errors
    finally:
        page.close()
        proc.stdin.close()
        proc.wait(timeout=15)


if __name__ == "__main__":
    expect.set_options(timeout=10000)
    with TemporaryDirectory() as home, workspace(home, create=True) as call:
        conflict_visibility(call)
    with TemporaryDirectory() as home, workspace(home, create=True) as call, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        check(browser.new_context(offline=True, viewport={"width": 1600, "height": 1000}), home, call)
        browser.close()
    print("PASS group identity, directory navigation, selected member and live event scroll")
