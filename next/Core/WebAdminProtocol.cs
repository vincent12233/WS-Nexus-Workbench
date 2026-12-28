using System.Text.Json;
using System.Text.Json.Serialization;

namespace Nexus.WebProtocol;

// Explicit allowlist shared by the two processes. Never serialize a workspace, a
// device job, or even a full desk_options record onto the management channel.
internal sealed record Preferences(int Idle,bool Notifications,bool CloseToTray,string Theme,bool Compact)
{
    public bool Valid()=>Idle is 0 or 5 or 15 or 30 or 60 && Theme is "system" or "dark" or "light";
}

internal sealed record RoleStats(string Role,int Total,int Online,int Paired,int Authorized)
{
    public bool Valid()=>Role is "assistant" or "support" or "vip" or "third" or "monitor" &&
        Total is >=0 and <=100000 && Online>=0 && Online<=Total && Paired>=0 && Paired<=Total &&
        Authorized>=0 && Authorized<=Total;
}

// Counts only. Session counters and daily records intentionally use independent windows.
internal sealed record ChannelStats(string Role,long Live,long Recovered,long Imported,long PendingSend,
    long PendingRead,long UnconfirmedRead,long ReviewWindows,int? LastLiveMinutes)
{
    public bool Valid()=>Role is "assistant" or "support" or "vip" or "third" &&
        Live>=0 && Recovered>=0 && Imported>=0 && PendingSend>=0 && PendingRead>=0 &&
        UnconfirmedRead>=0 && ReviewWindows>=0 && LastLiveMinutes is null or >=0;
}

internal sealed record Entitlement(string Company,string Plan,int? MaxDevices,DateTimeOffset? ExpiresAt,int GraceHours)
{
    public bool Valid()=>Company is {Length:>0 and <=64} && Plan is {Length:>0 and <=40} &&
        !Company.Any(char.IsControl) && !Plan.Any(char.IsControl) &&
        MaxDevices is null or >0 and <=100000 && GraceHours is >=0 and <=720 && ExpiresAt?.Year is null or <=9998;
}

internal sealed record Snapshot(string Version,string Platform,long Received,long Sent,long ManagedBytes,
    long DatabaseBytes,RoleStats[] Accounts,int BackupMinutes,bool Automation,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] ChannelStats[]? Channels=null)
{
    public bool Valid()=>Version is {Length:>=5 and <=24} && Version.Split('.') is {Length:3} parts &&
        parts.All(s=>s.Length is >0 and <=6 && s.All(char.IsAsciiDigit)) &&
        Platform is "windows" or "mac" or "linux" && Received>=0 && Sent>=0 && ManagedBytes>=0 &&
        DatabaseBytes>=0 && BackupMinutes>=0 && Accounts is {Length:<=5} &&
        Accounts.All(r=>r!=null && r.Valid()) && Accounts.DistinctBy(r=>r.Role).Count()==Accounts.Length &&
        (Channels==null || Channels.Length<=4 && Channels.All(c=>c!=null && c.Valid()) &&
            Channels.DistinctBy(c=>c.Role).Count()==Channels.Length);
}

internal sealed record Enrollment(string Code,Snapshot Status,Preferences Settings);
internal sealed record Report(Snapshot Status,int ReportedRevision);
internal sealed record Paired(string Token,int Revision,Preferences Settings,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] Entitlement? License=null);
internal sealed record Policy(int Revision,Preferences Settings,
    [property: JsonIgnore(Condition=JsonIgnoreCondition.WhenWritingNull)] Entitlement? License=null);

internal static class Wire
{
    internal static readonly JsonSerializerOptions Json=new() {
        PropertyNamingPolicy=JsonNamingPolicy.CamelCase, UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,
        RespectRequiredConstructorParameters=true, RespectNullableAnnotations=true,
        AllowDuplicateProperties=false, MaxDepth=8
    };

    internal static bool Secret(string? s,int length)=>s?.Length==length &&
        s.All(c=>char.IsAsciiLetterOrDigit(c) || c is '-' or '_');
}
