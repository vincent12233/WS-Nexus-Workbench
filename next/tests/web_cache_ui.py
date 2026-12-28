"""Storage controls in offline Chromium with a synthetic native host only."""
import json
from pathlib import Path
from shutil import which
from subprocess import run
from playwright.sync_api import expect, sync_playwright


def bundle():
    # No desktop session, WebView2 profile or customer database is opened.
    script = r"""
import {build} from 'esbuild'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import Icons from 'unplugin-icons/esbuild'
const react=resolve('library/react.js')
const {outputFiles}=await build({
  stdin:{resolveDir:process.cwd(),loader:'jsx',contents:
    "import {render} from 'preact';import {call} from './api.js';"+
    "import {Maintenance} from './maintenance.jsx';import './style.css';import './modules.css';"+
    "call('session.unlock').then(()=>render(<Maintenance active target={{tab:'storage'}} notify={()=>{}}/>,document.body))"},
  jsx:'automatic',jsxImportSource:'preact',bundle:true,write:false,outdir:'dist',
  define:{'process.env.NODE_ENV':'\"production\"'},
  alias:{'preact/jsx-runtime':fileURLToPath(import.meta.resolve('preact/jsx-runtime')),react,'react/jsx-runtime':react,'react/jsx-dev-runtime':react,'react-dom':react,'react-dom/client':'preact/compat/client'},
  plugins:[Icons({defaultClass:'glyph',compiler:{extension:'jsx',compiler:svg=>'export default () => '+svg}})],
  loader:{'.jpg':'dataurl','.woff2':'dataurl'}
})
process.stdout.write(JSON.stringify(outputFiles.map(f=>[f.path.endsWith('.css')?'css':'js',f.text])))
"""
    result = run(["node", "--input-type=module", "-e", script], capture_output=True,
                 cwd=Path(__file__).resolve().parents[1] / "ui", encoding="utf8")
    assert result.returncode == 0, result.stderr
    return dict(json.loads(result.stdout))


def check():
    files = bundle()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        page = browser.new_page(offline=True)
        errors = []
        page.on("pageerror", lambda error: errors.append(error.stack))
        page.evaluate("""() => {
          let receive,config={limit:256,automatic:true},estimate,last,preview='',samples=0
          window.nexusWebCache=true
          window.removals=0
          window.chrome??={}
          window.chrome.webview={
            addEventListener:(name,cb)=>{receive=cb},
            postMessage:({id,action,args})=>{
              let result={}
              if(action==='session.unlock')result={session:'synthetic'}
              if(action==='maintenance.backups')result={rows:[],unavailable:true}
              if(action==='cache.settings')config=args
              if(action==='cache.estimate'){
                preview='native-only'
                estimate={bytes:2097152,files:2,busy:1,locked:2,unsafeFiles:3}
              }
              if(action==='cache.clear'){
                if(args.preview!==preview||!args.confirm)throw Error('Invalid plan')
                window.removals++
                preview='';estimate=null
                last={at:'10:15',files:1,bytes:1024,changed:1}
              }
              if(action.startsWith('cache.'))result={...config,last,estimate,preview,running:action==='cache.clear'}
              if(action==='cache.memory')result={hostBytes:1048576,browserBytes:1048576*(2+samples++),pages:2,reduced:1,at:'10:14'}
              queueMicrotask(()=>receive({data:{id,result}}))
            }
          }
        }""")
        page.add_style_tag(content=files["css"])
        page.add_script_tag(content=files["js"])
        storage = page.locator(".mt-storage")
        expect(storage).to_contain_text("2.00 MB")
        expect(storage).to_contain_text("3 项归属或路径无法确认")
        expect(storage).to_contain_text("1 个已调低内存目标")
        page.get_by_role("button", name="重新采样").click()
        expect(storage).to_contain_text("+1024 KB")
        limit = storage.get_by_role("spinbutton")
        save = storage.get_by_role("button", name="保存清理设置")
        limit.fill("0")
        expect(save).to_be_disabled()
        limit.fill("64")
        save.click()
        expect(storage).to_contain_text("自动清理上限 64 MB")
        for width in (1280, 550):
            page.set_viewport_size({"width": width, "height": 750})
            assert storage.evaluate("el=>el.scrollWidth<=el.clientWidth")
        clear = storage.get_by_role("button", name="清理已估算缓存")
        assert page.evaluate("window.removals")==0
        clear.click()
        expect(storage).to_contain_text("已清理 1 个文件")
        expect(storage).to_contain_text("1 项已变化")
        expect(clear).to_be_disabled()
        assert page.evaluate("window.removals")==1
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    check()
    print("PASS storage estimates, memory samples, settings validation and confirmed cleanup")
