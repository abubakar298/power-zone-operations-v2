/** Phone numbers in one saved text: "0300-1234567 / 0311 1234567" is two numbers. Anything else stays plain text. */
export function phoneLinks(text:string):{text:string;href?:string}[]{
 const link=(value:string)=>{
  const digits=value.replace(/\(0\)/g,'').replace(/\D/g,'');
  return /^\+?[\d\s().-]+$/.test(value)&&digits.length>=7&&digits.length<=15?{text:value,href:`tel:${value.startsWith('+')?'+':''}${digits}`}:undefined;
 };
 const parts=text.split(/[,;/&|\n]|\bor\b/i).map(part=>part.trim()).filter(Boolean).map(link);
 return parts.length&&parts.every(part=>part!==undefined)?parts:[link(text.trim())??{text}];
}

/** POC number as saved by Coordination; tap to call. */
export function PocPhone({value}:{value:string}){
 if(!value)return <>Not recorded</>;
 return <>{phoneLinks(value).map((part,n)=>part.href?<a key={n} className="poc-phone" href={part.href}>{part.text}</a>:<span key={n}>{part.text}</span>)}</>;
}
