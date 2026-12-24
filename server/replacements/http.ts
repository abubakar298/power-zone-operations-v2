import {Router,json,type RequestHandler} from 'express';
import {z} from 'zod';
import {equalSecrets} from '../auth/crypto.js';
import {HttpError} from '../http/errors.js';
import {fileSchema} from '../operations-board/schema.js';
import {reportSchema,stepSchema,type ReplacementRequestsRepository} from './repository.js';

/** Replacements register. Every rule is checked in the repository for the signed-in account. */
export function replacementRequestsHttp(repo:ReplacementRequestsRepository,requireSession:RequestHandler){
 const r=Router();r.use(requireSession);
 r.use((req,_res,next)=>{if(req.method!=='GET'&&!equalSecrets(req.get('X-CSRF-Token')??'',req.authSession!.csrfToken))throw new HttpError(403,'Refresh and try again.');next();});
 const parse=<T>(schema:z.ZodType<T>,input:unknown)=>{const p=schema.safeParse(input);if(!p.success)throw new HttpError(422,p.error.issues[0]?.message??'Check the replacement details.');return p.data;};
 const uuid=(v:unknown)=>parse(z.uuid(),v),siteId=(v:unknown)=>parse(z.string().min(1).max(160),v),small=json({limit:'32kb'});
 r.get('/',async(req,res)=>res.json(await repo.list(req.authSession!.user.id)));
 r.get('/sites',async(req,res)=>res.json(await repo.sites(req.authSession!.user.id)));
 r.get('/labels',async(req,res)=>res.json(await repo.labels(req.authSession!.user.id)));
 r.get('/files/:id',async(req,res)=>{
  const file=await repo.download(req.authSession!.user.id,uuid(req.params.id));
  res.set({'Content-Type':file.media_type,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}).send(file.content);
 });
 r.post('/sites/:id/files',async(req,_res,next)=>{const a=await repo.abilities(req.authSession!.user.id);if(!a.create&&!a.decide)throw new HttpError(403,'You cannot add photos here.');next();},json({limit:'36mb'}),async(req,res)=>res.status(201).json(await repo.upload(req.authSession!.user.id,siteId(req.params.id),parse(fileSchema,req.body))));
 r.post('/',small,async(req,res)=>res.status(201).json(await repo.report(req.authSession!.user.id,parse(reportSchema,req.body))));
 r.get('/:id',async(req,res)=>res.json(await repo.detail(req.authSession!.user.id,uuid(req.params.id))));
 r.get('/:id/jobs',async(req,res)=>res.json(await repo.jobs(req.authSession!.user.id,uuid(req.params.id))));
 r.post('/:id/steps',small,async(req,res)=>res.json(await repo.step(req.authSession!.user.id,uuid(req.params.id),parse(stepSchema,req.body))));
 return r;
}
