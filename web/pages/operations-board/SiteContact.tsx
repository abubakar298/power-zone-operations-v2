import {useEffect,useState} from 'react';
import {api} from '../../api.js';
import {PocPhone} from '../../components/SiteContactDetails.js';
import {Button} from '../../ui/Button.js';
import {Loader} from '../../ui/Loader.js';
import {Section} from './forms.js';
import type {Site} from './types.js';

type Contact={pocName:string;pocPhone:string};

/** Read-only: the site contact Coordination saved for this order. */
export function SiteContact({site}:{site:Site}){
 const [contact,setContact]=useState<Contact>(),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
 useEffect(()=>{let live=true;setError('');api<Contact>(`/operations-board/sites/${encodeURIComponent(site.id)}/contact`).then(v=>{if(live)setContact(v);},e=>{if(live)setError((e as Error).message);});return()=>{live=false;};},[site.id,site.version,attempt]);
 return <Section title="Site contact">{error?<><p role="alert" className="form-error">{error}</p><div className="ob-actions"><Button variant="neutral" onClick={()=>setAttempt(attempt+1)}>Try again</Button></div></>:!contact?<Loader>Loading site contact…</Loader>:
  <div className="ob-facts"><div><span>POC Name</span><strong>{contact.pocName||'Not recorded'}</strong></div><div><span>POC No.</span><strong><PocPhone value={contact.pocPhone}/></strong></div></div>}</Section>;
}
