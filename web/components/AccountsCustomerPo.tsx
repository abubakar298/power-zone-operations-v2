import {EvidencePreview} from './EvidencePreview.js';
import {DocumentPreview} from './AccountsDocumentPreview.js';
import type {AccountsCustomerPo} from '../../shared/accounts-customer-po.js';
import {customerDocumentLabel,customerPoDescription} from '../../shared/accounts-customer-po.js';

/** Customer PO, Email approval or WhatsApp approval next to its IPO (owner requests, 29 and 30 Nov 2026).
 * Main item on the first line, reference underneath. */
export function AccountsCustomerPoItem({po}:{po?:AccountsCustomerPo|null}){
 return <div className="accounts-customer-po-item"><span>{customerDocumentLabel(po)}</span><small>{customerPoDescription(po)}</small></div>;
}

const title=(po:AccountsCustomerPo,ipoNumber:string)=>`${po.documentType}${po.reference?' '+po.reference:''} · ${ipoNumber}`;

/** View/download action for the same row. Nothing to open when no file is uploaded; the item says so. */
export function AccountsCustomerPoAction({po,ipoNumber}:{po?:AccountsCustomerPo|null;ipoNumber:string}){
 if(!po?.available||!po.url)return null;
 return <EvidencePreview url={po.url} title={title(po,ipoNumber)} filename={po.filename??undefined} label={po.documentType==='Customer PO'?'View PO':'View approval'}/>;
}

/** Full preview under the IPO on the IPO Review page. */
export function AccountsCustomerPoPreview({po,ipoNumber}:{po?:AccountsCustomerPo|null;ipoNumber:string}){
 if(po?.available&&po.url)return <DocumentPreview compactControls title={title(po,ipoNumber)} url={po.url} downloadFilename={po.filename??undefined}/>;
 return <section className="ipo-document-preview accounts-customer-po-missing" aria-label={customerDocumentLabel(po)}><div className="ipo-preview-heading"><h4>{customerDocumentLabel(po)}</h4></div><p role="status">{customerPoDescription(po)}</p></section>;
}
