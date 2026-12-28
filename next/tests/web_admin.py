"""HTTPS regression for the remote Web admin service. Requires dotnet and OpenSSL."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPSConnection
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
from secrets import token_urlsafe
from shutil import which
import socket
import ssl
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic, sleep


PROJECT = Path(__file__).resolve().parents[1] / "WebAdmin"
DLL = PROJECT / "bin/Release/net10.0/Nexus.WebAdmin.dll"
HOST = "127.0.0.1"


class Backend:
    """A disposable server and HTTPS trust root scoped to this client."""
    def __init__(self, home):
        self.home = home
        self.password = token_urlsafe(32)
        self.data_key = token_urlsafe(36)
        with socket.socket() as s:
            s.bind((HOST, 0))
            self.port = s.getsockname()[1]
        self.origin = f"https://{HOST}:{self.port}"
        self.cert = home / "cert.pem"
        openssl = which("openssl")
        if not openssl and os.name == "nt" and which("git"):
            openssl = Path(which("git")).resolve().parents[1] / "usr/bin/openssl.exe"
        if not openssl:
            raise RuntimeError("Install OpenSSL or Git for Windows to run the HTTPS test.")
        subprocess.run([openssl, "req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-keyout", "key.pem", "-out", "cert.pem", "-days", "1",
                        "-subj", f"/CN={HOST}", "-addext", f"subjectAltName=IP:{HOST}"],
                       check=True, cwd=home, stderr=subprocess.PIPE)
        subprocess.run([openssl, "pkcs12", "-export", "-in", "cert.pem", "-inkey", "key.pem",
                        "-out", "server.pfx", "-passout", "pass:"], check=True, cwd=home)
        self.tls = ssl.create_default_context(cafile=str(self.cert))
        self.cookie = ""

    @contextmanager
    def running(self, **overrides):
        env = {k: v for k, v in os.environ.items()
               if not k.upper().startswith(("NEXUS_WEB_", "ASPNETCORE_", "KESTREL__"))}
        env.update(NEXUS_WEB_PASSWORD=self.password, NEXUS_WEB_ORIGIN=self.origin, NEXUS_WEB_DATA_KEY=self.data_key,
                   NEXUS_WEB_DATA=str(self.home / "data"), ASPNETCORE_URLS=self.origin,
                   ASPNETCORE_Kestrel__Certificates__Default__Path=str(self.home / "server.pfx"))
        env.update(overrides)
        with (self.home / "server.log").open("ab") as log:
            proc = subprocess.Popen(["dotnet", DLL], cwd=PROJECT, env=env,
                                    stdout=log, stderr=subprocess.STDOUT)
            try:
                deadline = monotonic() + 30
                while True:
                    if proc.poll() is not None or monotonic() > deadline:
                        raise RuntimeError(f"Web admin failed to start, exit {proc.poll()}")
                    try:
                        response = self.request("/api/session", cookie="")
                    except ConnectionRefusedError:
                        sleep(.1)
                        continue
                    assert response["authenticated"] is False
                    break
                yield self
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(8)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()

    def request(self, path, body=None, *, token=None, cookie=None, origin=None, marker=True,
                expect=200, capture_cookie=False, extended=False):
        headers = {"X-Nexus-Management": "2"} if extended else {}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if origin is not None:
            headers["Origin"] = origin
        if path.startswith("/api/") and body is not None:
            headers["Origin"] = self.origin if origin is None else origin
            if marker:
                headers["X-Nexus-Web"] = "1"
        if cookie is None:
            cookie = self.cookie if path.startswith("/api/") else ""
        if cookie:
            headers["Cookie"] = cookie
        if token:
            headers["Authorization"] = "Bearer " + token
        client = HTTPSConnection(HOST, self.port, timeout=12, context=self.tls)
        try:
            client.request("GET" if body is None else "POST", path,
                           None if body is None else json.dumps(body), headers)
            response = client.getresponse()
            data = response.read()
            status = response.status
            assert status in ((expect,) if isinstance(expect, int) else expect), (path, status)
            if capture_cookie:
                jar = SimpleCookie(response.getheader("Set-Cookie"))
                session, = jar.values()
                assert session["secure"] and session["httponly"] and session["samesite"].lower() == "strict"
                self.cookie = f"{session.key}={session.coded_value}"
            return json.loads(data) if data else {}
        finally:
            client.close()

    def login(self):
        self.request("/api/login", {"password": self.password}, capture_cookie=True)
        assert self.request("/api/session")["authenticated"] is True


SETTINGS = dict(idle=5, notifications=False, closeToTray=True, theme="light", compact=False)
ACCOUNT = dict(role="assistant", total=2, online=1, paired=2, authorized=1)
STATUS = dict(version="0.3.5", platform="windows", received=1, sent=0, managedBytes=12,
              databaseBytes=12, accounts=[ACCOUNT], backupMinutes=0, automation=False)


def enroll(server):
    request = server.request
    request("/api/dashboard", expect=401)
    request("/api/login", {"password": token_urlsafe(24)}, expect=401)
    server.login()
    invite = {"name": "QA 工作台"}
    request("/api/invitations", invite, origin="https://other.invalid", expect=(400, 403))
    request("/api/invitations", invite, marker=False, expect=(400, 403))
    assert not request("/api/dashboard")["invites"]
    credentials = request("/api/invitations", invite)
    request("/api/invitations", invite, expect=409)
    enrollment = dict(code=credentials["code"], status=STATUS, settings=SETTINGS)
    listing = request("/api/dashboard")
    assert len(listing["invites"]) == 1 and credentials["code"] not in json.dumps(listing)
    request("/api/revoke", {"id": listing["invites"][0]["id"]})
    assert "code" not in request("/device/pair", enrollment, expect=401)
    enrollment["code"] = request("/api/invitations", invite)["code"]
    old_invitation, = request("/api/dashboard")["invites"]
    # Invalid or personally identifying fields must never consume an invitation.
    request("/device/pair", enrollment, origin=server.origin, expect=403)
    request("/device/pair", dict(enrollment, status=dict(STATUS, phone="private")), expect=400)
    request("/device/pair", dict(enrollment, settings=dict(SETTINGS, idle=-1)), expect=400)
    request("/device/pair", dict(enrollment, status=dict(STATUS, accounts=[dict(ACCOUNT, online=3)])), expect=400)
    # One-time use even if two clients submit the same invitation simultaneously.
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = list(pool.map(lambda _: request("/device/pair", enrollment, expect=(200, 401)), range(2)))
    pair, = [r for r in attempts if r.get("token")]
    assert pair["revision"] == 1 and pair["settings"] == SETTINGS and "license" not in pair
    token = pair["token"]
    # A stale cancel request in another browser must not revoke the enrolled device.
    request("/api/revoke", {"id": old_invitation["id"]}, expect=409)
    listing = request("/api/dashboard")
    assert not listing["invites"]
    assert all(secret not in json.dumps(listing) for secret in (token, enrollment["code"], server.password))
    device, = listing["devices"]
    assert device["name"] == invite["name"] and device["status"] == STATUS
    request("/api/dashboard", token=token, cookie="", expect=401)
    print("PASS Web login, browser boundaries, redaction, invitation cancellation and atomic pairing")
    return device["id"], token


def configure(server, device_id, token):
    request = server.request
    update = dict(id=device_id, revision=1, settings=dict(SETTINGS, theme="dark", idle=15))
    request("/api/settings", dict(update, settings=dict(SETTINGS, command="ignore")), expect=400)
    request("/api/settings", dict(update, settings=dict(SETTINGS, theme="invalid")), expect=400)
    request("/api/settings", update)
    request("/api/settings", dict(update, settings=SETTINGS), expect=409)
    sync = dict(status=dict(STATUS, received=8), reportedRevision=1)
    assert "code" not in request("/device/sync", sync, cookie=server.cookie, expect=401)
    assert "code" not in request("/device/sync", sync, token="invalid", expect=401)
    request("/device/sync", dict(sync, reportedRevision=3), token=token, expect=409)
    request("/device/sync", dict(sync, status=dict(STATUS, accounts=[dict(ACCOUNT, phone="private")])),
            token=token, expect=400)
    result = request("/device/sync", sync, token=token)
    assert result["settings"] == update["settings"] and result["revision"] == 2 and "license" not in result
    pending, = request("/api/dashboard")["devices"]
    assert pending["revision"] == 2 and pending["reportedRevision"] == 1
    request("/device/sync", dict(sync, reportedRevision=2), token=token)
    confirmed, = request("/api/dashboard")["devices"]
    assert confirmed["reportedRevision"] == 2 and confirmed["status"]["received"] == 8
    # Reuse the *original* session cookie to test server-side invalidation.
    request("/api/logout", {})
    request("/api/dashboard", expect=401)
    assert request("/api/session")["authenticated"] is False
    print("PASS Web setting validation, stale update, revision acknowledgement and session invalidation")


def restart_and_revoke(server, device_id, token):
    server.login()
    request = server.request
    saved, = request("/api/dashboard")["devices"]
    assert saved["id"] == device_id and saved["settings"]["theme"] == "dark"
    sync = dict(status=STATUS, reportedRevision=2)
    assert request("/device/sync", sync, token=token)["revision"] == 2
    invitation = request("/api/invitations", {"name": "QA 2"})
    second = request("/device/pair", dict(code=invitation["code"], settings=SETTINGS, status=STATUS))
    sync_second = dict(sync, reportedRevision=1)
    result = request("/device/sync", sync_second, token=second["token"])
    assert result["revision"] == 1 and result["settings"] == SETTINGS
    request("/api/revoke", {"id": device_id})
    denied = request("/device/sync", sync, token=token, expect=401)
    assert denied["code"] == "device_revoked" and denied["error"]
    remaining, = request("/api/dashboard")["devices"]
    assert remaining["name"] == "QA 2"
    request("/device/disconnect", {}, token=second["token"])
    assert request("/device/sync", sync_second, token=second["token"], expect=401)["code"] == "device_revoked"
    final = request("/api/dashboard")
    assert not final["devices"] and not final["invites"]
    assert {"pair", "settings", "applied", "revoke", "disconnect"} <= {row["action"] for row in final["audit"]}
    print("PASS Web restart persistence, device isolation, remote revocation, disconnection and audit")


def enterprise(backend):
    env = dict(NEXUS_WEB_COMPANY="Example", NEXUS_WEB_PLAN="Pilot", NEXUS_WEB_DEVICE_LIMIT="1",
               NEXUS_WEB_EXPIRES_UTC="2099-01-01T00:00:00Z", NEXUS_WEB_GRACE_HOURS="48")
    request = backend.request
    with backend.running(**env):
        backend.login()
        owner = backend.cookie
        credentials = dict(name="agent01", password=token_urlsafe(24))
        request("/api/staff", dict(credentials, role="owner", revision=""), expect=400)
        request("/api/staff", dict(credentials, role="viewer", revision=""))
        request("/api/staff", dict(credentials, role="operator", revision=""), expect=409)
        listing = request("/api/dashboard")
        assert credentials["password"] not in json.dumps(listing)
        worker, = listing["staff"]
        request("/api/login", credentials, cookie="", capture_cookie=True)
        viewer = backend.cookie
        summary = request("/api/dashboard")
        assert summary["user"]["role"] == "viewer" and summary["staff"] is None and summary["audit"] is None
        request("/api/invitations", {"name": "X"}, expect=403)
        request("/api/staff/remove", dict(name=worker["name"], revision=worker["revision"]), expect=403)
        request("/api/settings", dict(id="x", revision=1, settings=SETTINGS), expect=403)
        backend.cookie = owner
        # Concurrent requests cannot reserve a second seat.
        with ThreadPoolExecutor(max_workers=2) as pool:
            rows = list(pool.map(lambda name: request("/api/invitations", {"name": name}, expect=(200, 409)), ("A", "B")))
        assert sum(r.get("code") == "device_limit" for r in rows) == 1
        code, = [r["code"] for r in rows if "expiresAt" in r]
        pair = request("/device/pair", dict(code=code, settings=SETTINGS, status=STATUS), extended=True)
        token = pair["token"]
        assert pair["license"]["maxDevices"] == 1 and pair["license"]["company"] == "Example"
        assert request("/api/invitations", {"name":"C"}, expect=409)["code"] == "device_limit"
        device, = request("/api/dashboard")["devices"]
        promote = dict(worker, role="operator", password="")
        request("/api/staff", promote)
        request("/api/staff", promote, expect=409)
        request("/api/dashboard", cookie=viewer, expect=401)
        request("/api/login", credentials, cookie="", capture_cookie=True)
        operator = backend.cookie
        request("/api/revoke", {"id":device["id"]}, expect=403)
        request("/api/settings", dict(id=device["id"], revision=1, settings=dict(SETTINGS, idle=0)), expect=403)
        request("/api/settings", dict(id=device["id"], revision=1, settings=dict(SETTINGS, theme="dark")))
        backend.cookie = owner
        actions = request("/api/dashboard")["audit"]
        assert any(r["action"] == "settings" and r["actor"] == "agent01" for r in actions)
        current, = request("/api/dashboard")["staff"]
        request("/api/staff/remove", {"name":current["name"], "revision":current["revision"]})
        request("/api/dashboard", cookie=operator, expect=401)
        report = dict(role="assistant", live=3, recovered=1, imported=2, pendingSend=1, pendingRead=0,
                      unconfirmedRead=1, reviewWindows=1, lastLiveMinutes=None)
        def sync(metrics, expect=200):
            return request("/device/sync", dict(status=dict(STATUS, channels=metrics), reportedRevision=1),
                           token=token, extended=True, expect=expect)
        sync([dict(report, phone="private")], 400)
        sync([report, report], 400)
        sync([dict(report, live=-1)], 400)
        assert sync([report])["license"]["graceHours"] == 48
        assert request("/api/dashboard")["devices"][0]["status"]["channels"] == [report]
        sync(None)
        assert "channels" not in request("/api/dashboard")["devices"][0]["status"]
        request("/api/staff", dict(credentials, role="viewer", revision=""))
        print("PASS enterprise quotas, role checks, staff revocation, audit attribution and optional channel stats")

    with backend.running(**dict(env, NEXUS_WEB_EXPIRES_UTC="2020-01-01T00:00:00Z")):
        backend.login()
        assert request("/api/dashboard")["expired"]
        request("/api/invitations", {"name":"new"}, expect=403)
        request("/api/settings", dict(id=device["id"], revision=2, settings=SETTINGS), expect=403)
        request("/api/downloads/windows", expect=403)
        request("/api/downloads/windows", token=token, cookie="", expect=403)
        assert sync(None, 403)["code"] == "subscription_expired"
    # Restoring an old volume with a higher deployment epoch must not resurrect secrets.
    recovered = dict(env, NEXUS_WEB_RECOVERY_EPOCH="1")
    with backend.running(**recovered):
        backend.login()
        state = request("/api/dashboard")
        assert not state["staff"] and not state["devices"] and any(r["action"]=="recovery" for r in state["audit"])
        request("/api/login", credentials, expect=401)
        assert sync(None, 401)["code"] == "device_revoked"
        request("/api/invitations", {"name":"after-recovery"})
    with backend.running(**recovered):
        backend.login()
        assert request("/api/dashboard")["invites"][0]["name"] == "after-recovery"
    assert all(v.encode() not in (backend.home / "server.log").read_bytes()
               for v in (token, code, credentials["password"]))
    print("PASS expired subscriptions, device and browser download checks, recovery epoch and idempotent restart")


if __name__ == "__main__":
    subprocess.run(["dotnet", "build", PROJECT / "Nexus.WebAdmin.csproj", "-c", "Release"], check=True)
    with TemporaryDirectory() as tmp:
        backend = Backend(Path(tmp))
        with backend.running():
            identifier, bearer = enroll(backend)
            configure(backend, identifier, bearer)
        with (backend.home / "data/admin.db").open("rb") as database:
            header = database.read(16)
            assert len(header) == 16 and header != b"SQLite format 3\x00"
        with backend.running():
            restart_and_revoke(backend, identifier, bearer)
        log = (backend.home / "server.log").read_bytes()
        assert all(secret.encode() not in log for secret in (backend.password, backend.data_key, bearer))
        enterprise(backend)
