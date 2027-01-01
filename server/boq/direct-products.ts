import {isSolarPanelProduct} from './solar-product.js';
import {quotationPriceUnapproved} from '../../shared/quotation-item-price.js';
import {identifyLines,selectCatalogueItem} from '../masters/catalogue.js';
import {productBrandCategory} from './product-brand-category.js';
import {Decimal} from 'decimal.js';
import {HttpError} from '../http/errors.js';
import {findBess} from './bess.js';
import {additionalItemLines,additionalItemsCombined,linkAdditionalItems} from './additional-item.js';
import {singlePhaseConfigurations} from './equipment.js';
import {stockBrandOf,typedCableBrand} from './cable-brand.js';
import type {Survey} from './schema.js';
import type {Masters,CostLine,BoqSnapshot} from './engine.js';
export function directProductGroups(s:Survey,m:Pick<Masters,'inverters'|'catalogue'>) {
  if(!s.directProducts?.length)throw new HttpError(400,'Select at least one product or BESS package.');
  type Component={key:string;qty:string;itemId?:string;row?:number;brandId?:number;brandName?:string;custom?:true};
  const groups=s.directProducts.map((selection,index)=>{
    const quantity=new Decimal(selection.qty);
    if(quantity.lte(0))throw new HttpError(400,'Product quantities must be positive.');
    let components:Component[];
    if(selection.kind==='custom'){
      // A row added in this document: an existing or new Item ID, its wording, unit and selling price.
      if(!selection.description||selection.unitPrice===undefined||!selection.unit)throw new HttpError(400,'Enter the description, unit and selling price for each added row.');
      const stock=m.catalogue?.find(i=>i.item_id===selection.key);
      components=[{key:`Document item ${index+1}`,qty:quantity.toString(),itemId:stock?.item_id,custom:true}];
    }else if(selection.kind==='bess'){
      if(selection.unitPrice!==undefined)throw new HttpError(400,'A BESS package uses its approved prices. Add its items as separate rows to set their prices.');
      if(!quantity.isInteger())throw new HttpError(400,'BESS package quantities must be whole numbers.');
      const sp=singlePhaseConfigurations.find(c=>c.id===selection.key),hv=findBess(selection.key);
      if(!sp&&!hv)throw new HttpError(400,'Select an approved BESS ID.');
      const config=hv?m.inverters.find(i=>i.configuration===hv.inverter):undefined;
      if(hv&&!config)throw new HttpError(422,'BESS inverter configuration is unavailable.');
      components=[{key:sp?.inverterSku??config!.sku,qty:quantity.mul(sp?.inverterQty??hv!.inverterQty).toString()},{key:sp?.batterySku??'BAT-HV-05 KW WO BMS',qty:quantity.mul(sp?.batteryModules??hv!.batteryModules).toString()},{key:sp?.bmsSku??'CH-BMS-HV',qty:quantity.mul(sp?.bmsQty??hv!.bmsQty).toString()}];
    }else {const stock=m.catalogue?.find(i=>i.item_id===selection.key);const alias=m.catalogue?.find(i=>i.item_id===(m as any).itemAliases?.find((a:any)=>a.alias===selection.key)?.item_id);components=[{key:stock?.rate_key??alias?.rate_key??selection.key,qty:quantity.toString(),itemId:stock?.item_id??alias?.item_id}];}
    for(const component of components){component.row=index;if(selection.brandId!==undefined)component.brandId=selection.brandId;if(selection.brandName)component.brandName=selection.brandName;}
    return {id:`product-${index}`,package:selection.kind==='bess',label:selection.kind==='bess'?`BESS ID: ${selection.key.replace(/^BESS-/,'')}`:selection.kind==='custom'?selection.description!:selection.key,quantity:quantity.toString(),brandId:selection.brandId,components,...(selection.withPrevious&&index>0?{combined:true as const}:{})};
  });
  // A row marked "one price with the row above" joins that row's group: the quotation shows one amount for both.
  const merged:Array<(typeof groups)[number]>=[];
  for(const group of groups){
    const previous=merged.at(-1);
    if(group.combined&&previous){previous.components.push(...group.components);previous.combined=true;}
    else merged.push({...group,combined:undefined});
  }
  return merged.map(({combined,...group}):typeof group&{combined?:true}=>combined?{...group,combined}:group);
}
export function calculateDirectProducts(s:Survey,m:Masters):BoqSnapshot {
  const customer=m.customers.find(c=>c.id===s.customerId&&c.status==='Active');
  if(!customer)throw new HttpError(400,'Select an active customer.');
  const groups=directProductGroups(s,m),lines:CostLine[]=[],warnings:string[]=[];
  const documentLines:CostLine[]=[];
  for(const group of groups)for(const component of group.components){
    const selection=component.row===undefined?undefined:s.directProducts![component.row];
    if(component.custom){documentLines.push(documentLine(s,m,component,selection!,warnings));continue;}
    const item=m.items.find(i=>i.key===component.key&&i.status!=='Inactive');
    const rate=m.rates.find(r=>r.key===component.key&&r.rate!==null&&r.status!=='Inactive');
    if(!item||!rate)throw new HttpError(422,`An active item and usable rate are required for ${component.key}.`);
    // Items added for quotations need a Management-approved price first (owner request, 14 December 2026).
    if(quotationPriceUnapproved(rate))throw new HttpError(422,`${component.key} cannot be used yet: its price is waiting for Management approval or has not been entered.`);
    if(/^(Labour|Delivery|Misc\. Accessories|Earthing Bore|Structure -)/.test(component.key))throw new HttpError(400,'Select products only; installation and EPC services do not belong in Direct Product Sale.');
    const quantity=new Decimal(component.qty),bess=/^(HYB-|BAT-|CH-BMS-|BMS-)/.test(component.key);
    if((bess||/meter|MCB|MCCB/i.test(component.key))&&!/cable/i.test(component.key)&&!quantity.isInteger())throw new HttpError(400,`Use a whole quantity for ${component.key}.`);
    const brandId=component.brandId;
    if(component.brandName&&(brandId||productBrandCategory(component.key)!=='Cable'))throw new HttpError(400,'A typed brand is for cables only. Choose one brand for each cable.');
    const typed=typedCableBrand(m.brands,component.brandName);
    const brand=typed?{name:typed}:brandId?m.brands.find(b=>b.id===brandId&&b.status==='Active'&&b.category===productBrandCategory(component.key)):undefined;
    if(brandId&&!brand)throw new HttpError(400,'Select an active brand for this product category.');
    const stock=component.itemId?m.catalogue?.find(i=>i.item_id===component.itemId):undefined;
    if(stock&&brand&&!typed&&!/Any of the Above|General/i.test(brand.name)&&stock.payload.brandCategory!==brand.name)throw new HttpError(400,'Selected Item ID and brand do not match.');
    const existing=lines.find(l=>l.key===component.key);
    if(existing&&(existing.sellingPriceOverride??null)!==(selection?.unitPrice??null))throw new HttpError(400,`${component.key} is listed twice with different prices. Use one row for it.`);
    if(existing){
      // Packages have no brand selector. Resolve their approved stock identity before
      // comparing them with explicitly branded individual additions of the same item.
      const previous=existing.itemId?m.catalogue?.find(i=>i.item_id===existing.itemId):selectCatalogueItem(m,component.key,stockBrandOf(s,existing),s.panelWattage);
      const incoming=stock??selectCatalogueItem(m,component.key,stockBrandOf(s,{key:component.key,brand:brand?.name??''}),s.panelWattage);
      if(previous&&incoming&&previous.item_id!==incoming.item_id)throw new HttpError(400,'Different stock variants must be reviewed separately.');
      const sameStock=previous&&incoming&&previous.item_id===incoming.item_id;
      if(!sameStock&&existing.brand!==(brand?.name??''))throw new HttpError(400,'The same product cannot use different brands in one BOQ.');
      if(!existing.brand&&brand)existing.brand=brand.name;
      existing.qty=new Decimal(existing.qty).add(quantity).toString();existing.total=new Decimal(existing.qty).mul(existing.rate).toString();continue;
    }
    if(item.status!=='Approved'||!item.approved_specification)warnings.push(`${component.key}: approved specification requires review.`);
    if(rate.status==='Needs Rate')warnings.push(`${component.key}: rate marked Needs Rate; current numeric rate used.`);
    lines.push({itemId:stock?.item_id,itemVersion:stock?.version,stockBrand:stock?.payload.brandCategory,costingCategory:stock?.payload.category,key:component.key,description:component.key,brand:brand?.name??'',brandAlternatives:[],specification:s.specifications?.[component.key]??(item.status==='Approved'?item.approved_specification:null),specVersion:s.specifications?.[component.key]?null:item.version,qty:quantity.toString(),unit:rate.unit,rate:new Decimal(rate.rate!).toString(),rateVersion:rate.version,rateStatus:rate.status,...(rate.pricing_basis==='selling'?{sellingPrice:true as const}:{}),...(rate.default_category?{defaultCategory:rate.default_category}:{}),...(selection?.unitPrice!==undefined?{sellingPriceOverride:selection.unitPrice}:{}),...(selection?.description?{documentDescription:selection.description}:{}),total:quantity.mul(rate.rate!).toString(),phase:bess?'BESS':isSolarPanelProduct({key:component.key,item_group:stock?.payload.itemGroup,costingCategory:stock?.payload.category})?'Solar Panels':'EPC',epc:''});
  }
  identifyLines(m,lines,s,warnings);
  lines.push(...documentLines);
  // The additional costing items (owner request, 15 December 2026; several from 17 December 2026): each its own
  // quotation row, priced as entered. The first keeps the group id 'additional', as on older BOQs.
  const additional=additionalItemLines(s);
  // An item marked "one price with the row above" joins the group of the additional item above it.
  const combined=additionalItemsCombined(s);
  if(additional.length){lines.push(...additional);linkAdditionalItems(m,lines,s,warnings);additional.forEach((line,index)=>{const previous=groups.at(-1);if(combined[index]&&previous){previous.components.push({key:line.key,qty:line.qty});previous.combined=true;return;}groups.push({id:index?`additional-${index+1}`:'additional',package:false,label:index?`Additional item ${index+1}`:'Additional item',quantity:line.qty,brandId:undefined,components:[{key:line.key,qty:line.qty}]});});}
  const total=lines.reduce((v,l)=>v.add(l.total),new Decimal(0));
  return {customer:{id:customer.id,name:customer.name,shortCode:customer.short_code},survey:s,selectedBrands:{},engineering:{pvWatts:'0',pvKwp:'0',strings:0,batteryModules:'0',bms:'0',bmsRuleVersion:'direct-product-equipment-v1',bmsPerInverter:'0',batteryPerInverter:'0',bessId:'PRODUCTS',solutionId:'DIRECT-PRODUCT'},lines,summary:['Solar Panels','BESS','EPC'].map(name=>({name,cost:lines.filter(l=>l.phase===name).reduce((v,l)=>v.add(l.total),new Decimal(0)).toString(),perWatt:'0.00'})),epc:[],total:total.toString(),perWatt:'0.00',warnings,rules:[],inverterConfig:{configuration:'Direct Product Sale',total_kw:'0',sku:'',quantity:1},classifications:m.classifications,directProductGroups:groups,engineVersion:1};
}

/** A row added to a Direct Product Sale document. Its Item ID may be new: it stays in this document only. When the
 * Item ID is in the Items database with an approved buying price, that cost is kept so Management sees the margin. */
function documentLine(s:Survey,m:Masters,component:{key:string;qty:string;itemId?:string},selection:NonNullable<Survey['directProducts']>[number],warnings:string[]):CostLine{
  const stock=component.itemId?m.catalogue?.find(i=>i.item_id===component.itemId):undefined;
  if(!stock)warnings.push(`${selection.key}: Item ID is not in the Items database. It is kept in this document only.`);
  const rate=stock?.rate_key?m.rates.find(r=>r.key===stock.rate_key&&r.rate!==null&&r.status!=='Inactive'&&!quotationPriceUnapproved(r)):undefined;
  const cost=rate&&rate.pricing_basis!=='selling'?rate:undefined;
  const quantity=new Decimal(component.qty),unitRate=new Decimal(cost?.rate??selection.unitPrice!);
  const rateKey=stock?.rate_key??'';
  return {itemId:stock?.item_id,itemVersion:stock?.version,stockBrand:stock?.payload.brandCategory,costingCategory:stock?.payload.category,...(rateKey?{rateKey}:{}),
    key:component.key,description:selection.description!,documentDescription:selection.description!,documentItem:true,brand:'',brandAlternatives:[],
    specification:stock?.payload.technicalDescription||null,specVersion:null,qty:quantity.toString(),unit:selection.unit!,rate:unitRate.toString(),rateVersion:cost?.version??0,rateStatus:'Active',
    ...(cost?{sellingPriceOverride:selection.unitPrice!}:{sellingPrice:true as const}),total:quantity.mul(unitRate).toString(),
    phase:/^(HYB-|BAT-|CH-BMS-|BMS-)/.test(rateKey)?'BESS':isSolarPanelProduct({key:rateKey,item_group:stock?.payload.itemGroup,costingCategory:stock?.payload.category})?'Solar Panels':'EPC',epc:''};
}

/** Reprice saved direct-product BOQs without altering their immutable saved snapshot. */
export function directProductTaxBasis(boq:BoqSnapshot):BoqSnapshot {
 if(boq.survey.family!=='direct-product')return boq;
 const lines=boq.lines.map(line=>isSolarPanelProduct(line)?{...line,phase:'Solar Panels'}:line);
 return {...boq,lines,summary:['Solar Panels','BESS','EPC'].map(name=>({name,cost:lines.filter(l=>l.phase===name).reduce((sum,l)=>sum.add(l.total),new Decimal(0)).toString(),perWatt:'0.00'}))};
}
