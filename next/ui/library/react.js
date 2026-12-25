// React entry point for Ant Design only. preact/compat normally rewrites the
// props of every element in the app, e.g. text onChange becomes onInput. Our
// own pages rely on native events, so limit that rewrite to library elements.
import * as compat from 'preact/compat'
import {options} from 'preact'
import * as runtime from 'preact/jsx-runtime'

const adapt=options.vnode
const elementType=compat.createElement('i').$$typeof
let library=false
options.vnode=node=>{
  if(library||typeof node.type!=='string')adapt(node)
  else node.$$typeof=elementType
}
const inLibrary=create=>(...args)=>{
  const outer=library
  library=true
  try{return create(...args)}finally{library=outer}
}

export * from 'preact/compat'
export const createElement=inLibrary(compat.createElement)
export const cloneElement=inLibrary(compat.cloneElement)
export const jsx=inLibrary(runtime.jsx)
export const jsxs=inLibrary(runtime.jsxs)
export const jsxDEV=inLibrary(runtime.jsxDEV)
export default {...compat.default,createElement,cloneElement}
