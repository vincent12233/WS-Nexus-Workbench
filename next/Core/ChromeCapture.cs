using System.Text.Json;

namespace Nexus;

// Applied before both the local history commands and the device dispatcher.
// The monitor has separate groupSync grants and never shares a messaging job.
internal static class ChromeCapture
{
    internal const string ReadOnly="采集记录只供查阅。请在 Google Chrome 的 WhatsApp 窗口中收发和阅读消息。";

    // Old pages may submit a combined grant during QR pairing. Both Windows
    // modes preserve the receive scope, never outbound or visible-read grants.
    internal static JsonElement ReceiveOnly(JsonElement args)=>
        JsonSerializer.SerializeToElement(args.EnumerateObject()
            .Where(p=>p.Name is not ("send" or "sendFiles" or "autoRead"))
            .ToDictionary(p=>p.Name,p=>p.Value));

    internal static JsonElement Enforce(string action,JsonElement args,string reason=ReadOnly)
    {
        if(action is "device.start" or "seat.watchAll")return ReceiveOnly(args);

        bool blocked=action switch
        {
            "device.enableMessaging" or "device.enableSend" or "seat.prepare" or "seat.send" or "seat.resolve" or
                "seat.changePrepare" or "seat.changeStart" => true,
            "workspace.manageChat" or "workspace.read" or "workspace.record" or "workspace.draft" or "workspace.attachDraft" or
                "assistant.waitingRead" or "assistant.waitingDraft" => true,
            "workspace.start" => args.TryGetProperty("document",out _),
            "workspace.recovery" => args.Text("op") is "save" or "discard" or "restore",
            "assistant.room" => args.Text("op") is "create" or "read" or "draft" or "record" or "star" or "pin",
            "assistant.file" => args.Flag("draft") ? args.Flag("remove") : args.Int("id")<=0,
            "assistant.message" => args.Text("op") is not ("phrase" or "removePhrase"),
            // Translation annotations may be saved alongside an existing message.
            // A zero message id instead means "replace the reply draft".
            "assistant.inlineTranslation" => args.Int("messageId")==0 && args.Text("op") is "save" or "clear",
            "assistant.replyFile" => args.Text("op") is "apply" or "restore" || args.TryGetProperty("append",out _),
            _ => action.StartsWith("send.",StringComparison.Ordinal) && action!="send.poll"
        };
        if(blocked)throw new InvalidOperationException(reason);
        return args;
    }
}
