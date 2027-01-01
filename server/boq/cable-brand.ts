import {z} from 'zod';
import {HttpError} from '../http/errors.js';
/** A cable brand that is not in the brand list, typed by the Coordinator as "Local / Other" (owner request, 1 January
 * 2027). The papers print the typed name; the stock link is the catalogue's "All other cables" items. The brand list,
 * the cable's rate and the Items database do not change. */
export const typedCableBrandSchema=z.string().trim().min(1).max(60);
const OTHER_CABLES='All other cables';
const plain=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]/g,'');
/** The typed name, refused when it is really a brand of the list (that one has its own stock items). */
export function typedCableBrand(brands:{category:string;name:string;status:string}[],typed:string|undefined):string|undefined {
 if(!typed)return undefined;
 const listed=brands.find(b=>b.category==='Cable'&&plain(b.name)===plain(typed));
 if(listed)throw new HttpError(400,listed.status==='Active'&&listed.name!=='Any of the Above'?`${listed.name} is in the cable brand list. Choose it there.`:`Enter another name for the Local / Other cable brand.`);
 return typed;
}
type Typed={cableBrandOther?:string;directProducts?:{brandName?:string}[]};
/** The brand a line's stock Item ID is looked up with. */
export function stockBrandOf(survey:Typed,line:{key:string;brand:string}):string {
 const typed=!!line.brand&&/cable/i.test(line.key)&&(survey.cableBrandOther===line.brand||!!survey.directProducts?.some(p=>p.brandName===line.brand));
 return typed?OTHER_CABLES:line.brand;
}
