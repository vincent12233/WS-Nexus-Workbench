// Ant Design (MIT) themed from the same palettes as style.css.
import {ConfigProvider,theme} from 'antd'
import zh from 'antd/locale/zh_CN'

const palettes={
  pine:{okWash:'#def6ef',alertWash:'#fff0e7',accent:'#4845c4',ink:'#192238',quiet:'#59677e',rule:'#e1e6ef',border:'#cbd3e1',rail:'#f3f5f9',paper:'#fff',warm:'#d9601f',alert:'#ac3818',success:'#087355'},
  'pine dark':{okWash:'#10443f',alertWash:'#422c2d',accent:'#888af5',link:'#babbff',ink:'#f0f3ff',quiet:'#a8b3ce',rule:'#30394f',border:'#485471',rail:'#101522',paper:'#191f31',warm:'#ff966c',alert:'#ffac81',success:'#66d5ad'},
  berry:{okWash:'#ddf3ea',alertWash:'#fff2d9',accent:'#aa2658',ink:'#342136',quiet:'#785e6f',rule:'#f0e5e7',border:'#e5d4db',rail:'#faf5f5',paper:'#fffefd',warm:'#c06f0c',alert:'#994409',success:'#188261'},
  'berry dark':{okWash:'#173f36',alertWash:'#483222',accent:'#d4517f',link:'#ffadca',ink:'#fff5fa',quiet:'#ccb0bf',rule:'#493343',border:'#674a62',rail:'#211723',paper:'#2d1e2b',warm:'#ffba55',alert:'#ffca7b',success:'#66d5ad'}
}

// Menus must stay inside the workspace, which is removed as a whole on lock,
// and inside an open dialog, which the browser draws above everything else.
const popupRoot=node=>node?.closest?.('dialog')||document.querySelector('.shell')||document.body
const still=matchMedia('(prefers-reduced-motion: reduce)')

export function Theme({dark=false,berry=false,children}) {
  const c=palettes[(berry?'berry':'pine')+(dark?' dark':'')]
  return <ConfigProvider locale={zh} getPopupContainer={popupRoot} button={{autoInsertSpace:false}} wave={{disabled:true}} theme={{
    algorithm:dark?theme.darkAlgorithm:theme.defaultAlgorithm,
    token:{
      colorPrimary:c.accent,colorInfo:c.accent,colorLink:c.link||c.accent,colorSuccess:c.success,colorWarning:c.warm,colorError:c.alert,
      colorSuccessBg:c.okWash,colorSuccessBorder:c.okWash,colorWarningBg:c.alertWash,colorWarningBorder:c.alertWash,colorErrorBg:c.alertWash,colorErrorBorder:c.alertWash,
      colorText:c.ink,colorTextDescription:c.quiet,colorTextPlaceholder:c.quiet,colorBgContainer:c.paper,colorBgElevated:c.paper,colorBgLayout:c.rail,
      colorBorder:c.border,colorBorderSecondary:c.rule,borderRadius:9,borderRadiusLG:14,controlHeight:34,fontSize:14,fontFamily:'inherit',motion:!still.matches
    },
    components:{Button:{primaryShadow:'none',defaultShadow:'none'},Card:{headerFontSize:16,bodyPadding:20,headerPadding:20}}
  }}>{children}</ConfigProvider>
}
