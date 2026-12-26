using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DeviceImport
{
    internal sealed record PendingPrivate(string Phone,WahaClient.Message Message);
    internal sealed record PendingRoom(int Room,string Jid,WahaClient.RoomMessage Message);
    internal sealed record TextBatch(PendingPrivate[] Private,PendingRoom[] Rooms);

    // A checkpoint covers only already-authorized live text on the way to a DB transaction.
    // A fresh authorization gets a new epoch, even if it uses the same account and phone.
    // No decrypted local paths, device credentials or authority to send are serialized.
    internal static string CheckpointFile(string folder)=>Path.Combine(folder,"incoming.sealed");
    sealed partial class Job
    {
        Guid receiveEpoch=Guid.NewGuid();
        bool replayPending;
        int replayed,replayDuplicates;
        object BatchScope()=>new {purpose="inbound-text-v1",access,receiveEpoch};
        string BatchPath(SqliteConnection db)=>CheckpointFile(DirectClient.Folder(db,Account,access.Generation));

        string? StageText(SqliteConnection db,TextBatch batch)
        {
            if(!AutoResume || Native || receiveEpoch==Guid.Empty || batch.Private.Length+batch.Rooms.Length==0)return null;
            var file=BatchPath(db);
            SavePlan(db,BatchScope(),file,batch);
            return file;
        }

        void RecoverText(SqliteConnection db)
        {
            if(!replayPending || !AutoResume || direct==null || direct.Status!="WORKING" ||
                rooms!=null && !Ready(rooms))return;
            string path=BatchPath(db);
            if(!File.Exists(path)){replayPending=false;return;}
            var batch=LoadPlan<TextBatch>(db,BatchScope(),path);
            if(batch==null)
            {
                RunLog.Write(db.DataSource,"receiver.checkpoint",$"role={Role} status=rejected");
                throw new InvalidOperationException("无法核对上次未写入的消息，请对照手机后手动重新连接。");
            }
            using var tx=db.BeginTransaction();
            var sql=new ModuleDb(db,tx);
            Validate(sql);
            int inserted=0,duplicates=0,filtered=0,conflicts=0;
            int before=linked+pending;
            int priorDuplicates=duplicate;
            if(rooms==null)
            {
                foreach(var group in batch.Private.GroupBy(x=>x.Phone))
                {
                    if(!Allowed(sql,group.Key))continue;
                    var rows=group.Select(x=>x.Message).Where(x=>!x.Archived || includeArchived).ToArray();
                    if(rows.Length==0)continue;
                    visited.Add(group.Key);
                    SavePage(sql,new(group.Key[1..]+"@c.us",group.Key,null),new(rows,rows.Length,0,0,""));
                }
            }
            else
            {
                foreach(var group in batch.Rooms.GroupBy(x=>(x.Room,x.Jid)))
                {
                    if(!rooms.Watching.TryGetValue(group.Key.Room,out var grant) || grant.Group.group!=group.Key.Jid ||
                        !rooms.Catalog.TryGetValue(group.Key.Jid,out var header) || header!=grant.Group)continue;
                    var link=SeatOnline.Read(sql,rooms.Seat,grant.Id);
                    if(link.Jid!=group.Key.Jid)continue;
                    // Save uses the original external ID and rechecks current exclusions.
                    var count=SeatOnline.Save(sql,rooms.Seat,link,group.Select(x=>x.Message),grant.Since,
                        onConflict:id=>{
                            direct.GroupGap=true;
                            direct.ReadConflict(link.Jid,id);
                            conflicts++;
                        });
                    inserted+=count.added;
                    duplicates+=count.duplicate;
                    filtered+=count.skipped;
                }
            }
            tx.Commit();
            // Report the same committed totals as the live drain. A crash
            // between commit and unlink replays a duplicate, never a new arrival.
            if(rooms==null)completed=visited.Count;
            else
            {
                NoteRoomConflicts(rooms,conflicts);
                linked+=inserted;
                duplicate+=duplicates;
                skipped+=filtered;
                liveReceived+=inserted;
                if(inserted>0)lastLive=Now;
            }
            added=linked+pending;
            replayed+=added-before;
            replayDuplicates+=duplicate-priorDuplicates;
            if(added>before)lastComplete=Now;
            Committed=true;
            File.Delete(path);
            replayPending=false;
            RunLog.Write(db.DataSource,"receiver.checkpoint",$"role={Role} status=replayed");
        }
    }
}
