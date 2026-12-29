namespace Nexus.Windows;

// This host always renders the local chat UI. Leave any preference written by
// an older installation untouched, including an explicit Chrome selection.
internal static class WorkbenchMode
{
    internal static WorkbenchSettings Open()=>new(ChatMode.Direct,save:null);

    internal const string DirectScript="Object.defineProperty(window,'nexusWorkbenchMode',{value:'direct'});";
    internal const string Script="Object.defineProperty(window,'nexusBackupPicker',{value:true});"+DirectScript;
}
