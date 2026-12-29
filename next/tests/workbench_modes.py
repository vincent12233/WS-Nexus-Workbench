"""Run the shared Windows startup script and real mode guard over an isolated test pipe."""
import os
from pathlib import Path
from shutil import which
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch

from playwright.sync_api import expect, sync_playwright
from capture import PASSWORD, workspace
import desktop


def translation_build_options():
    runtime = os.environ.get("WS_TEST_TRANSLATION")
    if not runtime:
        return []
    return ["-p:TranslationRuntime=" + str(Path(runtime).resolve(strict=True)),
            "-p:TranslationTestNode=" + str(Path(which("node")).resolve(strict=True))]


def workbench(context, home, direct=True, device=False):
    home = Path(home)
    (home / ".workbench-fixture").touch()
    mode = home / "WSNexus-Next" / "workbench.mode"
    if direct and not mode.exists():
        mode.write_text("WSNexus.Workbench/1 direct", encoding="ascii")
    check = desktop.root / "Checks/bin/Release/net10.0/Nexus.Checks.dll"
    if device:
        # temporary_device installs its helper in a disposable copy of the Bridge.
        app = desktop.bridge.parent
        assert app.name == "app" and (app.parent / "fixture/login.mjs").exists()
        subprocess.run(["dotnet", "build", str(desktop.root / "Checks"), "-c", "Release", "--no-restore",
                        "--no-dependencies", "-p:ProduceReferenceAssembly=false", "-p:UseSharedCompilation=false", "-p:OutputPath=" + str(app),
                        "-p:IntermediateOutputPath=" + str(app.parent / "check-obj") + "/",
                        "-p:DeviceRuntime=" + str(app.parent / "fixture"), *translation_build_options()], check=True)
        check = desktop.bridge.with_name(check.name)
    command = ["dotnet", str(check), "--workbench-fixture"]
    script = subprocess.check_output([*command, "script"], text=True, cwd=home,
                                     env={**os.environ, "HOME": str(home), "XDG_DATA_HOME": str(home)})
    page_html = desktop.html.replace("<head>", "<head><script>" + script + "</script>", 1)
    with patch.object(desktop, "html", page_html):
        page, process, errors = desktop.connect(context, str(home), secure=True, test_command=[*command, "pipe"])
    page.evaluate("""() => {
      const dispatch = window.dispatch
      window.dispatch = req => {
        if (req.action==='workbench.setMode') req.testGesture = window.nexusTakeModeGesture()
        return dispatch(req)
      }
    }""")
    assert page.evaluate("window.nexusWorkbenchMode") == ("direct" if direct else "chrome")
    return page, process, errors


def check(context, home, direct):
    page, process, errors = workbench(context, home, direct)
    page.set_default_timeout(15000)
    def click(label):
        page.get_by_role("button", name=label, exact=True).click()
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        click("工作区设置")
        panel = page.get_by_label("消息工作台模式")
        name = "切换到Chrome 网页" if direct else "切换到自研工作台"
        click(name)
        expect(panel).to_contain_text("0 份草稿")
        # A DOM-click without a real activation cannot change the native setting.
        confirm = panel.get_by_role("button", name="确认下次启动切换")
        confirm.evaluate("node => node.click()")
        expect(panel.get_by_role("alert")).to_be_visible()
        confirm.click()
        expect(panel).to_contain_text("新发送已暂停")
        click("撤销切换")
        click("确认撤销切换")
        click(name)
        confirm.press("Enter")
        expect(panel).to_contain_text("新发送已暂停")
        assert not errors, errors
    finally:
        page.close()
        process.stdin.close()
        process.wait(timeout=15)


if __name__ == "__main__":
    with TemporaryDirectory() as home, sync_playwright() as pw:
        with workspace(home, create=True):
            pass
        browser = pw.chromium.launch(executable_path=which("chromium"))
        context = browser.new_context(viewport=dict(width=1440, height=900))
        check(context, home, False)
        check(context, home, True)
        assert (Path(home) / "WSNexus-Next/workbench.mode").read_text().endswith(" chrome")
        browser.close()
    print("PASS Chrome and direct settings, trusted activation, cancellation and restart")
