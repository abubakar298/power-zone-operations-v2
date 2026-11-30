import express,{Router,type RequestHandler} from 'express';
import {z} from 'zod';
import {equalSecrets} from '../auth/crypto.js';
import {HttpError} from '../http/errors.js';
import {fileSchema,importSchema,invoiceInputSchema,invoiceUpdateSchema,passwordSchema,pauseSchema,paymentRemovalSchema,paymentSchema,settingsSchema,submissionSchema,testEmailSchema,mblRoles,type MblInvoicesRepository} from './repository.js';

/** /api/mbl-invoices: Admin, Management and Accounts only. Role and CSRF are checked before large uploads are read. */
export function mblInvoicesHttp(repo:MblInvoicesRepository,requireSession:RequestHandler){
 const r=Router();
 r.use(requireSession);
 r.use((req,_res,next)=>{
  if(!mblRoles.includes(req.authSession!.user.role))throw new HttpError(403,'Accounts access required.');
  if(!['GET','HEAD'].includes(req.method)&&!equalSecrets(req.get('X-CSRF-Token')??'',req.authSession!.csrfToken))throw new HttpError(403,'Refresh and try again.');
  next();
 });
 r.use(express.json({limit:'22mb'}));
 const parse=<T>(schema:z.ZodType<T>,value:unknown)=>{
  const p=schema.safeParse(value);
  if(!p.success)throw new HttpError(400,p.error.issues[0]?.message&&!/^(Invalid|Expected|Unrecognized)/.test(p.error.issues[0].message)?p.error.issues[0].message:'Check the highlighted fields and try again.');
  return p.data;
 };
 const id=(v:unknown)=>parse(z.uuid(),v);
 const actor=(req:express.Request)=>req.authSession!.user.id;
 const send=(res:express.Response,file:{content:Buffer;filename:string;mediaType:string},context:Record<string,unknown>,inline=false)=>{
  res.locals.downloadContext=context;
  res.set({'Content-Type':file.mediaType,'Content-Disposition':`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}).send(file.content);
 };
 r.get('/',async(req,res)=>res.json(await repo.list(actor(req))));
 r.post('/invoices',async(req,res)=>res.status(201).json(await repo.create(actor(req),parse(invoiceInputSchema,req.body))));
 r.get('/invoices/:id',async(req,res)=>res.json(await repo.detail(actor(req),id(req.params.id))));
 r.post('/invoices/:id',async(req,res)=>res.json(await repo.update(actor(req),id(req.params.id),parse(invoiceUpdateSchema,req.body))));
 r.post('/invoices/:id/submission',async(req,res)=>res.json(await repo.recordSubmission(actor(req),id(req.params.id),parse(submissionSchema,req.body))));
 r.post('/invoices/:id/files',async(req,res)=>res.status(201).json(await repo.uploadFile(actor(req),id(req.params.id),parse(fileSchema,req.body))));
 r.post('/invoices/:id/pause',async(req,res)=>res.json(await repo.setPaused(actor(req),id(req.params.id),parse(pauseSchema,req.body))));
 r.post('/invoices/:id/payments',async(req,res)=>res.status(201).json(await repo.addPayment(actor(req),id(req.params.id),parse(paymentSchema,req.body))));
 r.post('/payments/:id/remove',async(req,res)=>res.json(await repo.removePayment(actor(req),id(req.params.id),parse(paymentRemovalSchema,req.body))));
 r.get('/files/:id',async(req,res)=>{
  const f=await repo.file(actor(req),id(req.params.id));
  send(res,{content:f.content,filename:f.filename,mediaType:f.media_type},{documentType:f.kind==='stamped'?'MBL Stamped Copy':'Invoice',customer:'MBL',customerName:'Meezan Bank Limited',site:f.branch||undefined,reference:f.invoice_number??undefined,identity:'mbl-file:'+req.params.id});
 });
 r.get('/billing-candidates',async(req,res)=>res.json(await repo.billingCandidates(actor(req))));
 r.get('/outbox',async(req,res)=>res.json(await repo.outbox(actor(req))));
 r.get('/outbox/:id/preview',async(req,res)=>res.json(await repo.preview(actor(req),id(req.params.id))));
 r.post('/outbox/:id/send',async(req,res)=>res.json(await repo.send(actor(req),id(req.params.id))));
 r.post('/outbox/:id/discard',async(req,res)=>res.json(await repo.discard(actor(req),id(req.params.id))));
 r.get('/settings',async(req,res)=>res.json(await repo.settings(actor(req))));
 r.post('/settings',async(req,res)=>res.json(await repo.saveSettings(actor(req),parse(settingsSchema,req.body))));
 r.post('/settings/password',async(req,res)=>res.json(await repo.setPassword(actor(req),parse(passwordSchema,req.body))));
 r.post('/settings/password/remove',async(req,res)=>res.json(await repo.clearPassword(actor(req))));
 r.post('/settings/test-email',async(req,res)=>res.json(await repo.sendTest(actor(req),parse(testEmailSchema,req.body))));
 r.post('/import',async(req,res)=>res.json(await repo.importCsv(actor(req),parse(importSchema,req.body))));
 r.get('/summaries',async(req,res)=>res.json(await repo.summaries(actor(req))));
 r.post('/summaries',async(req,res)=>res.status(201).json(await repo.makeNow(actor(req))));
 r.post('/summaries/:id/email',async(req,res)=>res.json(await repo.queueSummaryEmail(actor(req),id(req.params.id))));
 r.get('/summaries/:id/pdf',async(req,res)=>{
  const s=await repo.summaryPdf(actor(req),id(req.params.id));
  send(res,{content:s.pdf,filename:`MBL weekly summary ${s.week_start} to ${s.week_end}.pdf`,mediaType:'application/pdf'},{documentType:'MBL Weekly Summary',customer:'MBL',customerName:'Meezan Bank Limited',site:`Week ${s.week_start} to ${s.week_end}`,reference:`MBL-WEEK-${s.week_end}`,identity:'mbl-weekly:'+req.params.id},req.query.view==='1');
 });
 return r;
}
