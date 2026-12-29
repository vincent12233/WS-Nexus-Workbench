import {detectAll} from 'tinyld'

// M2M100 needs the source language even when the user only selected the target.
const targets=new Map(Object.entries({
  中文:'zh', 英语:'en', 西班牙语:'es', 葡萄牙语:'pt', 法语:'fr', 德语:'de',
  意大利语:'it', 阿拉伯语:'ar', 印地语:'hi', 印尼语:'id', 越南语:'vi',
  泰语:'th', 俄语:'ru', 日语:'ja', 韩语:'ko'
}))
const supported=new Set(targets.values())
const clues=[
  [/\p{Script=Hiragana}|\p{Script=Katakana}/u,'ja'],[/\p{Script=Hangul}/u,'ko'],
  [/\p{Script=Thai}/u,'th'],[/\p{Script=Arabic}/u,'ar'],[/\p{Script=Devanagari}/u,'hi'],
  [/\p{Script=Cyrillic}/u,'ru'],[/\p{Script=Han}/u,'zh'],
  [/[¿¡ñ]|\b(hola|gracias|buenos|buenas)\b/iu,'es'],
  [/\b(bonjour|merci|bonsoir)\b/i,'fr'],[/\b(danke|hallo|guten tag|guten morgen)\b/i,'de'],
  [/\b(olá|obrigad[oa])|[ãõ]/iu,'pt'],[/\b(ciao|grazie)\b/i,'it'],
  [/\b(hello|hi|thanks|hey|yes|please)\b/i,'en']
]
export function languages({sourceLanguage,targetLanguage,text}){
  const target=targets.get(targetLanguage)
  if(!target)return null
  let source=targets.get(sourceLanguage)
  if(sourceLanguage==='自动'){
    const body=text.replace(/https?:\/\/\S+|\S+@\S+/giu,' ')
    source=clues.find(([rule])=>rule.test(body))?.[1]
    if(!source&&/\p{Script=Latin}/u.test(body))
      source=detectAll(body).find(x=>supported.has(x.lang)&&x.accuracy>=0.08)?.lang||'en'
  }
  return source&&source!==target?{src_lang:source,tgt_lang:target}:null
}
