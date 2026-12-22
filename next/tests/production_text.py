"""Audit shipped prompts, including the desktop and mobile HTML bundles."""
import re
from pathlib import Path

root = Path(__file__).resolve().parents[2]
files = [root / "next/ui/dist" / name for name in ("WS-Nexus.html", "WS-Nexus-Mobile.html")]
for folder in ("next/Windows", "next/Mac", "next/Core", "tools/GroupBridge/Extension"):
    files.extend(p for p in (root/folder).iterdir() if p.suffix in (".cs", ".cmd", ".swift", ".json", ".js", ".txt"))
bad = []
for p in files:
    text = re.sub(r"\\u([A-Fa-f0-9]{4})", lambda m: chr(int(m[1], 16)), p.read_text(encoding="utf-8-sig"))
    for match in re.finditer("测试|开发阶段|开发版|内测版|公测版", text):
        bad.append((p.name, text[max(match.start()-8, 0):match.end()+13]))
assert not bad, bad
print("PASS production desktop, mobile, installer, native prompts and group extension")
