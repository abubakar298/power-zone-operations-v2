import {EvidencePreview} from './EvidencePreview.js';
import {DocumentPreview} from './AccountsDocumentPreview.js';
import type {AccountsCustomerPo} from '../../shared/accounts-customer-po.js';
import {customerPoDescription} from '../../shared/accounts-customer-po.js';

/** Customer PO next to its IPO (owner request, 29 Nov 2026). Main item on the first line, PO number underneath. */
export function AccountsCustomerPoItem({po}:{po?:AccountsCustomerPo|null}){
 return <div className="accounts-customer-po-item"><span>Customer PO</span><small>{customerPoDescription(po)}</small></div>;
}

/** View/download action for the same row. Nothing to open when the PO is not uploaded; the item says so. */
export function AccountsCustomerPoAction({po,ipoNumber}:{po?:AccountsCustomerPo|null;ipoNumber:string}){
 if(!po?.available||!po.url)return null;
 return <EvidencePreview url={po.url} title={`Customer PO${po.poNumber?' '+po.poNumber:''} · ${ipoNumber}`} filename={po.filename??undefined} label="View PO"/>;
}

/** Full preview under the IPO on the IPO Review page. */
export function AccountsCustomerPoPreview({po,ipoNumber}:{po?:AccountsCustomerPo|null;ipoNumber:string}){
 if(po?.available&&po.url)return <DocumentPreview compactControls title={`Customer PO${po.poNumber?' '+po.poNumber:''} · ${ipoNumber}`} url={po.url} downloadFilename={po.filename??undefined}/>;
 return <section className="ipo-document-preview accounts-customer-po-missing" aria-label="Customer PO"><div className="ipo-preview-heading"><h4>Customer PO</h4></div><p role="status">{customerPoDescription(po)}</p></section>;
}
