import {productBrandCategory} from '../../server/boq/product-brand-category.js';
import {quotationPriceUnapproved} from '../../shared/quotation-item-price.js';
import {Button} from '../ui/Button.js';
import {useEffect,useState} from 'react';
import {bessConfigurations} from '../../server/boq/bess.js';
import {singlePhaseConfigurations} from '../../server/boq/equipment.js';
import {displayUnit} from '../../server/boq/unit.js';
import {groupProducts,productHeading} from './product-headings.js';
import {DeleteButton} from '../ui/DeleteButton.js';
// 'custom': a row added in this document only, with an existing or new Item ID (owner request, 15 December 2026).
type Selection={kind:'item'|'bess'|'custom';key:string;qty:string;brandId?:number;/** A cable brand typed by hand (Local / Other). */brandName?:string;description?:string;unitPrice?:string;unit?:string;withPrevious?:boolean};
/** Empty optional text is left out so the saved selection stays as before when nothing was changed. */
const optional=(value:string)=>value.trim()?value:undefined;
export function DirectProductFields({masters,initial}:{masters:any;initial:Selection[]|undefined}) {
 const [rows,setRows]=useState<Selection[]>(initial??[{kind:'item',key:'',qty:'1'}]);
 // The heading only narrows the product list; it is not part of the saved selection.
 const [heading,setHeading]=useState<Record<number,string>>({});
 useEffect(()=>{setRows(initial??[{kind:'item',key:'',qty:'1'}]);setHeading({});},[initial]);
 const [search,setSearch]=useState<Record<number,string>>({});
 const match=(index:number,key:string,label:string)=>key===rows[index].key || label.toLowerCase().includes((search[index]??" ").trim().toLowerCase());
 // Items added for quotations are offered once Management has approved a price (owner request, 14 December 2026).
 const unapproved=new Set((masters.rates??[]).filter(quotationPriceUnapproved).map((r:any)=>r.key));
 const items=masters.items.filter((i:any)=>i.status!=='Inactive'&&!unapproved.has(i.key)&&!/^(Labour|Delivery|Misc\. Accessories|Earthing Bore|Structure -)/.test(i.key));
 const catalogue:any[]=masters.catalogue??[];
 const update=(index:number,patch:Partial<Selection>)=>setRows(rows.map((r,i)=>i===index?{...r,...patch}:r));
 const headingOf=(index:number)=>{const chosen=heading[index];if(chosen!==undefined)return chosen;const item=items.find((i:any)=>i.key===rows[index].key);return item?productHeading(item):'';};
 const chooseHeading=(index:number,next:string)=>{setHeading({...heading,[index]:next});const item=items.find((i:any)=>i.key===rows[index].key);if(next&&item&&productHeading(item)!==next)update(index,{key:'',brandId:undefined,brandName:undefined});};
 const remove=(index:number)=>{setRows(rows.filter((_,i)=>i!==index).map((r,i)=>i===0?{...r,withPrevious:undefined}:r));setHeading(Object.fromEntries(Object.entries(heading).filter(([i])=>Number(i)!==index).map(([i,v])=>[Number(i)>index?Number(i)-1:Number(i),v])));};
 // An Item ID from the Items database fills the added row. Every field stays editable for this document only.
 const chooseItemId=(index:number,itemId:string)=>{const stock=catalogue.find(i=>i.item_id===itemId.trim());update(index,{key:itemId,...(stock?{description:stock.payload.commercialDescription||rows[index].description,unit:(stock.payload.unit||rows[index].unit||'').slice(0,20)||undefined}:{})});};
 return <div><input type="hidden" name="directProducts" value={JSON.stringify(rows.map(r=>r.brandName===undefined?r:{...r,brandName:optional(r.brandName)}))}/><p>Select individual products or complete BESS packages. Installation and EPC work are not added. Wording, prices and added rows apply to this document only; the Items database does not change.</p>
 <datalist id="direct-product-item-ids">{catalogue.map(i=><option key={i.item_id} value={i.item_id}>{i.payload.commercialDescription}</option>)}</datalist>
 {rows.map((row,index)=><div className="survey-grid" key={index} style={{padding:'var(--pz-space-4) 0',borderBottom:'1px solid var(--pz-border)'}}>
 <label>Selection type<select aria-label={`Product ${index+1} selection type`} value={row.kind} onChange={e=>update(index,{kind:e.target.value as Selection['kind'],key:'',brandId:undefined,brandName:undefined,description:undefined,unitPrice:undefined,unit:undefined})}><option value="item">Individual product</option><option value="bess">Complete BESS ID</option><option value="custom">Added row (Item ID)</option></select></label>
 {row.kind==='custom'?<>
 <label>Item ID<input aria-label={`Product ${index+1} Item ID`} required list="direct-product-item-ids" maxLength={200} value={row.key} placeholder="Existing or new Item ID" onChange={e=>chooseItemId(index,e.target.value)}/><small>{!row.key.trim()?'Pick an Item ID from the Items database or type a new one.':catalogue.some(i=>i.item_id===row.key.trim())?'Found in the Items database. Changes here apply to this document only.':'Not in the Items database: kept in this document only. Before Confirm Sale, add it to the Items database and get its rate approved by Management.'}</small></label>
 <label>Description<input aria-label={`Product ${index+1} description`} required maxLength={1500} value={row.description??''} onChange={e=>update(index,{description:e.target.value})}/></label>
 <label>Unit<input aria-label={`Product ${index+1} unit`} required maxLength={20} value={row.unit??''} placeholder="PCS, MTRS, JOB" onChange={e=>update(index,{unit:e.target.value})}/></label>
 </>:<>
<label>Search products / BESS IDs<input type="search" aria-label={`Search product ${index+1}`} value={search[index]??""} onChange={e=>setSearch({...search,[index]:e.target.value})} placeholder="Product name, specification or BESS ID"/></label>
 {row.kind==='item'&&<label>Product heading<select aria-label={`Product ${index+1} heading`} value={headingOf(index)} onChange={e=>chooseHeading(index,e.target.value)}><option value="">All headings</option>{groupProducts(items).map(g=><option key={g.heading} value={g.heading}>{g.heading} ({g.items.length})</option>)}</select></label>}
 {/* Every active product is a choice; the heading and the search box above narrow the list. */}<label>{row.kind==='bess'?'BESS ID':'Product'}<select aria-label={`Product ${index+1}`} required value={row.key} onChange={e=>update(index,{key:e.target.value,brandId:undefined,brandName:undefined})}><option value="">Select {row.kind==='bess'?'BESS ID':'product'}</option>{row.kind==='bess'?[...singlePhaseConfigurations,...bessConfigurations].filter(c=>match(index,c.id,`${c.id.replace(/^BESS-/,'')} ${c.batteryKwh}`)).map(c=><option key={c.id} value={c.id}>{c.id.replace(/^BESS-/,'')} · {c.batteryKwh} kWh</option>):groupProducts(items.filter((item:any)=>(!headingOf(index)||productHeading(item)===headingOf(index))&&match(index,item.key,`${item.display_name||item.key} ${item.approved_specification??''}`))).map(g=><optgroup key={g.heading} label={g.heading}>{g.items.map((item:any)=><option key={item.key} value={item.key}>{item.display_name||item.key} · {displayUnit(item.unit,'2')}</option>)}</optgroup>)}</select>{row.kind==='item'&&row.key&&<small>{items.find((i:any)=>i.key===row.key)?.approved_specification||'Specification pending master-data review.'}</small>}</label>
 </>}
 <label>Quantity<input aria-label={`Product ${index+1} quantity`} required type="number" min={row.kind==='bess'?'1':'0.0001'} max="99999999" step={row.kind==='bess'?'1':'0.0001'} value={row.qty} onChange={e=>update(index,{qty:e.target.value})}/></label>
 {row.kind==='item'?<label>Brand<select aria-label={`Product ${index+1} brand`} value={row.brandName!==undefined?'other':row.brandId??''} onChange={e=>update(index,e.target.value==='other'?{brandId:undefined,brandName:''}:{brandId:e.target.value?Number(e.target.value):undefined,brandName:undefined})}><option value="">Use approved item specification</option>{masters.brands.filter((b:any)=>b.status==='Active'&&b.name!=='Any of the Above'&&b.category===productBrandCategory(row.key)).map((b:any)=><option key={b.id} value={b.id}>{b.name} · {b.category}</option>)}{productBrandCategory(row.key)==='Cable'&&<option value="other">Local / Other</option>}</select></label>:row.kind==='bess'?<p>Uses the approved inverter, battery and BMS configuration. Choose grouped or separate package pricing when preparing the quotation.</p>:null}
 {row.brandName!==undefined&&<label>Local / Other brand name<input aria-label={`Product ${index+1} Local / Other brand name`} required maxLength={60} value={row.brandName} placeholder="Type the brand name" onChange={e=>update(index,{brandName:e.target.value})}/></label>}
 {row.kind==='item'&&<label>Customer description (this document only)<input aria-label={`Product ${index+1} customer description`} maxLength={1500} value={row.description??''} placeholder="Leave blank to use the standard wording" onChange={e=>update(index,{description:optional(e.target.value)})}/></label>}
 {row.kind!=='bess'&&<label>Selling price per unit before tax (PKR)<input aria-label={`Product ${index+1} selling price`} required={row.kind==='custom'} type="number" min="0" step="0.0001" value={row.unitPrice??''} placeholder={row.kind==='custom'?'':'Leave blank for the standard price'} onChange={e=>update(index,{unitPrice:optional(e.target.value)})}/></label>}
 {index>0&&<label className="grid-checkbox"><input type="checkbox" aria-label={`Product ${index+1} one price with the row above`} checked={row.withPrevious===true} onChange={e=>update(index,{withPrevious:e.target.checked||undefined})}/>Show with the row above as one price</label>}
 <DeleteButton label="Remove product" disabled={rows.length===1} onClick={()=>remove(index)}/></div>)}<Button variant="neutral" disabled={rows.length>=60} onClick={()=>setRows([...rows,{kind:'item',key:'',qty:'1'}])}>Add product / BESS package</Button></div>;
}
