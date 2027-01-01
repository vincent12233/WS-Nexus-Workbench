"""Exercise the customer portal against an existing signed Windows release.

Run with a provisioned release directory, never a private key. Nothing is
installed or executed. All server state and corrupt fixtures are temporary.
"""
import argparse
import base64
from contextlib import contextmanager
import hashlib
from http.client import HTTPSConnection
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from web_admin import Backend, HOST, PROJECT, SETTINGS, STATUS

ROUTE = "/api/downloads/windows"
SUMS = "SHA256SUMS.txt"
CERT = PROJECT.parents[1] / "Assets" / "ReleaseSigner.cer"


def verify_copy(source, target):
    target.mkdir()
    for filename in ("release-proof.bin", "release-proof.sig", SUMS):
        shutil.copyfile(source / filename, target / filename)
    openssl = shutil.which("openssl")
    if not openssl and sys.platform == "win32" and shutil.which("git"):
        openssl = Path(shutil.which("git")).resolve().parents[1] / "usr/bin/openssl.exe"
    if not openssl:
        raise RuntimeError("OpenSSL is required for independent signature verification.")
    key = target.parent / "public.pem"
    subprocess.run([openssl, "x509", "-in", CERT, "-inform", "DER", "-pubkey", "-noout", "-out", key],
                   check=True)
    subprocess.run([openssl, "dgst", "-sha256", "-verify", key, "-signature", target / "release-proof.sig",
                    "-sigopt", "rsa_padding_mode:pss", "-sigopt", "rsa_pss_saltlen:digest",
                    target / "release-proof.bin"], check=True)
    lines = (target / "release-proof.bin").read_text("ascii").splitlines()
    assert len(lines) == 8 and re.fullmatch(r"v\d+\.\d+\.\d+", lines[3])
    version = tuple(map(int, lines[3][1:].split(".")))
    assert lines[1] == "vincent12233/WS-Nexus-" + ("Workbench" if version > (0, 4, 3) else "Desktop")
    stem = "WS-Nexus-" + lines[3][1:] + "-Windows-x64"
    expected = {}
    for filename, line in zip((stem + "-Setup.exe", stem + ".zip", SUMS), lines[5:], strict=True):
        name, digest = line.split(" sha256:")
        assert name == filename and re.fullmatch(r"[0-9a-f]{64}", digest)
        expected[name] = digest
        if name != SUMS:
            shutil.copyfile(source / name, target / name)
        with (target / name).open("rb") as stream:
            assert hashlib.file_digest(stream, "sha256").hexdigest() == digest
    rows = (target / SUMS).read_text("ascii").splitlines()
    assert sorted(rows) == sorted(f"{h}  {n}" for n, h in expected.items() if n != SUMS)
    return expected


@contextmanager
def get(server, path, status=200, **headers):
    client = HTTPSConnection(HOST, server.port, timeout=60, context=server.tls)
    try:
        client.request("GET", path, headers=headers)
        response = client.getresponse()
        assert response.status == status, (path, response.status)
        assert "no-store" in response.getheader("Cache-Control", "")
        yield response
    finally:
        client.close()


def verify_transfers(server, target, files, token):
    for path in (ROUTE, *(ROUTE + "/" + name for name in files)):
        server.request(path, cookie="", expect=401)
    with get(server, "/downloads", 302) as response:
        assert response.getheader("Location") == "/"
    with get(server, "/downloads", Cookie=server.cookie) as response:
        page = response.read().decode("utf-8")
        for name, digest in files.items():
            assert f'href="{ROUTE}/{name}"' in page
            if name != SUMS:
                assert digest in page
        assert token not in page and server.password not in page
    for device in (False, True):
        info = server.request(ROUTE, token=token, cookie="") if device else server.request(ROUTE)
        for key, name in (("proof", "release-proof.bin"), ("signature", "release-proof.sig")):
            assert base64.b64decode(info[key], validate=True) == (target / name).read_bytes()
        headers = {"Authorization": "Bearer " + token} if device else {"Cookie": server.cookie}
        for name, digest in files.items():
            with get(server, ROUTE + "/" + name, **headers) as response:
                length = int(response.getheader("Content-Length"))
                assert length == (target / name).stat().st_size
                if name.endswith(".zip"):
                    assert length == info["zipBytes"]
                assert name in response.getheader("Content-Disposition")
                h = hashlib.sha256()
                while block := response.read(1024 * 1024):
                    h.update(block)
                assert h.hexdigest() == digest
    print("PASS signed proof, portal links, browser and device downloads, lengths, SHA-256 and anonymity")


def verify_denials(server, target, files, token):
    server.request(ROUTE, token=token, cookie="", origin=server.origin, expect=401)
    server.request(ROUTE + "/release-proof.bin", expect=404)
    device, = server.request("/api/dashboard")["devices"]
    server.request("/api/revoke", {"id": device["id"]})
    for path in (ROUTE, *(ROUTE + "/" + name for name in files)):
        server.request(path, token=token, cookie="", expect=401)
    # Each mutation operates only on the private copy created by verify_copy.
    for name in (*files, "release-proof.bin", "release-proof.sig"):
        path = target / name
        with path.open("r+b") as stream:
            first = stream.read(1)
            stream.seek(0)
            stream.write(bytes([first[0] ^ 1]))
        try:
            if name not in files:
                server.request(ROUTE, expect=503)
                with get(server, "/downloads", Cookie=server.cookie) as response:
                    assert ROUTE not in response.read().decode("utf-8")
            server.request(ROUTE + "/" + (name if name in files else SUMS), expect=503)
        finally:
            with path.open("r+b") as stream:
                stream.write(first)
    server.request(ROUTE)
    server.request("/api/logout", {})
    server.request(ROUTE, expect=401)
    print("PASS revocation, download allowlist, altered proof, signature and all three altered files")


def run(source):
    subprocess.run(["dotnet", "build", PROJECT / "Nexus.WebAdmin.csproj", "-c", "Release"], check=True)
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "portal"
        files = verify_copy(source, target)
        server = Backend(Path(tmp))
        with server.running(NEXUS_WEB_DOWNLOADS=str(target)):
            server.login()
            invitation = server.request("/api/invitations", {"name": "Portal QA"})
            token = server.request("/device/pair", dict(code=invitation["code"], settings=SETTINGS,
                                                       status=STATUS), extended=True)["token"]
            verify_transfers(server, target, files, token)
            verify_denials(server, target, files, token)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    run(parser.parse_args().release.resolve(strict=True))
