using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Nexus;

// Participating group headers and the scoped v2 participant list.
// Never derive a phone from a group key or an opaque @lid.
internal sealed partial class WahaClient
{
    internal sealed record GroupHeader(string group,string title);
    internal sealed record GroupMember(string identity,string phone,string role,
        [property:JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)]string? name,
        [property:JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)]string? photo);

    internal static GroupMember MemberInfo(JsonElement row,string identity,string phone,string role)
    {
        var name=MemberName(row,phone);
        var photo=MemberPhoto(row);
        return new(identity,phone,role,name==""?null:name,photo==""?null:photo);
    }
    internal sealed record Headers(GroupHeader[] Rows,int Count,
        [property:JsonIgnore] Dictionary<string,string>? Pictures=null);
    internal sealed record Roster(GroupMember[] Rows,int Skipped);
    internal sealed class RosterUnavailable(bool retry,string message):Failure(message)
    {
        internal bool Retry=>retry;
    }

    internal async Task SetPosting(string me,string group,bool adminsOnly,CancellationToken token)
    {
        if(!GroupsCatalog.GroupId(group))throw new Failure("请核对完整群编号。");
        var path=session+"/groups/"+Uri.EscapeDataString(group)+"/settings/security/messages-admin-only";
        await Read(async ct=>{
            await RequireSameSession(me,ct).ConfigureAwait(false);
            return true;
        },token).ConfigureAwait(false);
        await Post(path,new {adminsOnly},async (_,ct)=>{
            using var doc=await Get(path,4096,ct).ConfigureAwait(false);
            if(Field(doc.RootElement,"adminsOnly").ValueKind!=(adminsOnly?JsonValueKind.True:JsonValueKind.False))
                throw InvalidResponse();
            await RequireSameSession(me,ct).ConfigureAwait(false);
            return true;
        },"未能确认群发言权限，请在手机中核对。",token,method:HttpMethod.Put).ConfigureAwait(false);
    }

    static string GroupAddress(JsonElement value)
    {
        if(value.ValueKind==JsonValueKind.String)return value.GetString()!;
        var serial=Text(value,"_serialized");
        var user=Text(value,"user");
        var server=Text(value,"server");
        if(user=="" || server=="")return serial;
        var full=user+"@"+server;
        return serial=="" || serial==full ? full : "";
    }

    // The picture endpoint normally returns a remote URL. Never follow one or
    // expose it to the UI. Only an explicit empty picture can clear a cached image.
    static string? InlineGroupPicture(JsonElement row)
    {
        const int limit=512*1024;
        foreach(var key in new[]{"picture","photo","profilePictureURL","profilePictureUrl"})
        {
            var value=Field(row,key);
            if(value.ValueKind==JsonValueKind.Object)value=Field(value,"url");
            if(value.ValueKind==JsonValueKind.Null)return "";
            if(value.ValueKind!=JsonValueKind.String)continue;
            var source=value.GetString()!;
            if(source=="")return "";
            if(source.Length>4*((limit+2)/3)+24 ||
                !(source.StartsWith("data:image/png;base64,",StringComparison.OrdinalIgnoreCase)
                || source.StartsWith("data:image/jpeg;base64,",StringComparison.OrdinalIgnoreCase)))continue;
            try { return ContactImage(source[(source.IndexOf(',')+1)..],source[5..source.IndexOf(';')],limit); }
            catch(Exception ex) when(ex is FormatException or InvalidOperationException) { }
        }
        return null;
    }

    internal Task<Headers> GroupHeaders(string me,int offset,CancellationToken token,
        IReadOnlySet<string>? pictureGroups=null)=>Read(async ct=>{
        await RequireSameSession(me,ct).ConfigureAwait(false);
        string path=FormattableString.Invariant($"{session}/groups?exclude=participants&limit=100&offset={offset}&sortBy=id&sortOrder=asc");
        using var doc=await Get(path,4*1024*1024,ct).ConfigureAwait(false);
        var root=doc.RootElement;
        var rows=new List<GroupHeader>();
        Dictionary<string,string>? pictures=null;
        var count=0;
        void Add(JsonElement item,string key="")
        {
            var id=GroupAddress(Field(item,"id"));
            if(id=="" && !Present(Field(item,"id")))id=key;
            var title=Text(item,"subject");
            if(title=="")title=Text(item,"name");
            title=title.Trim();
            count++;
            if(key!=""&&key!=id || !GroupsCatalog.GroupId(id) || title.Length is 0 or >120 ||
               title==id || title.Any(char.IsControl))return;
            rows.Add(new(id,GroupsCatalog.Title(title)));
            if(pictureGroups?.Contains(id)==true && InlineGroupPicture(item) is {} image)
                (pictures??=new(StringComparer.Ordinal))[id]=image;
        }
        if(root.ValueKind==JsonValueKind.Array)
            foreach(var item in root.EnumerateArray())Add(item);
        else if(root.ValueKind==JsonValueKind.Object)
            foreach(var entry in root.EnumerateObject())Add(entry.Value,entry.Name);
        else throw InvalidResponse();
        if(count>100 || count>0 && rows.Count==0)throw new InvalidOperationException("没有可核实的分页群目录，请检查 WAHA 版本。");
        await RequireSameSession(me,ct).ConfigureAwait(false);
        return new Headers(rows.ToArray(),count,pictures);
    },token);

    async Task<JsonDocument> RosterPage(string me,string group,CancellationToken ct)
    {
        try
        {
            return await Get(session+"/groups/"+Uri.EscapeDataString(group)+"/participants/v2",4*1024*1024,ct).ConfigureAwait(false);
        }
        catch(Failure ex) when(ex is MissingSession or Transient and not Throttled)
        {
            // A group can disappear between the directory and the roster read.
            // Isolate this endpoint only after confirming the original login.
            await RequireSameSession(me,ct).ConfigureAwait(false);
            throw new RosterUnavailable(ex is Transient,ex.Message);
        }
    }

    internal Task<Roster> GroupRoster(string me,string group,CancellationToken token)=>Read(async ct=>{
        if(!GroupsCatalog.GroupId(group))throw InvalidResponse();
        await RequireSameSession(me,ct).ConfigureAwait(false);
        using var doc=await RosterPage(me,group,ct).ConfigureAwait(false);
        var list=doc.RootElement;
        if(list.ValueKind!=JsonValueKind.Array || list.GetArrayLength()>10000)throw InvalidResponse();
        var unique=new Dictionary<(string,string,string),GroupMember>();
        foreach(var item in list.EnumerateArray())
        {
            var member=ParseGroupMember(item,me);
            if(member!=null)unique.TryAdd((member.identity,member.phone,member.role),member);
        }
        var rows=unique.Values;
        if(rows.GroupBy(m=>m.identity).Any(g=>g.Select(m=>m.role).Distinct().Count()>1))
            throw new Failure("同一成员同时出现多个角色，未写入这份名册。请重新核对。");
        await RequireSameSession(me,ct).ConfigureAwait(false);
        return new Roster(rows.OrderBy(m=>m.identity,StringComparer.Ordinal)
            .ThenBy(m=>m.phone,StringComparer.Ordinal).ThenBy(m=>m.role,StringComparer.Ordinal).ToArray(),
            list.GetArrayLength()-rows.Count);
    },token);

    static GroupMember? ParseGroupMember(JsonElement item,string me,bool leaving=false)
    {
        var id=GroupAddress(Field(item,"id"));
        var role=Text(item,"role") switch {
            "participant"=>"member","admin"=>"admin","superadmin"=>"owner",_=>""
        };
        var peer=Jid(id);
        bool opaque=Regex.IsMatch(id,@"\A[0-9]{1,22}@lid\z");
        if(role=="" && !(leaving && Text(item,"role")=="left") || peer.Phone==""&&!opaque)return null;
        string phone=peer.Phone;
        foreach(string field in new[]{"pn","phoneNumber"})
        {
            var stated=Field(item,field);
            if(!Present(stated))continue;
            string explicitNumber=Address(stated).Phone;
            if(explicitNumber=="" || phone!=""&&phone!=explicitNumber)return null;
            phone=explicitNumber;
        }
        if(phone==me || phone!=""&&Registry.PhoneError(phone)!="")return null;
        return MemberInfo(item,opaque?id:phone[1..]+"@s.whatsapp.net",phone,leaving?"":role);
    }
}
