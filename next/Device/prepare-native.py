"""Build the private-pipe helper and bundle the exact source and licenses used."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

root = Path(__file__).resolve().parents[2]
src = root / "tools" / "WsNative"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--os", choices=("windows", "linux"), required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    windows = args.os == "windows"
    program = "Nexus.Linked.exe" if windows else "Nexus.Linked"
    env = dict(os.environ, CGO_ENABLED="0", GOARCH="amd64", GOOS=args.os,
               GOWORK="off", GOFLAGS="", GOTOOLCHAIN="go1.27.5")
    if not shutil.which("go"):
        parser.error("Building the linked-device helper requires Go 1.21+ with toolchain downloads or Go 1.27.5")

    def go(*cmd, cwd=src):
        return subprocess.check_output(["go", *cmd], cwd=cwd, env=env, text=True, encoding="utf-8")

    # Never include local pairing files, an existing executable or other build output.
    with tempfile.TemporaryDirectory(prefix="ws-linked-") as temp:
        work = Path(temp)
        for file in [src / "go.mod", src / "go.sum", *sorted(src.glob("*.go"))]:
            shutil.copyfile(file, work / file.name)
        shutil.copyfile(root / "LICENSE", work / "LICENSE")
        go("mod", "download", cwd=work)
        go("mod", "verify", cwd=work)
        go("mod", "vendor", cwd=work)
        entries = go("list", "-mod=readonly", "-buildvcs=false", "-deps",
                     "-f", "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}\t{{if .Replace}}replacement{{else}}original{{end}}{{end}}{{end}}", ".", cwd=work)
        licenses = [
            "WS Nexus linked-device helper\n"
            "Nexus.Linked is distributed as a separate program under GPL v3 (see go.mau.fi/libsignal).\n"
            "The original project and dependency notices follow. The corresponding source is in NATIVE-SOURCE.zip.\n",
            (root / "LICENSE").read_text(encoding="utf-8"),
            "Go " + go("env", "GOVERSION", cwd=work).strip(),
            (Path(go("env", "GOROOT", cwd=work).strip()) / "LICENSE").read_text(encoding="utf-8"),
        ]
        for entry in sorted(set(entries.splitlines())):
            if not entry.strip():
                continue
            path, version, directory, origin = entry.split("\t")
            if origin != "original":
                raise ValueError("Unexpected replacement in native dependencies")
            licenses.append(path + " " + version)
            files = [f for f in sorted(Path(directory).iterdir())
                     if f.name.lower() in {"license", "license.txt", "license.md", "copying", "notice"}]
            if not files:
                raise ValueError("Missing third-party license for " + path)
            licenses.extend(f.read_text(encoding="utf-8") for f in files)

        flags = ["build", "-mod=vendor", "-trimpath", "-buildvcs=false", "-ldflags=-s -w"]
        (work / "BUILD.txt").write_text(
            "Go 1.27.5\nCGO_ENABLED=0 GOOS=" + args.os + " GOARCH=amd64\n"
            'go build -mod=vendor -trimpath -buildvcs=false -ldflags="-s -w" -o ' + program + " .\n",
            encoding="utf-8")
        go(*flags, "-o", str(output / program), ".", cwd=work)
        notices = "\n\n".join(licenses)
        (output / "NATIVE-LICENSES.txt").write_text(notices, encoding="utf-8")
        with zipfile.ZipFile(output / "NATIVE-SOURCE.zip", "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for file in sorted(work.rglob("*")):
                if file.is_file():
                    info = zipfile.ZipInfo(file.relative_to(work).as_posix())
                    archive.writestr(info, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    print(output / program)


if __name__ == "__main__":
    main()
