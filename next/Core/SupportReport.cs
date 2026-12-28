using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Nexus;

internal sealed partial class DeviceImport
{
    // A separate allowlist, never a redacted dump of Progress(), a log or the database.
    // Keep named sessions and individual message keys out of both preview and export.
    internal string SupportReport(SqliteConnection db)
    {
        var report=new StringBuilder();
        report.AppendLine($"WS Nexus · 售后诊断 · {typeof(DeviceImport).Assembly.GetName().Version?.ToString(3)}");
        report.AppendLine($"本机时间 {Now} · {(OperatingSystem.IsWindows()?"Windows":OperatingSystem.IsMacOS()?"macOS":"Linux")} {Environment.OSVersion.Version}");
        using(var usage=db.CreateCommand())
        {
            usage.CommandText="SELECT page_count*page_size FROM pragma_page_count, pragma_page_size";
            long bytes=Convert.ToInt64(usage.ExecuteScalar());
            report.AppendLine($"主资料库约 {(bytes+1048575)/1048576} MiB · 托管内存约 {GC.GetTotalMemory(false)/1048576} MiB");
        }
        report.AppendLine("发送和缺口来自本机记录。实时、历史和已读计数仅限当前连接，已提交不代表手机已确认。");
        var rows=JsonSerializer.SerializeToElement(SyncOverview(new ModuleDb(db),true)).GetProperty("rows");
        int index=0;
        foreach(var row in rows.EnumerateArray())
        {
            var role=row.Text("role");
            var label=role switch {"assistant"=>"助理私聊","third"=>"三方私聊","support"=>"客服群聊","vip"=>"VIP 群聊",_=>null};
            if(label==null)continue;
            var job=jobs.Values.FirstOrDefault(j=>j.Background && j.Role==role && j.Account==row.Text("account")
                && j.WebGeneration==row.GetProperty("generation").GetInt64());
            report.AppendLine();
            report.AppendLine($"#{++index} {label}");
            report.AppendLine($"发送中 {row.Int("sending")} · 结果未知 {row.Int("unconfirmed")} · 失败 {row.Int("failed")} · 待核对缺口 {row.Int("gapCount")}");
            if(job==null)report.AppendLine("未检测到接收任务");
            else job.DescribeSupport(report);
        }
        if(index==0)report.AppendLine("没有启用的消息账号");
        return report.ToString();
    }

    sealed partial class Job
    {
        public void DescribeSupport(StringBuilder report)
        {
            var c=WebCounters();
            var state=Restoring?"重连中":phase switch {
                "waiting" or "online"=>"在线","syncing"=>"同步中","reconnecting"=>"重连中",
                "offline" or "done"=>"已停止",_=>"准备中"};
            report.AppendLine($"{(Native?"原生":Direct?"网页":"WAHA")} · {state} · 重试 {retries} · 手动发送{(send?"已启用":"未启用")}");
            report.AppendLine($"实时 {c.Live} · 历史 {c.Recovered} · 最近实时新增{(c.Last is int m?$"距今 {m} 分钟":"暂无记录")} · 历史排队 {direct?.HistoryQueued??0}");
            report.AppendLine($"去重 {duplicate} · 媒体异常 {direct?.MediaIssues??client?.MediaIssues??0} · 群接收范围 {rooms?.Watching.Count??0}");
            report.AppendLine($"已读回传{(AutoRead?"已启用":"未启用")} · 排队 {c.Pending} · 已提交 {Interlocked.Read(ref readSubmitted)} · 未确认 {c.Unconfirmed}");
        }
    }
}
