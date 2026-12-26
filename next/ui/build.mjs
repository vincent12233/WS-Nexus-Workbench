import { fileURLToPath } from 'node:url'
import Icons from 'unplugin-icons/esbuild'
import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'

const react=fileURLToPath(new URL('library/react.js',import.meta.url))

async function bundle(entry) {
  const { outputFiles, metafile } = await build({
    entryPoints: [entry], outdir: 'dist', bundle: true, write: false,
    jsx: 'automatic', jsxImportSource: 'preact', minify: true, metafile: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: {
      'preact/jsx-runtime': fileURLToPath(import.meta.resolve('preact/jsx-runtime')),
      react, 'react/jsx-runtime': react, 'react/jsx-dev-runtime': react, 'react-dom': react, 'react-dom/client': 'preact/compat/client'
    },
    plugins: [Icons({
      defaultClass: 'glyph',
      compiler: {
        extension: 'jsx',
        compiler: svg => `export default props => ${svg.replace('<svg', '<svg aria-hidden="true" {...props}')}`
      }
    })],
    loader: { '.jpg': 'dataurl', '.woff2': 'dataurl' }
  })
  // The last node_modules segment names the package, also for nested copies.
  const packages=new Set()
  for(const input of Object.keys(metafile.inputs)) {
    const found=input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
    if(found) packages.add(found[1])
  }
  return {packages, content: ext => outputFiles.find(file => file.path.endsWith(ext)).text}
}

// Every package that reached a page ships with its own licence text.
async function notices(packages) {
  const texts=[]
  for(const folder of [...packages].sort()) {
    const file=(await readdir(folder)).find(name=>/^licen[cs]e(\.|$)/i.test(name))
    const info=JSON.parse(await readFile(folder+'/package.json','utf8'))
    if(!['MIT','ISC','Apache-2.0','0BSD','BSD-3-Clause','OFL-1.1'].includes(info.license)) throw new Error('许可证需要核对：'+info.name)
    texts.push(info.name+' '+info.version+' ('+info.license+')\n'+(file?await readFile(folder+'/'+file,'utf8'):''))
  }
  // HTML comments may not contain a double hyphen.
  return [...texts,await readFile('third-party.txt','utf8')].join('\n').replaceAll('--','- -')
}
await mkdir('dist', {recursive: true})
for (const [entry,filename,title] of [['app.jsx','WS-Nexus','本地工作台'],['phone.jsx','WS-Nexus-Mobile','手机工作台']]) {
  const {content,packages}=await bundle(entry)
  await writeFile('dist/'+filename+'.html', `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; media-src blob:; font-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>WS Nexus · ${title}</title>
<style>${content('.css')}</style>
</head>
<body><div id="app"></div><script>${content('.js')}</script></body>
<!-- ${await notices(packages)} -->
</html>`)
}
