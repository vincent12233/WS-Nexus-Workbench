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


def workbench(context, home, device=False):
    home = Path(home)
    (home / ".workbench-fixture").touch()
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
      window.testWebCalls = []
      window.dispatch = req => {
        if (req.action?.startsWith('web.') || req.action?.startsWith('cache.')) window.testWebCalls.push(req.action)
        return dispatch(req)
      }
    }""")
    assert page.evaluate("window.nexusWorkbenchMode") == "direct"
    assert page.evaluate("""() => !window.nexusChromeChat && !window.nexusWhatsAppWeb &&
                            !window.nexusWebCache && !window.nexusTakeModeGesture""")
    return page, process, errors


def check(context, home):
    page, process, errors = workbench(context, home)
    page.set_default_timeout(15000)
    def click(label):
        page.get_by_role("button", name=label, exact=True).click()
    try:
        page.locator("input[name=password]").fill(PASSWORD)
        click("解锁并进入")
        click("工作区设置")
        expect(page.get_by_role("dialog", name="工作区设置")).to_be_visible()
        expect(page.get_by_label("消息工作台模式")).to_have_count(0)
        expect(page.get_by_label("旧版网页窗口")).to_have_count(0)
        for name in ("切换到Chrome 网页", "切换到自研工作台", "确认下次启动切换"):
            expect(page.get_by_role("button", name=name, exact=True)).to_have_count(0)
        assert not page.evaluate("window.testWebCalls")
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
        mode = Path(home) / "WSNexus-Next/workbench.mode"
        assert not mode.exists()
        check(context, home)
        assert not mode.exists()
        for previous in ("WSNexus.Workbench/1 chrome", "invalid"):
            mode.write_text(previous, encoding="ascii")
            check(context, home)
            assert mode.read_text() == previous
        browser.close()
    print("PASS direct only, no web chat commands or mode switch, old preferences unchanged")
