"""WAHA GOWS chat rows may have just an opaque LID and no phoneNumber."""
from tempfile import TemporaryDirectory

from capture import group_customer, workspace
from device import CHATS, CONTACT, OTHER, SELF, account, jid, probe, server, sync

LID = "764300900001@lid"
UNKNOWN = "764300900002@lid"
OWN = "764300900003@lid"


def row(key, mine=False, **changes):
    info = dict(Chat=LID, ID=key, IsFromMe=mine, IsGroup=False,
                Sender=jid(SELF) if mine else LID)
    info.update(changes)
    return {"id": f"{str(mine).lower()}_{LID}_{key}", "body": key, "timestamp": 1730000000,
            "fromMe": mine, "from": LID, "to": None, "participant": None, "_data": {"Info": info}}


def check():
    with TemporaryDirectory() as home, workspace(home, create=True) as call, server() as mock:
        auth = account(call)
        mock.details = {"engine": {"engine": "GOWS"}}
        mock.chats = [dict(id=LID, name="同名"), dict(id=UNKNOWN, name="同名")]
        mock.page_size = 20
        routes = {LID: dict(lid=LID, pn=jid(CONTACT)),
                  "pn/"+jid(CONTACT): dict(lid=LID, pn=jid(CONTACT)),
                  UNKNOWN: dict(lid=UNKNOWN, pn=None)}
        mock.resolve = routes.__getitem__
        mock.messages = {LID: [row("IN"), row("OUT", True), row("GROUP", IsGroup=True),
                               row("ALT", SenderAlt=jid(OTHER)), row("SENDER", Sender=jid(OTHER)),
                               row("CHAT", Chat=UNKNOWN), row("KEY", ID="DIFFERENT"),
                               row("SIDE", IsFromMe=True)]}
        result = sync(call, mock, auth)
        assert result["pending"] == 2 and not result["linked"], result
        assert result["engine"] == "GOWS" and result["unresolvedLids"] == 1, result
        assert call("workspace.snapshot")["customerCount"] == 0
        c = group_customer(call, "同名", CONTACT)
        thread = call("workspace.start", account="A", customerId=c["id"])["threadId"]
        def history():
            return call("workspace.thread", threadId=thread)["messages"]
        assert {m["text"]: m["outgoing"] for m in history()} == {"IN": False, "OUT": True}
        result = sync(call, mock, auth)
        assert result["linked"] == 0 and result["duplicate"] == 2 and len(history()) == 2
        for wrong in [dict(lid=UNKNOWN, pn=jid(CONTACT)), dict(lid=LID, pn=jid(OTHER))]:
            routes["pn/"+jid(CONTACT)] = wrong
            mock.pages.clear()
            result = sync(call, mock, auth)
            assert result["unresolvedLids"] == 2, result
            assert all(path == CHATS for path, _ in mock.pages)
        routes["pn/"+jid(CONTACT)] = dict(lid=LID, pn=jid(CONTACT))
        mock.messages[LID].insert(0, row("LATE"))
        def remap(key):
            if any(path.endswith("/messages") for path, _ in mock.pages):
                return dict(lid=UNKNOWN, pn=jid(CONTACT))
            return routes[key]
        mock.resolve = remap
        result = sync(call, mock, auth)
        assert result["linked"] == 0 and len(history()) == 2, result
        mock.resolve = routes.__getitem__
        result = sync(call, mock, auth)
        assert result["linked"] == 1 and len(history()) == 3, result
        # GOWS may identify our side by the connected session's own LID,
        # including a device suffix. Neither an unknown LID nor the peer is self.
        mock.details["me"] = {"id": jid(SELF), "lid": OWN}
        mock.messages[LID][:0] = [
            row("OWN-OUT", True, Sender=OWN.replace("@", ":2@"), SenderAlt=jid(SELF)),
            row("OWN-IN", RecipientAlt=OWN),
            row("OTHER-OUT", True, Sender=UNKNOWN),
            row("PEER-OUT", True, Sender=LID),
            row("WRONG-ALT", True, Sender=OWN, SenderAlt=jid(OTHER))]
        result = sync(call, mock, auth)
        assert result["linked"] == 2, result
        assert {m["text"]: m["outgoing"] for m in history()} == {
            "IN": False, "OUT": True, "LATE": False, "OWN-OUT": True, "OWN-IN": False}
        mock.details["me"]["lid"] = LID
        mock.messages[LID].insert(0, row("SELF-AS-PEER"))
        result = sync(call, mock, auth)
        assert result["linked"] == 0 and len(history()) == 5, result
        mock.details = {"engine": {"engine": "NOWEB"}, "config": {"noweb": {"store": {"enabled": False}}}}
        ticket, info = probe(call, mock, auth)
        assert info["storeDisabled"] and info["engine"] == "NOWEB"
        call("device.stop", ticket=ticket)


if __name__ == "__main__":
    check()
    print("PASS GOWS private history, direction, bidirectional LID checks, remap, replay and NOWEB storage")
