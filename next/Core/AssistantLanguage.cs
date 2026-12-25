using System.Text;
using System.Text.RegularExpressions;

namespace Nexus;

public static partial class Assistant
{
    // Incoming text follows the account preference. A reply is read by the customer,
    // so its language is resolved per conversation and stays a suggestion the operator can edit.
    record ReplyLanguage(string Language,string Basis);

    static ReplyLanguage SuggestReplyLanguage(ModuleDb sql,int thread,string account,string identity,string preference)
    {
        var reviewed=sql.Rows("""
            SELECT prompt,context FROM as_request WHERE thread=$p0 AND account=$p1 AND mode='翻译'
            AND status IN ('已核对','已写草稿') ORDER BY id DESC LIMIT 20
            """,r=>(prompt:r.GetString(0),source:ParseSource(r.GetString(1))),thread,account)
            .Where(r=>r.source is {Kind:"会话草稿" or "输入文字"} && r.source.Identity==identity)
            .Select(r=>PromptLanguage(r.prompt)).FirstOrDefault(l=>l!="");
        if(reviewed!=null) return new(reviewed,"沿用本会话上次核对的语言");
        if(!IsChinese(preference)) return new(preference,"沿用助理设置的目标语言");
        var detected=DetectLanguage(Originals(sql,thread).Where(m=>!m.Outgoing).Select(m=>m.Text));
        return detected==""?new("",""):new(detected,"按客户近期来信推测");
    }

    // The first prompt line is written by the request form as 翻译为 + language.
    static string PromptLanguage(string prompt)
    {
        var line=prompt.Split('\n',2)[0].Trim();
        return line.StartsWith("翻译为",StringComparison.Ordinal) && line.Length is >3 and <=33?line[3..].Trim():"";
    }

    static bool IsChinese(string language) =>
        Regex.IsMatch(language,"中文|汉语|漢語|国语|國語|普通话|简体|繁體|繁体|Chinese|Mandarin",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);

    static readonly (int From,int To,string Name)[] Scripts=[
        (0x0370,0x03FF,"希腊语"),(0x0400,0x052F,"俄语"),(0x0530,0x058F,"亚美尼亚语"),(0x0590,0x05FF,"希伯来语"),
        (0x0600,0x06FF,"阿拉伯语"),(0x0750,0x077F,"阿拉伯语"),(0x0900,0x097F,"印地语"),(0x0980,0x09FF,"孟加拉语"),
        (0x0A00,0x0A7F,"旁遮普语"),(0x0A80,0x0AFF,"古吉拉特语"),(0x0B80,0x0BFF,"泰米尔语"),(0x0C00,0x0C7F,"泰卢固语"),
        (0x0C80,0x0CFF,"卡纳达语"),(0x0D00,0x0D7F,"马拉雅拉姆语"),(0x0D80,0x0DFF,"僧伽罗语"),(0x0E00,0x0E7F,"泰语"),
        (0x0E80,0x0EFF,"老挝语"),(0x1000,0x109F,"缅甸语"),(0x10A0,0x10FF,"格鲁吉亚语"),(0x1780,0x17FF,"高棉语"),
        (0x3040,0x30FF,"日语"),(0x3400,0x4DBF,"中文"),(0x4E00,0x9FFF,"中文"),(0xAC00,0xD7AF,"韩语")
    ];

    // Everyday function words only. Names, brands and greetings do not identify a language.
    static readonly (string Name,HashSet<string> Words)[] LatinWords=[
        ("英语",[.."the is are you what how when have this that with please can will your not and for my want need".Split(' ')]),
        ("西班牙语",[.."el los las una que cómo como está estoy quiero para con por gracias pero muy cuánto puedo tengo usted".Split(' ')]),
        ("葡萄牙语",[.."não você uma que como está estou quero para com obrigado obrigada mas muito quanto posso tenho isso".Split(' ')]),
        ("法语",[.."le les une est vous je pas pour avec merci mais très combien suis avez dans quoi c'est bonjour".Split(' ')]),
        ("印尼语",[.."yang saya anda tidak ini itu dengan untuk apa bisa sudah belum berapa mau dan ada kamu".Split(' ')]),
        ("印地语（拉丁字母）",[.."hai hain kya nahi nahin mujhe mera meri aap aapka kaise kitna kitne karna chahiye saal raha rahe hoon tha".Split(' ')])
    ];

    // A short or mixed sample returns nothing. The form then asks the operator to fill in the language.
    internal static string DetectLanguage(IEnumerable<string> messages)
    {
        var scripts=new Dictionary<string,int>();
        var words=new int[LatinWords.Length];
        int latin=0,vietnamese=0,total=0;
        bool urdu=false,persian=false,ukrainian=false;
        foreach(var message in messages)
        {
            var text=Regex.Replace(message.Normalize(NormalizationForm.FormC),@"\S+@\S+|https?://\S+|www\.\S+"," ");
            foreach(var rune in text.EnumerateRunes())
            {
                if(!Rune.IsLetter(rune))continue;
                total++;
                int c=rune.Value;
                if(c<0x0250 || c is >=0x1E00 and <=0x1EFF)
                {
                    latin++;
                    if(c is 0x0111 or 0x01A1 or 0x01B0 or >=0x1EA0 and <=0x1EF9)vietnamese++;
                    continue;
                }
                var name=Array.Find(Scripts,s=>c>=s.From && c<=s.To).Name;
                if(name!=null)scripts[name]=scripts.GetValueOrDefault(name)+1;
                urdu|=c is 0x0679 or 0x0688 or 0x0691 or 0x06BA or 0x06D2;
                persian|=c is 0x067E or 0x0686 or 0x0698 or 0x06AF;
                ukrainian|=c is 0x0454 or 0x0456 or 0x0457 or 0x0491;
            }
            foreach(Match word in Regex.Matches(text.ToLowerInvariant(),@"[\p{L}']+"))
                for(int i=0;i<LatinWords.Length;i++)
                    if(LatinWords[i].Words.Contains(word.Value))words[i]++;
        }
        if(total<4)return "";
        // Japanese normally mixes kana and Han.
        if(scripts.GetValueOrDefault("日语")>0 && scripts.Remove("中文",out var han))scripts["日语"]+=han;
        var (top,count)=scripts.OrderByDescending(s=>s.Value).FirstOrDefault();
        // Customers often mix English product words into their own script. Two scripts of similar size stay undecided.
        if(count*5>=total*2 && count*4>=scripts.Values.Sum()*3)
            return top switch {
                "阿拉伯语"=>urdu?"乌尔都语":persian?"波斯语":top,
                "俄语"=>ukrainian?"乌克兰语":top,
                _=>top
            };
        if(latin*10<total*6)return "";
        if(vietnamese>=3 && vietnamese*20>=latin)return "越南语";
        int best=Array.IndexOf(words,words.Max());
        return words[best]>=3 && words.Where((_,i)=>i!=best).All(n=>n*2<=words[best])?LatinWords[best].Name:"";
    }

    // The operator wrote the original draft and reviewed its translation. Offer that draft as
    // the readable text of the sent reply. It is only a suggestion and is saved after review.
    static Dictionary<string,string> SentDrafts(ModuleDb sql,int thread,IEnumerable<string> bodies)
    {
        var wanted=bodies.Select(b=>b.Trim()).ToHashSet();
        if(wanted.Count==0)return [];
        var identity=sql.Rows("""
            SELECT t.customer,c.phone,t.account FROM ws_thread t JOIN ws_customer c ON c.id=t.customer WHERE t.id=$p0
            """,r=>Identity(thread,r.GetInt32(0),r.GetString(1),r.GetString(2),Maintenance.Generation(sql,r.GetString(2))),thread).Single();
        return sql.Rows("""
            SELECT context,answer FROM as_request WHERE thread=$p0 AND mode='翻译' AND status='已写草稿'
            ORDER BY id DESC LIMIT 200
            """,r=>(source:ParseSource(r.GetString(0)),answer:r.GetString(1)),thread)
            .Where(r=>r.source is {Kind:"会话草稿"} && r.source.Identity==identity)
            .Select(r=>(sent:(r.source!.Reviewed??r.answer).Trim(),draft:r.source.Draft.Trim()))
            .Where(r=>r.draft!=r.sent && wanted.Contains(r.sent))
            .GroupBy(r=>r.sent).Where(g=>g.Select(r=>r.draft).Distinct().Count()==1)
            .ToDictionary(g=>g.Key,g=>g.First().draft);
    }
}
