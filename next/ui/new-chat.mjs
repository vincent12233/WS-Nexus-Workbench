// A number without its country code could reach a stranger in another country, so it is never guessed.
export function typedNumber(text){
  const value=text.normalize('NFKC').replace(/[\s().\-\u2010-\u2015\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/^00/,'+')
  return /^\+[1-9]\d{6,14}$/.test(value)?value:''
}
