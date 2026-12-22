"""One authorized response per foreground poll. A stamp never grants access."""
from tempfile import TemporaryDirectory
from capture import workspace

with TemporaryDirectory() as home, workspace(home, create=True) as call:
    regular = call("desk.version")
    assert "connections" not in regular and "connectionStamp" not in regular
    first = call("desk.version", watchConnections=True)
    assert first.get("connections"), first
    assert first["connections"]["peers"] == call("device.list")
    assert first["connections"]["groups"] == call("groupSync.list")
    assert first["connectionStamp"]
    same = call("desk.version", watchConnections=True, connectionStamp=first["connectionStamp"])
    assert same["version"] == regular["version"] and same["connectionStamp"] == first["connectionStamp"]
    assert not same.get("connections")
    replaced = call("desk.version", watchConnections=True, connectionStamp="stale")
    assert replaced["connections"] == first["connections"]
    assert not call("desk.version", export=True).get("connections")
print("PASS combined connection poll, unchanged payload, invalidation and export isolation")
