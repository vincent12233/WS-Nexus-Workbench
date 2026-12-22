"""Live global/monitor exclusions across group membership and customer creation."""
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from capture import PASSWORD, workspace
from desktop import connect

PHONE = "+12025550173"
OTHER = "+12025550174"


def check(call):
    group = call("groups.save", name="客户群", externalId="group01")["id"]
    rows = [dict(phone=PHONE, name="客户甲")]
    preview = call("customers.preview", rows=rows)
    call("groups.exclude", phones=[PHONE[1:]])
    # A customer-import preview and a group roster may predate the exclusion.
    call("customers.save", **rows[0], expect_error="排除")
    call("customers.apply", rows=rows, revision=preview["revision"], expect_error="已变动")
    assert "排除" in call("customers.preview", rows=rows)["rows"][0]["reason"]
    call("groups.roster", groupId=group, batch="首批", rows=rows)
    assert not call("customers.list")["rows"]

    call("maintenance.exclude", phone=PHONE)
    call("groups.restore", phones=[PHONE[1:]])
    call("customers.save", name="客户甲", phone=PHONE[1:], expect_error="排除")
    call("maintenance.exclude", phone=PHONE, remove=True)
    call("groups.roster", groupId=group, batch="第二批", rows=[*rows, dict(phone=OTHER, name="客户乙")])
    a, = call("customers.list", q=PHONE)["rows"]
    assert a["member"] and call("customers.detail", id=a["id"])["groups"]
    for monitor in [True, False]:
        if monitor:
            call("groups.exclude", phones=[PHONE])
        else:
            call("maintenance.exclude", phone=PHONE[1:])
        # Exclusion changes the live relation without destroying the customer's file.
        person, = call("customers.list", q=PHONE)["rows"]
        assert not person["member"] and person["id"] == a["id"]
        assert not call("customers.detail", id=a["id"])["groups"]
        assert call("customers.detail", id=a["id"], summary=True)["groupCount"] == 0
        assert [r["phone"] for r in call("groups.list", groupId=group)["rows"]] == [OTHER]
        if monitor:
            call("groups.restore", phones=[PHONE])
        else:
            call("maintenance.exclude", phone=PHONE[1:], remove=True)
        assert call("customers.detail", id=a["id"], summary=True)["groupCount"] == 1


def live_filters(home, call):
    # Another unlocked window can change the list while the operator is using
    # a group filter. Focus must not pin a stale member or their detail pane.
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        page, process, errors = connect(browser.new_context(offline=True), home)
        try:
            page.locator("input[name=password]").fill(PASSWORD)
            page.get_by_role("button", name="解锁并进入").click()
            page.locator("nav [data-page=groups]").click()
            group = page.locator("[data-screen=groups]")
            members = group.locator(".grp-main .grp-member")
            expect(members).to_have_count(2)
            members.filter(has_text="客户甲").click()
            selected = group.locator(".grp-side")
            expect(selected).to_contain_text("客户甲")
            role = group.get_by_label("角色筛选", exact=True)
            role.focus()
            call("maintenance.exclude", phone=PHONE)
            expect(members).to_have_count(1)
            expect(members).to_contain_text("客户乙")
            expect(group.locator(".grp-side").filter(has_text="客户甲")).to_have_count(0)
            expect(role).to_be_focused()
            call("maintenance.exclude", phone=PHONE, remove=True)
            expect(members).to_have_count(2)
            assert not errors, errors
        finally:
            page.close()
            process.stdin.close()
            process.wait(timeout=15)
            browser.close()


if __name__ == "__main__":
    with TemporaryDirectory() as home, workspace(home, create=True) as call:
        check(call)
        live_filters(home, call)
    print("PASS exclusion precedence, stale import, live membership, preserved customer and restoration")
