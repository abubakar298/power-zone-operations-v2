import type {Pool,PoolClient} from 'pg';
import {Decimal} from 'decimal.js';
import {z} from 'zod';
import {transaction} from '../db/transaction.js';
import {HttpError} from '../http/errors.js';
import {isBessEquipment} from '../http/cost-visibility.js';
import {priceText} from './catalogue-item-input.js';

/** Item price list (owner request, 1 January 2027): Management changes the price of an existing item itself. The new
 * price applies at once, with no approval by Admin or anyone else. Every price is a new rate version, so saved BOQs,
 * quotations and orders keep the price they were made with, and the old price stays in the history. */
const schema=z.object({key:z.string().trim().min(1).max(200),version:z.number().int().positive(),
 price:priceText.refine(v=>new Decimal(v).gt(0),'Enter a price above zero.'),
 reason:z.string().trim().min(3,'Enter a reason for the price change.').max(1000)}).strict();

async function access(c:Pool|PoolClient,actor:string,lock=''){
 const user=(await c.query(`SELECT u.active,u.role,EXISTS(SELECT 1 FROM restricted_cost_access a WHERE a.user_id=u.id) AS bess FROM users u WHERE u.id=$1 ${lock}`,[actor])).rows[0];
 if(!user?.active||user.role!=='Management')throw new HttpError(403,'Only Management can open the item price list.');
 return {bess:user.bess as boolean};
}
const hidden=(row:{key:string;item_group:string},bess:boolean)=>!bess&&isBessEquipment(row);
// The cabinet is priced and costed by the C&I policy (server/commercial/cni-policy.ts), so a price here would change nothing.
const cabinetGroup='C&I BESS';
const noBess='This account has no permission for inverter and battery costs.';

export async function itemPrices(pool:Pool|PoolClient,actor:string){
 const {bess}=await access(pool,actor);
 const rows=(await pool.query(`SELECT r.key,r.version,r.rate AS price,r.status,r.created_at AS changed_at,u.display_name AS changed_by,i.display_name AS name,i.unit,i.item_group,i.pricing_basis,
   COALESCE((SELECT array_agg(c.item_id ORDER BY c.item_id) FROM inventory_catalogue_in_use c WHERE c.rate_key=r.key),'{}') AS item_ids,
   EXISTS(SELECT 1 FROM item_price_requests p WHERE p.key=r.key AND p.status='Awaiting approval') AS awaiting
  FROM (SELECT DISTINCT ON(key) * FROM rate_versions ORDER BY key,version DESC) r JOIN item_master i ON i.key=r.key LEFT JOIN users u ON u.id=r.created_by
  WHERE r.status<>'Inactive' AND i.item_group<>$1 AND r.key NOT IN(SELECT key FROM inventory_removed_rate_keys) ORDER BY lower(i.display_name),r.key`,[cabinetGroup])).rows;
 const shown=rows.filter(r=>!hidden(r,bess));
 return {items:shown.map(({item_group,pricing_basis,status,...r})=>({...r,group:item_group,basis:pricing_basis==='selling'?'Selling':'Buying',confirmed:status==='Active'})),restricted:rows.length-shown.length};
}

export async function itemPriceHistory(pool:Pool|PoolClient,actor:string,key:string){
 const {bess}=await access(pool,actor);
 const item=(await pool.query('SELECT key,item_group FROM item_master WHERE key=$1',[key])).rows[0];
 if(!item)throw new HttpError(404,'Item not found.');
 if(hidden(item,bess))throw new HttpError(403,noBess);
 return {versions:(await pool.query('SELECT r.version,r.rate AS price,r.notes AS reason,r.created_at AS changed_at,u.display_name AS changed_by FROM rate_versions r LEFT JOIN users u ON u.id=r.created_by WHERE r.key=$1 ORDER BY r.version DESC',[key])).rows};
}

export async function setItemPrice(pool:Pool,actor:string,raw:unknown){
 const parsed=schema.safeParse(raw);
 if(!parsed.success)throw new HttpError(400,parsed.error.issues.find(i=>i.code!=='unrecognized_keys')?.message??'Enter a price and a reason.');
 const input=parsed.data;
 return transaction(pool,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(742019002)');
  const {bess}=await access(c,actor,'FOR SHARE OF u');
  const old=(await c.query('SELECT r.key,r.version,r.rate,r.status,i.item_group FROM rate_versions r JOIN item_master i ON i.key=r.key WHERE r.key=$1 ORDER BY r.version DESC LIMIT 1',[input.key])).rows[0];
  if(!old||old.status==='Inactive'||(await c.query('SELECT 1 FROM inventory_removed_rate_keys WHERE key=$1',[input.key])).rowCount)throw new HttpError(404,'This item is no longer in use.');
  if(old.item_group===cabinetGroup)throw new HttpError(422,'The C&I cabinet price is not set from this list.');
  if(hidden(old,bess))throw new HttpError(403,noBess);
  if(old.version!==input.version)throw new HttpError(409,'This price was changed by someone else. Refresh and look at the new price first.');
  if((await c.query("SELECT 1 FROM item_price_requests WHERE key=$1 AND status='Awaiting approval'",[input.key])).rowCount)throw new HttpError(409,'Coordination already sent a price for this item. Approve or reject it on the Dashboard, Item prices card, first.');
  if(old.status==='Active'&&old.rate!==null&&new Decimal(old.rate).eq(input.price))throw new HttpError(422,'This is already the price.');
  const version=old.version+1;
  await c.query("INSERT INTO rate_versions(key,version,rate,status,notes,created_by) VALUES($1,$2,$3,'Active',$4,$5)",[input.key,version,input.price,'Price set by Management: '+input.reason,actor]);
  await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'master.item-price.set:'+JSON.stringify({key:input.key,before:old.rate,price:input.price,version,reason:input.reason})]);
  return {key:input.key,version,price:input.price};
 });
}
