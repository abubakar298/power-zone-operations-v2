import {test,expect} from '@playwright/test';
import {actors,login} from './release-fixtures.js';

// The CHP-370 pattern with fictional records: Inventory sent material on a temporary OGP, then Operations
// marked the site delivered before the proper DO. Inventory links the temporary DO to the site, and the
// site's Materials page then makes and saves the proper DO, which names the temporary DO it replaces.
// Server replies are simulated; tests/temporary-do-replacement.test.ts covers the server rules.
test('Inventory links a temporary DO to its delivered site and saves the proper DO that replaces it',async({page})=>{
 await actors(page.request);await login(page.request);
 const temporaryId='55555555-5555-4555-8555-555555555555',planId='11111111-1111-4111-8111-111111111111',fixedDraft='22222222-2222-4222-8222-222222222222',siteId='33333333-3333-4333-8333-333333333333',basisId='88888888-8888-4888-8888-888888888888';
 const temporary={id:temporaryId,number:'TMP-OGP-20261128-0007',version:1,type:'OGP',createdAt:'2026-11-28T05:00:00Z',date:'2026-11-28',warehouse:'Lahore warehouse',party:'Fictional market branch',sourceReference:'SIM-IPO-370',actualReference:'',notes:'',detailsConfirmed:false,lines:[{itemId:'CH-VPD-63A/2P',description:'VPD 2P',quantity:'4',unit:'piece',remarks:''}]};
 const candidate={sourceKind:'linked-ipo',basisId,siteId,registeredSiteId:'live-ipo:'+siteId,ipo:'SIM-IPO-370',siteName:'Fictional Market Branch',customer:'Fictional bank'};
 let link:any;const links:any[]=[],saves:any[]=[],issues:any[]=[];
 const temporaryDo=()=>({linkId:'99999999-9999-4999-8999-999999999999',id:temporaryId,number:temporary.number,replacedBy:issues.length?{dispatchId:'d1',number:'SIM-DO-1'}:null});
 const source=()=>({sourceKind:'linked-ipo',basisId,basisVersion:1,siteId,registeredSiteId:'live-ipo:'+siteId,siteName:candidate.siteName,ipo:candidate.ipo,customer:candidate.customer,installation:true,authorization:'approved-ipo-boq',items:[{key:'CH-VPD-63A/2P',description:'VPD 2P',qty:'4',unit:'piece'}],temporaryDo:temporaryDo()});
 const transport={issuedTo:'Fixture team',vehicle:'Fixture vehicle',driver:'Fixture driver',driverIdentity:''};
 const vpd={key:'44444444-4444-4444-8444-444444444444',itemId:'CH-VPD-63A/2P',description:'VPD 2P',unit:'piece',out:'4',sites:[siteId],fixedGroup:'other',basisLine:0};
 const plan=(version:number)=>({id:planId,version,variableSupply:'single-site',fixed:{id:fixedDraft,version,snapshot:{kind:'fixed',parent:false,warehouse:'Lahore warehouse',sites:[source()],lines:[vpd],transport}},variable:null});
 await page.route('**/api/material-dispatches/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname.replace('/api/material-dispatches',''),method=route.request().method();
  if(path==='/access')return route.fulfill({json:{kind:'dispatcher',warehouses:['Lahore warehouse']}});
  if(path==='/temporary-documents'&&method==='GET')return route.fulfill({json:{canLinkSites:true,documents:[link?{...temporary,doLink:link}:temporary],warehouses:['Lahore warehouse'],items:[]}});
  if(path===`/temporary-documents/${temporaryId}/site-candidates`)return route.fulfill({json:{sites:[candidate,{...candidate,siteId:'66666666-6666-4666-8666-666666666666',basisId:'77777777-7777-4777-8777-777777777777',ipo:'SIM-IPO-999',siteName:'Other fictional site'}]}});
  if(path===`/temporary-documents/${temporaryId}/site-link`){const body=route.request().postDataJSON();links.push(body);link={linkId:'99999999-9999-4999-8999-999999999999',ipoId:siteId,ipo:candidate.ipo,siteName:candidate.siteName,linkedAt:'2026-12-02T05:00:00Z',replacedBy:null};return route.fulfill({json:{...temporary,doLink:link}});}
  if(path==='/intake')return route.fulfill({json:{sources:[source()],catalogue:[{itemId:vpd.itemId,description:vpd.description,units:['piece']}],warehouses:['Lahore warehouse']}});
  if(path==='/site-plans/'+planId&&method==='GET')return route.fulfill({json:plan(1)});
  if(path==='/site-plans'&&method==='POST'){saves.push(route.request().postDataJSON());return route.fulfill({json:{id:planId,version:saves.length+1}});}
  if(path==='/site-plans/'+planId+'/issue'){issues.push(route.request().postDataJSON());return route.fulfill({json:{id:'d1',number:'SIM-DO-1'}});}
  if(path==='/site-plans/'+planId+'/issued')return route.fulfill({json:{dispatches:issues.length?[{id:'d1',number:'SIM-DO-1',createdAt:'2026-12-02T05:00:00Z',partialDelivery:false,additional:false,variable:false,lines:[{key:vpd.key,itemId:vpd.itemId,unit:'piece',quantity:'4'}]}]:[]}});
  // The saved DO opens in the document preview, which needs the whole printed document.
  if(path==='/issued/d1/document.pdf')return route.fulfill({json:{kind:'fixed-do',status:'prepared',title:'Delivery Order',reference:'SIM-DO-1',warehouse:'Lahore warehouse',sites:[{name:candidate.siteName,ipo:candidate.ipo,customer:candidate.customer}],rows:[{itemId:vpd.itemId,description:vpd.description,unit:'piece',issued:'4',used:null,returned:null}],note:'',issuedLabel:'Issued Qty',signatures:[],stockPosting:false,date:'2026-12-02',transport}});
  if(path==='/stock')return route.fulfill({json:{authority:{state:'active',source_sha256:'a'.repeat(64),version:1},positions:[{itemId:vpd.itemId,unit:'piece',currentClosing:'10',ledgerRevision:0}]}});
  if(path==='/transport-choices')return route.fulfill({json:{choices:[]}});
  return route.fulfill({json:{versions:[],files:[],dispatches:[],receipts:[],lines:[]}});
 });

 // 1. Temporary Documents: link the TMP-OGP to the site it delivered to.
 await page.goto('/inventory/temporary-documents');
 const row=page.locator('.temporary-document-row').filter({hasText:temporary.number});
 await expect(row).toBeVisible();
 await row.getByRole('button',{name:'Link to site',exact:true}).click();
 const pick=row.getByRole('combobox');
 await pick.fill('370');await page.getByRole('option',{name:/SIM-IPO-370/}).click();
 await row.getByRole('button',{name:'Save site link',exact:true}).click();
 await expect(page.getByRole('status')).toContainText(`${temporary.number} is linked to SIM-IPO-370 · Fictional Market Branch`);
 await expect(row).toContainText('Site: SIM-IPO-370 · Fictional Market Branch · Waiting for the proper DO');
 expect(links).toHaveLength(1);expect(links[0]).toMatchObject({sourceKind:'linked-ipo',basisId,siteId});
 await expect(row.getByRole('button',{name:'Remove site link',exact:true})).toBeVisible();

 // 2. Material issuance: the delivered site shows its temporary DO and saves the proper DO as normal.
 await page.goto('/inventory/materials/'+planId);
 await expect(page.getByRole('note')).toContainText(`Delivered on temporary DO ${temporary.number}`);
 await page.getByRole('button',{name:'Preview & Save DO',exact:true}).click();
 const review=page.getByRole('dialog',{name:'Review DO before saving'});
 await expect(review).toContainText('Replaces temporary DO');await expect(review).toContainText(temporary.number);
 await review.getByRole('button',{name:'Save DO',exact:true}).click();
 await expect.poll(()=>issues.length).toBe(1);
 // The saved preparation is issued as the proper DO; the server links it to the temporary DO.
 expect(issues[0]).toMatchObject({version:1,partialDelivery:false});
 await expect(page.getByRole('status').filter({hasText:'SIM-DO-1'})).toBeVisible();
});
