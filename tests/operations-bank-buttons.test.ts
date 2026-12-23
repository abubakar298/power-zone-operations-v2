import {test} from 'node:test';
import assert from 'node:assert/strict';
import {boardCounts,matchesSiteButtons,matchesSiteSearch,siteBank} from '../web/pages/operations-board/types.js';

const site=(id:string,customer:string|undefined,projectType:string,extra:Record<string,unknown>={})=>({id,name:'Branch '+id,ipo:'IPO-'+id,stage:'received',installation:projectType!=='delivery-only',projectType,...(customer===undefined?{}:{customer}),...extra});
const sites=[
 site('a','UBL','ups'),site('b','United Bank Limited','solar-bess'),site('c','United Bank Limited','delivery-only'),
 site('d','MBL','ups'),site('e','Meezan Bank Limited','solar'),
 site('f','Bank Alfalah Limited','ups'),site('g','Elahi Energy','bess'),site('h',undefined,'ups'),
];
const shown=(type:string,bank:string)=>sites.filter(s=>matchesSiteButtons(s,type,bank)).map(s=>s.id).join('');

test('the bank comes from the saved customer, short or full name',()=>{
 for(const customer of ['UBL','ubl',' United Bank Limited ','United  Bank Ltd.','United Bank','United Bank Limited (UBL)'])assert.equal(siteBank({id:'x',customer}),'UBL',customer);
 for(const customer of ['MBL','mbl','Meezan Bank Limited','Meezan Bank Ltd','Meezan Bank','Meezan','Meezan Bank Limited (MBL)'])assert.equal(siteBank({id:'x',customer}),'MBL',customer);
 for(const customer of ['Bank Alfalah Limited','UBL Fund Managers','Habib Metropolitan Bank','United Bakers','Fixture'])assert.equal(siteBank({id:'x',customer}),null,customer);
});

test('an imported site without a customer uses its register key; a site name is never used',()=>{
 assert.equal(siteBank({id:'registered-UBL:UPS:5/250'}),'UBL');
 assert.equal(siteBank({id:'x',sourceKey:'MBL:CHP-338:60-site order:15/60',customer:'Customer not recorded'}),'MBL');
 assert.equal(siteBank({id:'registered-UBL:UPS:5/250',customer:'Bank Alfalah Limited'}),null,'A saved customer always wins');
 const named={id:'live-ipo:1',name:'UBL Meezan Chowk Branch'};
 assert.equal(siteBank(named),null);
});

test('without a bank the project type buttons work as before',()=>{
 assert.equal(shown('',''),'abcdefgh');
 assert.equal(shown('solar',''),'be');assert.equal(shown('ups',''),'adfh');assert.equal(shown('delivery',''),'c');
});

test('a bank shows only its own sites, alone or together with a project type',()=>{
 assert.equal(shown('','UBL'),'abc');assert.equal(shown('','MBL'),'de');
 assert.equal(shown('ups','UBL'),'a');assert.equal(shown('solar','UBL'),'b');assert.equal(shown('delivery','UBL'),'c');
 assert.equal(shown('ups','MBL'),'d');assert.equal(shown('solar','MBL'),'e');assert.equal(shown('delivery','MBL'),'');
});

test('the stage cards count the chosen bank together with the search',()=>{
 const counts=(bank:string,search='')=>boardCounts(sites.filter(s=>matchesSiteButtons(s,'',bank)&&matchesSiteSearch(s,search)));
 assert.deepEqual(counts('UBL'),{total:3,received:3});
 assert.deepEqual(counts('UBL','branch b'),{total:1,received:1});
 assert.deepEqual(counts('MBL','branch b'),{total:0});
});
