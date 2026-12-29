using System.Text;

namespace Nexus.Windows;

// This file belongs to the local installation, outside both workspace.db and
// the browser profiles. It carries no session, device or messaging grants.
internal static class WorkbenchMode
{
    const string FileName="workbench.mode";
    static string Content(ChatMode mode)=>"WSNexus.Workbench/1 "+WorkbenchSettings.Name(mode);

    internal static WorkbenchSettings Open(string folder)
    {
        var current=Read(folder,out bool invalid);
        return new(current,mode=>Save(folder,mode),invalid);
    }

    internal static ChatMode Read(string folder)=>Read(folder,out _);
    static ChatMode Read(string folder,out bool invalid)
    {
        invalid=false;
        try
        {
            var file=new FileInfo(Path.Combine(folder,FileName));
            if(!file.Exists)return ChatMode.Chrome;
            if(file.Length<=64 && !file.Attributes.HasFlag(FileAttributes.ReparsePoint))
            {
                var saved=File.ReadAllText(file.FullName,Encoding.ASCII);
                if(saved==Content(ChatMode.Direct))return ChatMode.Direct;
                if(saved==Content(ChatMode.Chrome))return ChatMode.Chrome;
            }
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException) { }
        invalid=true;
        return ChatMode.Chrome;
    }

    static void Save(string folder,ChatMode mode)
    {
        var path=Path.Combine(folder,FileName);
        var stage=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try
        {
            using(var file=File.Open(stage,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                file.Write(Encoding.ASCII.GetBytes(Content(mode)));
                file.Flush(flushToDisk:true);
            }
            File.Move(stage,path,overwrite:true);
        }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException)
        {
            try { File.Delete(stage); } catch(Exception) { }
            throw new InvalidOperationException("无法保存工作台设置，请检查本机存储空间和工作区目录权限。",e);
        }
    }

    // A trusted click includes keyboard activation of an enabled button. The
    // host consumes this one-shot confirmation, never a flag from the RPC.
    internal static string Script(ChatMode mode)=>"""
        Object.defineProperty(window,'nexusBackupPicker',{value:true});
        (() => {
          let action='', time=0;
          document.addEventListener('click', e => {
            const button=e.isTrusted && e.target.closest('button[data-nexus-workbench-mode]:enabled');
            action=button ? button.dataset.nexusWorkbenchMode : '';
            time=performance.now();
          },true);
          Object.defineProperty(window,'nexusTakeModeGesture',{value:()=>{
            const value=action;
            action='';
            return document.hasFocus() && performance.now()-time<3000 ? value : '';
          }});
        })();
        """ + (mode==ChatMode.Chrome ? """
        Object.defineProperty(window,'nexusWorkbenchMode',{value:'chrome'});
        Object.defineProperty(window,'nexusWhatsAppWeb',{value:true});
        Object.defineProperty(window,'nexusChromeChat',{value:true});
        Object.defineProperty(window,'nexusWebCache',{value:true});
        """ : "Object.defineProperty(window,'nexusWorkbenchMode',{value:'direct'});");
}
