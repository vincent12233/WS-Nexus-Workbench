using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Nexus;

public static class ReplyLanguageChecks
{
    public static void Run(SqliteConnection db)
    {
        static void Check(bool ok,string label)
        {
            if(!ok) throw new Exception("回复语言检查失败 · "+label);
        }
        foreach(var (expected,texts) in new (string,string[])[]{
            ("印地语",["नमस्ते","मुझे जानकारी चाहिए ok"]),("印地语",["मुझे demo account के बारे में जानकारी चाहिए"]),("乌尔都语",["آپ کیسے ہیں؟ ٹھیک ہے"]),("阿拉伯语",["مرحبا كيف حالك"]),
            ("波斯语",["سلام چطوری، گفتم"]),("乌克兰语",["Привіт, як справи"]),("俄语",["Здравствуйте"]),("韩语",["안녕하세요"]),
            ("日语",["今日は投資の話を聞きたいです"]),("中文",["我想了解一下"]),("越南语",["Tôi muốn biết thêm về đầu tư được không"]),
            ("英语",["How are you","What is the minimum for this"]),("印地语（拉丁字母）",["Aap kaise hain","mujhe nahi pata kya karna hai"]),
            ("西班牙语",["Hola, quiero saber cuánto cuesta","gracias por la ayuda, está muy bien"]),
            // Short, name-only, number-only and mixed samples stay undecided.
            ("",["ok"]),("",["35"]),("",["Rahul Sharma"]),("",["https://the.is/what/you","the@is.are"]),
            ("",["नमस्ते दोस्त","Здравствуйте друг"]),("",[])
        })Check(Assistant.DetectLanguage(texts)==expected,string.Join(" / ",texts)+" → "+Assistant.DetectLanguage(texts));

        const string account="C",model="TeamoRouter / test-model";
        var sql=new ModuleDb(db);
        JsonElement A(string op,object args)=>JsonSerializer.SerializeToElement(
            Assistant.Run(db,"assistant."+op,JsonSerializer.SerializeToElement(args)),new JsonSerializerOptions(JsonSerializerDefaults.Web));
        JsonElement W(string op,object args)=>JsonSerializer.SerializeToElement(
            Workspace.Run(db,"workspace."+op,JsonSerializer.SerializeToElement(args)),new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var person=Fixtures.Customer(db,new {account,name="回复语言",phone="0962000178"});
        int threadId=person.Int("threadId"),customerId=person.Int("id");
        void Authorize(string language)=>A("authorize",new {account,model=true,language});
        JsonElement Inline(int messageId=0,string op="")=>A("inlineTranslation",new {threadId,customerId,account,messageId,op});
        (string,string) Suggested(){var r=Inline(op:"language");return (r.Text("language"),r.Text("basis"));}
        int Write(string text,bool outgoing)
        {
            W("record",new {threadId,outgoing,text});
            return (int)sql.Id("SELECT max(id) FROM ws_message WHERE thread=$p0",threadId);
        }

        Authorize("中文");
        Write("你好，请问在吗",true);
        Check(Suggested()==("",""),"没有客户来信时不猜测，也不按助理自己的文字判断");
        int letter=Write("मुझे निवेश के बारे में जानकारी चाहिए",false);
        Check(Suggested()==("印地语","按客户近期来信推测"),"回复语言取客户语言，不再沿用来信译入的中文");
        Check(Inline(letter).Text("language")=="中文" && Inline(letter).Text("basis")=="","客户来信仍译为账号语言");
        Authorize("英语");
        Check(Suggested()==("英语","沿用助理设置的目标语言"),"已指定外语的账号保持原设置");
        Authorize("中文");

        const string draft="最低入金 5000";
        W("draft",new {threadId,text=draft});
        var ask=new {threadId,customerId,account,model,mode="翻译",prompt="翻译为英语\n"+draft,useDraft=true};
        int id=A("request",new {ask.threadId,ask.customerId,ask.account,ask.model,ask.mode,ask.prompt,ask.useDraft,confirmed=true,preview=A("preview",ask)}).Int("id");
        Check(Suggested().Item1=="印地语","未核对的请求不改变建议语言");
        JsonElement Step(string op,object? file=null,string? reviewed=null)=>A("replyFile",reviewed==null?
            new {id,op,file,threadId}:new {id,op,file,threadId,reviewed});
        var reply=JsonSerializer.Deserialize<Dictionary<string,object>>(Step("export"))!;
        reply["answer"]="Minimum deposit 5000";
        Step("import",reply);
        Check(A("requests",new {threadId}).GetProperty("rows")[0].Text("original")==draft,"核对答复时可对照原稿");
        Step("approve",reviewed:"The minimum deposit is 5000");
        Step("apply");
        Check(Suggested()==("英语","沿用本会话上次核对的语言"),"人工核对过的语言优先");
        Check(W("thread",new {threadId}).Text("draft")=="The minimum deposit is 5000","只写草稿");
        W("draft",new {threadId,text="",expectedDraft="The minimum deposit is 5000"});

        int sent=Write("The minimum deposit is 5000",true);
        var item=Inline(sent);
        Check(item.Text("suggestion")==draft && item.Flag("fromDraft") && item.Text("translation")=="","已发回复带入翻译前的原稿，保存前不写入");
        var rows=A("translations",new {threadId,customerId,messageId=sent}).GetProperty("rows");
        Check(rows[0].Text("suggestion")==draft,"批量核对使用同一原稿");
        int incoming=Write("The minimum deposit is 5000",false);
        Check(Inline(incoming).Text("suggestion")=="" && !Inline(incoming).Flag("fromDraft"),"客户来信不使用回复原稿");

        // Two different drafts behind the same sent text are ambiguous.
        var stored=(string)sql.Scalar("SELECT context FROM as_request WHERE id=$p0",id)!;
        var copy=System.Text.Json.Nodes.JsonNode.Parse(stored[stored.IndexOf('\n')..])!;
        copy["Draft"]="另一份原稿";
        sql.Exec("""
            INSERT INTO as_request(thread,account,mode,prompt,context,answer,status,model)
            SELECT thread,account,mode,prompt,$p1,answer,status,model FROM as_request WHERE id=$p0
            """,id,stored[..(stored.IndexOf('\n')+1)]+copy.ToJsonString());
        Check(Inline(sent).Text("suggestion")=="","同一译文对应不同原稿时不带入");
        var other=Fixtures.Customer(db,new {account,name="另一位客户",phone="0962000179"});
        W("record",new {threadId=other.Int("threadId"),outgoing=true,text="The minimum deposit is 5000"});
        var separate=A("inlineTranslation",new {threadId=other.Int("threadId"),customerId=other.Int("id"),account,
            messageId=(int)sql.Id("SELECT max(id) FROM ws_message WHERE thread=$p0",other.Int("threadId"))});
        Check(separate.Text("suggestion")=="","原稿不跨会话使用");
        Authorize("中文");
        sql.Exec("UPDATE ws_customer SET phone='0962000180' WHERE id=$p0",customerId);
        Check(Inline(op:"language").Text("basis")!="沿用本会话上次核对的语言","更换号码后不沿用旧身份的语言");
    }
}
