import {test,expect,type Page} from '@playwright/test';
import {actors,login} from './release-fixtures.js';

// Owner request, 1 January 2027: in Plan a batch the sites are selected by voice; the person still saves the batch.
const shot=(page:Page,name:string)=>page.screenshot({path:`test-results/batch-voice-${name}.png`});
async function open(page:Page,voice=true){
 // A stand-in for the browser's voice typing: the test says what was "heard".
 await page.addInitScript(on=>{
  const w=window as any;delete w.SpeechRecognition;delete w.webkitSpeechRecognition;
  for(const key of ['SpeechRecognition','webkitSpeechRecognition'])Object.defineProperty(w,key,{configurable:true,writable:true,value:undefined});
  if(!on)return;
  w.webkitSpeechRecognition=class{start(){w.heard=(...phrases:string[])=>(this as any).onresult({results:phrases.map(p=>Object.assign([{transcript:p}],{isFinal:true}))});w.fail=(error:string)=>{(this as any).onerror({error});(this as any).onend();};}stop(){setTimeout(()=>(this as any).onend(),0);}abort(){}};
 },voice);
 await actors(page.request);await login(page.request);const writes:any[]=[];
 const site=(id:string,name:string,ipo:string,more={})=>({id,name,ipo,stage:'received',installation:true,completed:false,projectType:'ups',operationsTeam:'central',updatedAt:'2026-12-20T10:00:00Z',documents:[],history:[],accounts:[],blockers:[],planningBatches:[],version:1,...more});
 const sites=[site('a','Samanabad','CHP-377'),site('b','Abbot Road Branch','CHP-376'),site('c','Walton Road Lahore','CHP-345'),site('d','Walton Cantt','CHP-163 · 12/250'),site('e','Chur Chak','CHP-163 · 55/250'),site('f','Clifton Block 5','CHP-401',{operationsTeam:'south'}),
  ...Array.from({length:12},(_,i)=>site('x'+i,`Gulberg Market ${i+20}`,'CHP-'+(500+i),{updatedAt:'2026-12-28T10:00:00Z'}))];
 await page.route('**/api/operations-board/**',r=>{if(r.request().method()!=='GET')writes.push(r.request().postDataJSON());const path=new URL(r.request().url()).pathname;if(path.endsWith('/sites'))return r.fulfill({json:{sites,access:{kind:'owner',team:null,name:'Owner'}}});if(path.endsWith('/batches'))return r.fulfill({json:{batches:[]}});if(path.endsWith('/resources'))return r.fulfill({json:{resources:[]}});return r.fulfill({json:{vendors:[]}});});
 await page.goto('/operations/batches');await page.getByRole('button',{name:'Plan a batch',exact:true}).click();
 const voicePart=page.getByRole('group',{name:'Select sites by voice',exact:true}),speak=voicePart.getByRole('button',{name:'Speak site names',exact:true}),stop=voicePart.getByRole('button',{name:'Stop listening',exact:true});
 const say=async(...phrases:string[])=>{await speak.click();await expect(stop).toBeVisible();await page.evaluate(p=>(window as any).heard(...p),phrases);};
 return {writes,voicePart,speak,stop,say,rows:page.locator('.ob-stop-table tbody tr')};
}
test('sites named aloud are selected, unclear ones are asked, and nothing is saved by voice',async({page})=>{
 const {writes,voicePart,speak,stop,say,rows}=await open(page);
 await say('Samanabad');await stop.click();await expect(voicePart).toContainText('Choose the Operations team first');await expect(rows).toHaveCount(0);
 await say('create a batch for central team Samanabad and Abbot Road','Walton','Clifton Block 5','Jia Bagga');
 await expect(voicePart).toContainText('create a batch for central team');await voicePart.scrollIntoViewIfNeeded();await shot(page,'1-listening');
 await stop.click();await expect(speak).toBeVisible();
 await expect(page.getByLabel('Operations team',{exact:true})).toHaveValue('central');await expect(rows).toHaveCount(2);
 await expect(voicePart).toContainText('Selected: Samanabad (CHP-377), Abbot Road Branch (CHP-376)');await expect(voicePart).toContainText('Cannot be added to this batch: Clifton Block 5 (CHP-401)');await expect(voicePart).toContainText('Not found: “jia bagga”');
 const question=voicePart.getByRole('group',{name:'Which site is “walton”?',exact:true});await expect(question.getByRole('button')).toHaveCount(3);await expect(question).toBeInViewport();await shot(page,'2-question');
 await question.getByRole('button',{name:'Walton Road Lahore (CHP-345)',exact:true}).click();await expect(question).toHaveCount(0);await expect(rows).toHaveCount(3);
 await rows.first().scrollIntoViewIfNeeded();await shot(page,'3-selected');
 // Said again, and more sites added; the team is not changed once sites are selected.
 await say('south team Samanabad, CHP 163 order 55');await stop.click();await expect(voicePart).toContainText('Already selected: Samanabad');await expect(voicePart).toContainText('The Operations team was not changed.');await expect(rows).toHaveCount(4);
 expect(writes).toHaveLength(0);
 await page.setViewportSize({width:390,height:844});await say('Walton Cantt, church chak, Guliyana');await stop.click();await expect(rows).toHaveCount(5);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(voicePart.getByRole('button',{name:'None of these',exact:true})).toBeInViewport();await page.mouse.move(0,0);await page.waitForTimeout(400);await shot(page,'4-phone');
});
test('silence ends the listening by itself, and microphone problems are explained',async({page})=>{
 const {voicePart,speak,say,rows}=await open(page);
 await page.getByLabel('Operations team',{exact:true}).selectOption('central');
 await say('Samanabad');await expect(rows).toHaveCount(1,{timeout:9000});await expect(speak).toBeVisible();
 await speak.click();await page.evaluate(()=>(window as any).fail('not-allowed'));await expect(voicePart).toContainText('The microphone is blocked.');await expect(speak).toBeVisible();
});
test('a browser without voice typing shows no microphone',async({page})=>{
 const {voicePart}=await open(page,false);await expect(page.getByLabel('Operations team',{exact:true})).toBeVisible();await expect(voicePart).toHaveCount(0);
});
