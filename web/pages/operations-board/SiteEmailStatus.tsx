import {useEffect,useState} from 'react';
import {api} from '../../api.js';
import {Section} from './forms.js';
import {day,type Site} from './types.js';

type Status={state:string;missing:string[];reason:string|null;preview:{documents?:{sr:number;label:string}[]}|null;sentAt:string|null;checkedAt:string|null};

/** Read-only line on the site page: the automatic site email is fully automatic, so there is nothing to press. */
export function SiteEmailStatus({site}:{site:Site}){
 const [status,setStatus]=useState<Status|null>();
 useEffect(()=>{let live=true;api<{status:Status|null}>(`/operations-board/sites/${encodeURIComponent(site.id)}/email-status`).then(r=>{if(live)setStatus(r.status);},()=>{if(live)setStatus(null);});return()=>{live=false;};},[site.id,site.version]);
 // Not checked yet (for example while automatic email is off): show nothing.
 if(!status||status.state==='pending'&&!status.checkedAt)return null;
 const text=siteEmailText(status);
 return <Section title="Site email">
  <div className="ob-facts"><div><span>Status</span><strong>{text.title}</strong>{text.detail&&<small>{text.detail}</small>}</div></div>
  {status.state==='ready'&&!!status.preview?.documents?.length&&<div className="pz-stack"><p>Preview only: nothing has been sent. The email would carry:</p><ol>{status.preview.documents.map(d=><li key={d.sr}>{d.label}</li>)}</ol></div>}
 </Section>;
}

export function siteEmailText(status:Status):{title:string;detail?:string}{
 switch(status.state){
  case 'waiting':return {title:'Waiting for documents',detail:`Still needed: ${status.missing.join(', ')}.`};
  case 'ready':return {title:'Ready (preview only)',detail:'Every document is saved. The email is prepared but not sent while automatic email is in preview.'};
  case 'sending':return {title:'Sending'};
  case 'sent':return {title:'Sent',detail:status.sentAt?`Sent on ${day(status.sentAt)} to Accounts and the site team.`:undefined};
  case 'held':return {title:'On hold',detail:status.reason??undefined};
  case 'before-start':case 'not-switched-on':return {title:'Not emailed',detail:status.reason??undefined};
  default:return {title:'Checking documents'};
 }
}
