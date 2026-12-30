"""Build an unsigned, side-by-side internal Windows pack from committed code and a trusted runtime."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest().upper()


def copy_runtime(source, expected, target):
    index = source / "Nexus.files.sha256"
    if digest(index) != expected.upper():
        raise ValueError("Runtime manifest differs from the supplied digest")
    for row in index.read_text(encoding="utf-8-sig").splitlines():
        checksum, name = row.split("  ", 1)
        name = name.replace("\\", "/")
        if not name.startswith(("Device/", "Translation/")):
            continue
        if ":" in name or any(x in ("", ".", "..") for x in name.split("/")):
            raise ValueError(name)
        path = source / name
        if not path.resolve().is_relative_to(source) or not path.is_file():
            raise ValueError(name)
        dest = target / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        with path.open("rb") as inp, dest.open("xb") as out:
            shutil.copyfileobj(inp, out)
        if digest(dest) != checksum.upper():
            raise ValueError("Runtime mismatch: " + name)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path, help="new staging directory outside the checkout")
    cli.add_argument("--runtime", type=Path, required=True, help="trusted Windows package with Device and Translation")
    cli.add_argument("--runtime-sha256", required=True, help="verified SHA-256 of that package's Nexus.files.sha256")
    args = cli.parse_args()
    if os.name != "nt":
        cli.error("Windows x64 is required")
    repo = Path(__file__).resolve().parents[1]
    destination = args.output.resolve()
    if destination.is_relative_to(repo):
        cli.error("Choose a separate staging directory")
    destination.mkdir()
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    source = destination / "src"
    archive = destination / "source.zip"
    subprocess.run(["git", "archive", "--format=zip", "--output=" + str(archive), revision], cwd=repo, check=True)
    with zipfile.ZipFile(archive) as z:
        z.extractall(source)
    runtime = destination / "runtime"
    copy_runtime(args.runtime.resolve(strict=True), args.runtime_sha256, runtime)
    device = runtime / "Device"
    out = destination / "windows"
    print("Acceptance workspace build", revision, flush=True)

    def run(*cmd):
        subprocess.run(cmd, check=True, cwd=source)

    run("npm.cmd", "--prefix", "next/ui", "ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund")
    # The installed helper predates the workbench's contact-card protocol.
    # Use the checkout's pinned sources, retaining the verified Node/native binaries.
    run("node", "--test", "tools/WsLogin/test-desktop-contacts.mjs", "tools/WsLogin/test-own-profile.mjs", "tools/WsLogin/test-own-edit.mjs",
        "tools/WsLogin/test-group-info.mjs", "tools/WsLogin/test-group-permissions.mjs",
        "tools/WsLogin/test-message-privacy.mjs", "tools/WsLogin/test-receipts.mjs")
    run("node", "next/Device/prepare.mjs", str(device))
    run("npm.cmd", "--prefix", "next/ui", "run", "build")
    run("npm.cmd", "--prefix", "next/ui", "test")
    # Keep the SDK-generated file list authoritative, including the launcher.
    for item in ["Install.cmd", "Rollback.cmd", "Check-Install.cmd"]:
        path = source / "next/Windows" / item
        text = path.read_text(encoding="utf-8").replace("WS Nexus", "WS Nexus · 独立验收")
        with path.open("w", encoding="utf-8", newline="\r\n") as stream:
            stream.write(text)
    run("dotnet", "publish", "next/Windows/Nexus.Windows.csproj", "-c", "Release", "-r", "win-x64",
        "--self-contained", "true", "-p:WindowsAppSDKSelfContained=true", "-p:DebugType=None",
        "-p:NexusAcceptance=true", "-p:NuGetAudit=false", "-p:SourceRevisionId=" + revision,
        "-p:DeviceRuntime=" + str(device), "-p:DeviceNode=" + str(device), "-p:DeviceNative=" + str(device),
        "-p:TranslationRuntime=" + str(runtime / "Translation"), "-o", out)
    notices = out / "Notices"
    notices.mkdir()
    shutil.copyfile(source / "LICENSE", notices / "LICENSE.txt")
    for path in ("Assets/Fluent-System-Icons-LICENSE.txt", "next/ui/third-party.txt", "docs/PRIVACY.md"):
        shutil.copyfile(source / path, notices / Path(path).name)
    code = (out / "Nexus.Windows.dll").read_bytes()
    if not (out / "00-启动工作台.cmd").is_file() or "WSNexus-Acceptance".encode("utf-16le") not in code:
        raise ValueError("Missing isolated workspace entry point")
    if revision.encode() not in code or (out / "Nexus.Uninstall.exe").exists():
        raise ValueError("Unexpected build metadata or uninstaller")
    (out / "先读我.txt").write_text(
        f"WS Nexus · 独立验收  {revision}\n\n"
        "Windows 11 x64（22621 或以上），需要 Edge WebView2。此包仅供内部验收，未做发布签名。\n"
        "完整解压到本机短路径，双击 00-启动工作台.cmd。首次可打开示例，或新建独立工作区。\n"
        "窗口标题应为「WS Nexus · 独立验收」。仅用获准的测试号和虚构资料，不导入日常工作区。\n"
        "首次扫码会同步所选范围的聊天记录。接收、发送及附件权限分别确认。\n"
        "聊天列表上方的齿轮可统一设置拦截中文回复、同步已读到手机。已读同步默认关闭，开启后对方可能看到已读。\n"
        "打开私聊时会查询该账号可见的头像缩略图与显示名，点击头像可查看资料，无需建档。\n"
        "点账号条人像或右键账号，查看本人资料、隐私与自动恢复。点铅笔修改名称、简介或头像和简介的可见范围。联系人例外请在手机管理。\n"
        "客服和 VIP 直连群可点群名查看群成员与群权限。群主或管理员可调整谁能发言、谁能编辑群资料，修改影响全群。\n"
        "以上修改在确认提交后会同步到 WhatsApp。请核对账号和群，结果不明时先刷新核对，程序不会自动重试。\n\n"
        "资料目录为 %LOCALAPPDATA%\\WSNexus-Acceptance。解压目录可替换，资料独立保留。\n"
        "可选安装方式：退出验收版（含托盘），打开 Install.cmd，确认后会创建同名独立开始菜单快捷方式。\n"
        "升级前先备份。Rollback.cmd 只切回上次安装且资料库结构相同的验收程序，不回退数据。\n"
        "Check-Install.cmd 只在临时目录检查安装和回退。不要将验收包用作正式更新。\n",
        encoding="utf-8-sig")
    run(sys.executable, "-X", "utf8", "next/tests/windows_package.py", out)
    run("node", "next/Translation/smoke.mjs", out / "Translation", out / "Device/node.exe")
    bundle = destination / f"WS-Nexus-Windows-x64-{revision[:7]}.zip"
    with zipfile.ZipFile(bundle, "x", zipfile.ZIP_DEFLATED, compresslevel=3) as z:
        for p in sorted(out.rglob("*")):
            if p.is_file():
                z.write(p, p.relative_to(out).as_posix())
    run(sys.executable, "-X", "utf8", "next/tests/windows_package.py", bundle)
    print("SHA256", digest(bundle), bundle.name)


if __name__ == "__main__":
    main()
