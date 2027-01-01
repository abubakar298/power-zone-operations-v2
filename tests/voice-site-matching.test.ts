import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchSpokenSites,spokenTeam,withoutTeam} from '../web/voice/site-matching.js';

const site=(name:string,ipo:string)=>({id:name+ipo,name,ipo});
const sites=[site('Samanabad','CHP-377'),site('Abbot Road Branch','CHP-376'),site('Walton Road Lahore','CHP-345'),site('Walton Cantt','CHP-163 · 12/250'),
 site('Chur Chak','CHP-163 · 55/250'),site('Guliyana','CHP-163 · 151/250'),site('I8 Blue Area','CHP-163 · 5/250'),site('Lahore Medical & Dental College','CHP-410'),site('Model Town Link Road','CHP-380')];
const say=(text:string)=>{const r=matchSpokenSites(text,sites);return {sure:r.matches.filter(m=>m.sure).map(m=>m.sites[0].name),ask:r.matches.filter(m=>!m.sure).map(m=>[m.spoken,...m.sites.map(s=>s.name)]),unknown:r.unknown};};

test('named sites are selected, with or without pauses and request words',()=>{
 const both={sure:['Samanabad','Abbot Road Branch'],ask:[],unknown:[]};
 for(const text of ['create a batch of Samanabad and Abbot Road','Samanabad, Abbot Road Branch','add samanabad abbot road','please make a batch for the Samanabad site and the UBL Abbot Road branch','Samanabad aur Abbot Road ka batch banao','saman abad, abbot road'])assert.deepEqual(say(text),both,text);
 assert.deepEqual(say('Lahore Medical and Dental College, I-8 Blue Area').sure,['Lahore Medical & Dental College','I8 Blue Area']);
 assert.deepEqual(say('Samanabad Samanabad').sure,['Samanabad'],'a repeated name counts once');
});
test('IPO numbers select the site, also as words; a shared IPO needs its order number',()=>{
 for(const text of ['CHP 377','C H P 377','chp-377','CHP three seven seven','CHP three seventy seven','CHP three hundred seventy seven','377'])assert.deepEqual(say(text).sure,['Samanabad'],text);
 for(const text of ['CHP 163 order number 55','CHP-163 55/250','CHP 163 55 of 250'])assert.deepEqual(say(text).sure,['Chur Chak'],text);
 const shared=say('CHP 163');assert.deepEqual(shared.sure,[]);assert.equal(shared.ask[0].length,5);
 assert.deepEqual(say('CHP 163 order 99'),{sure:[],ask:[],unknown:['CHP 163 order 99']});
 assert.deepEqual(say('CHP 999').sure,[]);
});
test('it never guesses: several fits and names that only sound alike are questions',()=>{
 assert.deepEqual(say('Walton').ask,[['walton','Walton Road Lahore','Walton Cantt']]);
 assert.deepEqual(say('Walton Road').sure,['Walton Road Lahore']);
 for(const [text,name] of [['church chak','Chur Chak'],['gulliana','Guliyana'],['summan abad','Samanabad']])assert.deepEqual(say(text),{sure:[],ask:[[text,name]],unknown:[]},text);
 assert.deepEqual(say('Jia Bagga and Samanabad'),{sure:['Samanabad'],ask:[],unknown:['jia bagga']});
 // A word it cannot explain beside a name: the person decides.
 for(const [text,name] of [['jia chak','Chur Chak'],['walton karachi','Walton Road Lahore'],['samanabad morr','Samanabad'],['samanabad 2','Samanabad']])assert.deepEqual([say(text).sure,say(text).ask[0].includes(name)],[[],true],text);
 assert.deepEqual(say('Samanabad Lahore').sure,['Samanabad']);
 // A city or "road" alone names no site.
 assert.deepEqual(say('Lahore road'),{sure:[],ask:[],unknown:[]});
 assert.deepEqual(say(''),{sure:[],ask:[],unknown:[]});
});
test('the team is read only from "central/south team" and is not taken for a site',()=>{
 assert.equal(spokenTeam('Central team, Samanabad'),'central');assert.equal(spokenTeam('for south operations team add'),'south');assert.equal(spokenTeam('South City Samanabad'),undefined);
 assert.deepEqual(say(withoutTeam('create a batch for central team Samanabad')),{sure:['Samanabad'],ask:[],unknown:[]});
});
