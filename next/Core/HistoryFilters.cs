using System.Text.Json;

namespace Nexus;

// Shared message-category predicates for stored threads, unfiled private
// messages and support/VIP room history. A category is always applied before
// paging; attachment bodies are never read just to classify a row.
internal static class HistoryFilters
{
    internal static (string Kind,string Media) Parse(JsonElement args)
    {
        var kind=args.Text("kind",20);
        var media=args.Text("media",20);
        if(kind is "image" or "video" or "audio" or "document")
        {
            media=kind;
            kind="file";
        }
        if(kind=="file" && media is not ("" or "image" or "video" or "audio" or "document"))
            throw new ArgumentException("请选择有效的历史附件类型。");
        if(kind is not ("" or "file" or "link" or "star" or "pin"))
            throw new ArgumentException("请选择有效的历史消息分类。");
        return (kind,media);
    }

    // Keep the classification identical for ws_message, as_pending and
    // as_room_message attachments.
    internal static string MediaColumn(string filename) => $"""
        CASE
            WHEN lower(substr(coalesce({filename},''),-4)) IN ('.png','.jpg','.gif') OR lower(substr(coalesce({filename},''),-5)) IN ('.jpeg','.webp') THEN 'image'
            WHEN lower(substr(coalesce({filename},''),-4))='.mp4' THEN 'video'
            WHEN lower(substr(coalesce({filename},''),-4)) IN ('.wav','.mp3','.m4a','.ogg') OR lower(substr(coalesce({filename},''),-5))='.opus' THEN 'audio'
            ELSE 'document' END
        """;

    internal static string Link(string body) => $"""
        (instr(lower(coalesce({body},'')),'://')>0
         OR instr(lower(coalesce({body},'')),'www.')>0
         OR instr(lower(coalesce({body},'')),'wa.me/')>0
         OR instr(lower(coalesce({body},'')),'chat.whatsapp.com/')>0
         OR instr(lower(coalesce({body},'')),'t.me/')>0)
        """;

    internal static string Match(string kind,string media,string attachment,string filename,string body)
    {
        if(kind=="file")
            return media==""?$"({attachment} IS NOT NULL)":
                $"({attachment} IS NOT NULL AND {MediaColumn(filename)}='{media}')";
        if(kind=="link")return Link(body);
        if(kind is "star" or "pin")return "1=0";
        return "1";
    }
}
