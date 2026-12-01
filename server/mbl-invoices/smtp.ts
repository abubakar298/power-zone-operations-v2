import net from 'node:net';
import tls from 'node:tls';
import {randomBytes} from 'node:crypto';

/** A small SMTP client for one mailbox (Gmail with an app password by default).
 * Port 465 uses TLS from the start; any other port upgrades with STARTTLS. Nothing is ever sent
 * unencrypted outside tests. No addresses, passwords or message bodies are logged. */
export interface SmtpOptions {
 host:string;
 port:number;
 username:string;
 password:string;
 /** Tests only: talk to a local fake server without TLS. */
 insecureForTests?:boolean;
 timeoutMs?:number;
}
export class SmtpError extends Error {
 constructor(message:string,readonly code?:number){super(message);}
}
type Reply={code:number;text:string};
const clean=(value:string)=>value.replace(/[\r\n\0]+/g,' ').trim();

class Conversation {
 private buffer='';
 private lines:string[]=[];
 private waiting:((r:Reply|Error)=>void)|undefined;
 private failure:Error|undefined;
 constructor(public socket:net.Socket,private timeoutMs:number){this.attach(socket);}
 attach(socket:net.Socket){
  this.socket=socket;this.buffer='';
  socket.setEncoding('utf8');
  socket.setTimeout(this.timeoutMs,()=>this.fail(new SmtpError('The mail server did not answer in time.')));
  socket.on('data',(chunk:string)=>{this.buffer+=chunk;let i;while((i=this.buffer.indexOf('\n'))>=0){this.lines.push(this.buffer.slice(0,i).replace(/\r$/,''));this.buffer=this.buffer.slice(i+1);}this.flush();});
  socket.on('error',()=>this.fail(new SmtpError('The connection to the mail server failed.')));
  socket.on('close',()=>this.fail(new SmtpError('The mail server closed the connection.')));
 }
 private fail(error:Error){this.failure??=error;const w=this.waiting;this.waiting=undefined;w?.(error);}
 private flush(){
  if(!this.waiting)return;
  const end=this.lines.findIndex(l=>/^\d{3}(?: |$)/.test(l));
  if(end<0)return;
  const block=this.lines.splice(0,end+1),w=this.waiting;this.waiting=undefined;
  w({code:Number(block[end].slice(0,3)),text:block.map(l=>l.slice(4)).join('\n')});
 }
 read():Promise<Reply>{
  return new Promise((resolve,reject)=>{
   if(this.failure&&!this.lines.length)return reject(this.failure);
   this.waiting=r=>r instanceof Error?reject(r):resolve(r);this.flush();
  });
 }
 async command(line:string|null,expect:number[],what:string){
  if(line!=null)this.socket.write(line+'\r\n');
  const reply=await this.read();
  // The server's own short reason helps (for example 535 password not accepted); it never holds our secrets.
  if(!expect.includes(reply.code))throw new SmtpError(`${what} refused by the mail server (${reply.code} ${clean(reply.text).slice(0,160)}).`,reply.code);
  return reply;
 }
}

function connect(options:SmtpOptions):Promise<net.Socket>{
 return new Promise((resolve,reject)=>{
  const timeout=options.timeoutMs??20000;
  const done=(socket:net.Socket)=>{socket.removeAllListeners('error');resolve(socket);};
  const failed=()=>reject(new SmtpError('Could not connect to the mail server. Check the host and port.'));
  if(options.insecureForTests){const s=net.connect({host:options.host,port:options.port},()=>done(s));s.once('error',failed);s.setTimeout(timeout,()=>{s.destroy();failed();});return;}
  if(options.port===465){const s=tls.connect({host:options.host,port:options.port,servername:options.host},()=>done(s));s.once('error',failed);s.setTimeout(timeout,()=>{s.destroy();failed();});return;}
  const s=net.connect({host:options.host,port:options.port},()=>done(s));s.once('error',failed);s.setTimeout(timeout,()=>{s.destroy();failed();});
 });
}

/** Sends one message. `data` is the full MIME message; recipients are the envelope (To + Cc). */
export async function smtpSend(options:SmtpOptions,from:string,recipients:string[],data:string){
 if(!recipients.length)throw new SmtpError('There is no one to send this email to.');
 const socket=await connect(options);
 const talk=new Conversation(socket,options.timeoutMs??20000);
 try{
  await talk.command(null,[220],'Greeting');
  const name='powerzone-portal';
  let hello=await talk.command(`EHLO ${name}`,[250],'Hello');
  if(!options.insecureForTests&&options.port!==465){
   if(!/\bSTARTTLS\b/i.test(hello.text))throw new SmtpError('The mail server does not offer an encrypted connection on this port.');
   await talk.command('STARTTLS',[220],'Encryption');
   const secure=await new Promise<tls.TLSSocket>((resolve,reject)=>{
    socket.removeAllListeners('data');socket.removeAllListeners('close');socket.removeAllListeners('error');socket.removeAllListeners('timeout');socket.setTimeout(0);
    const s=tls.connect({socket,servername:options.host},()=>resolve(s));s.once('error',()=>reject(new SmtpError('The encrypted connection to the mail server failed.')));
   });
   talk.attach(secure);
   hello=await talk.command(`EHLO ${name}`,[250],'Hello');
  }
  const plain=Buffer.from(`\0${options.username}\0${options.password}`,'utf8').toString('base64');
  await talk.command(`AUTH PLAIN ${plain}`,[235],'Sign-in');
  await talk.command(`MAIL FROM:<${clean(from)}>`,[250],'Sender');
  for(const r of recipients)await talk.command(`RCPT TO:<${clean(r)}>`,[250,251],'Recipient');
  await talk.command('DATA',[354],'Message');
  const body=data.replace(/\r?\n/g,'\r\n').replace(/^\./gm,'..');
  const done=await talk.command(body+'\r\n.',[250],'Message');
  talk.socket.write('QUIT\r\n');
  return clean(done.text).slice(0,200);
 }finally{
  setTimeout(()=>talk.socket.destroy(),200).unref();
 }
}

// ---- MIME message ----
export interface MimeAttachment {filename:string;contentType:string;content:Buffer;inlineId?:string}
export interface MimeMessage {
 fromName:string;fromAddress:string;to:string[];cc:string[];subject:string;
 messageId:string;inReplyTo?:string|null;references?:string[];date?:Date;replyTo?:string|null;
 text:string;html:string;attachments?:MimeAttachment[];
}
const ascii=(v:string)=>/^[\x20-\x7e]*$/.test(v);
export function encodeHeader(value:string){
 const v=clean(value);
 return ascii(v)?v:`=?UTF-8?B?${Buffer.from(v,'utf8').toString('base64')}?=`;
}
const wrap76=(b64:string)=>b64.replace(/.{1,76}/g,'$&\r\n');
const b64=(content:Buffer|string)=>wrap76(Buffer.from(content).toString('base64'));
const quoteName=(name:string)=>ascii(clean(name))?`"${clean(name).replace(/["\\]/g,'')}"`:encodeHeader(name);
function filenameParams(filename:string){
 const name=clean(filename).replace(/["\\/]/g,'_')||'attachment';
 return ascii(name)?`filename="${name}"`:`filename*=UTF-8''${encodeURIComponent(name)}`;
}
export function newMessageId(senderAddress:string){
 const domain=(senderAddress.split('@')[1]||'powerzone.pk').replace(/[^a-zA-Z0-9.-]/g,'');
 return `<mbl.${Date.now().toString(36)}.${randomBytes(9).toString('hex')}@${domain}>`;
}
export function buildMime(m:MimeMessage){
 const boundary=(n:string)=>`pz-${n}-${randomBytes(12).toString('hex')}`;
 const mixed=boundary('mixed'),related=boundary('related'),alternative=boundary('alt');
 const inline=(m.attachments??[]).filter(a=>a.inlineId),files=(m.attachments??[]).filter(a=>!a.inlineId);
 const headers=[
  `From: ${quoteName(m.fromName)} <${clean(m.fromAddress)}>`,
  `To: ${m.to.map(clean).join(', ')}`,
  ...(m.cc.length?[`Cc: ${m.cc.map(clean).join(', ')}`]:[]),
  ...(m.replyTo?[`Reply-To: ${clean(m.replyTo)}`]:[]),
  `Subject: ${encodeHeader(m.subject)}`,
  `Date: ${(m.date??new Date()).toUTCString().replace('GMT','+0000')}`,
  `Message-ID: ${clean(m.messageId)}`,
  ...(m.inReplyTo?[`In-Reply-To: ${clean(m.inReplyTo)}`]:[]),
  ...(m.references?.length?[`References: ${m.references.map(clean).join(' ')}`]:[]),
  'MIME-Version: 1.0',
  'Auto-Submitted: auto-generated',
  `Content-Type: multipart/mixed; boundary="${mixed}"`,
 ];
 const part=(type:string,body:string,extra:string[]=[])=>[`Content-Type: ${type}`,'Content-Transfer-Encoding: base64',...extra,'',body].join('\r\n');
 const alt=[`--${alternative}`,part('text/plain; charset=UTF-8',b64(m.text)),`--${alternative}`,part('text/html; charset=UTF-8',b64(m.html)),`--${alternative}--`,''].join('\r\n');
 const rel=[`--${related}`,`Content-Type: multipart/alternative; boundary="${alternative}"`,'',alt,
  ...inline.flatMap(a=>[`--${related}`,part(`${a.contentType}; name="${clean(a.filename).replace(/"/g,'')}"`,b64(a.content),[`Content-ID: <${clean(a.inlineId!)}>`,`Content-Disposition: inline; ${filenameParams(a.filename)}`])]),
  `--${related}--`,''].join('\r\n');
 const body=[`--${mixed}`,`Content-Type: multipart/related; boundary="${related}"`,'',rel,
  ...files.flatMap(a=>[`--${mixed}`,part(`${a.contentType}; name="${clean(a.filename).replace(/"/g,'')}"`,b64(a.content),[`Content-Disposition: attachment; ${filenameParams(a.filename)}`])]),
  `--${mixed}--`,''].join('\r\n');
 return headers.join('\r\n')+'\r\n\r\n'+body;
}
