// A number without its country code could reach a stranger in another country, so it is never guessed.
export function typedNumber(text){
  const value=text.normalize('NFKC').replace(/[\s().\-\u2010-\u2015\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/^00/,'+')
  return /^\+[1-9]\d{6,14}$/.test(value)?value:''
}

// What the list search offers below its results. A chat that is already listed needs no second way in.
export function searchedNumber(text,rows){
  const phone=typedNumber(text)
  if(phone)return rows.some(row=>!row.local&&row.phone&&'+'+row.phone.replace(/\D/g,'')===phone)?{}:{phone}
  return {incomplete:!rows.length&&/^\d{7,15}$/.test(text.normalize('NFKC').replace(/[\s().\-\u2010-\u2015]/g,''))}
}
