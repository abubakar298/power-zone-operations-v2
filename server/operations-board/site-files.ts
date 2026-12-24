import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import type {z} from 'zod';
import {HttpError} from '../http/errors.js';
import {storeUpload} from '../documents/stored-content.js';
import type {fileSchema} from './schema.js';

/** Checks an uploaded picture or PDF for a board site: encoding, size and that the content matches its type. */
export function checkedSiteFile(v:z.infer<typeof fileSchema>){
 // Canonical round-trip stays linear for 25 MB evidence; a repeated-group
 // regular expression can overflow the engine stack on valid large inputs.
 const content=Buffer.from(v.base64,'base64');
 if(v.base64.length%4!==0||content.toString('base64')!==v.base64)throw new HttpError(422,'File encoding is invalid.');
 const heif=()=>{
  if(content.length<16||content.subarray(4,8).toString()!=='ftyp')return false;
  const length=content.readUInt32BE(0);if(length<16||length>4096||length>content.length)return false;
  const brands=[content.subarray(8,12).toString()];for(let n=16;n+4<=length;n+=4)brands.push(content.subarray(n,n+4).toString());
  return brands.some(b=>['heic','heix','hevc','hevx','heim','heis','mif1','msf1'].includes(b));
 };
 const valid=v.mediaType==='application/pdf'?content.subarray(0,5).toString()==='%PDF-':v.mediaType==='image/png'?content.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):v.mediaType==='image/jpeg'?content[0]===255&&content[1]===216&&content[2]===255:v.mediaType==='image/webp'?content.subarray(0,4).toString()==='RIFF'&&content.subarray(8,12).toString()==='WEBP':heif();
 if(!content.length||content.length>26214400||!valid)throw new HttpError(422,'Upload a supported PDF or image up to 25 MB that matches its file type.');
 return {content,sha:createHash('sha256').update(content).digest('hex'),filename:v.filename.replace(/[\x00-\x1f\x7f/\\]/g,'_'),mediaType:v.mediaType};
}
/** Saves a checked file on a board site. The caller has checked access and holds the transaction. */
export async function saveSiteFile(c:PoolClient,actor:string,id:string,{content,sha,filename,mediaType}:ReturnType<typeof checkedSiteFile>){
 // The same file on the same site is kept once, so only a new file is uploaded.
 const known=(await c.query('SELECT id,filename AS name,media_type AS "mediaType",sha256 FROM operations_board_files WHERE site_id=$1 AND sha256=$2',[id,sha])).rows[0];
 if(known)return known;
 const fileId=randomUUID(),stored=await storeUpload('operations_board_files','content',fileId,content,{media:mediaType,name:filename});
 const row=(await c.query('INSERT INTO operations_board_files(id,site_id,filename,media_type,sha256,content,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(site_id,sha256) DO NOTHING RETURNING id,filename AS name,media_type AS "mediaType",sha256',[fileId,id,filename,mediaType,sha,stored.content,actor])).rows[0];
 if(row){await stored.record(c);await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'operations.board.upload:'+row.id]);return row;}
 return (await c.query('SELECT id,filename AS name,media_type AS "mediaType",sha256 FROM operations_board_files WHERE site_id=$1 AND sha256=$2',[id,sha])).rows[0];
}
