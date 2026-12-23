/* From Uiverse.io by Tsiangana - https://uiverse.io/Tsiangana/sweet-rattlesnake-28
   MIT License, Copyright (c) Tsiangana (Tsiangana Zau) */
import type {ButtonHTMLAttributes} from 'react';

type Props=Omit<ButtonHTMLAttributes<HTMLButtonElement>,'children'>&{label?:string;loading?:boolean;loadingLabel?:string;
 /** Always show the words: final confirmations, and lists where the label names the record. */
 labelled?:boolean};
/** Delete or remove a record, row or file. A round bin that opens to show its label on hover and keyboard focus;
 *  touch screens always show the label. The slot keeps the opened width free, so nothing beside it moves. */
export function DeleteButton({label='Delete',loading=false,loadingLabel='Working…',labelled=false,disabled,type='button',className='',...props}:Props){
 const text=loading?loadingLabel:label;
 return <span className={`pz-delete-slot${labelled||loading?' pz-delete-slot--labelled':''}`} data-label={text}>
  <button {...props} type={type} disabled={disabled||loading} aria-busy={loading||undefined} className={`pz-button pz-button--danger pz-delete ${className}`}>
   <span className="pz-delete__sign" aria-hidden="true"><svg viewBox="0 0 16 16" width="17" height="17" fill="currentColor"><path d="M11 1.5v1h3.5a.5.5 0 0 1 0 1h-.538l-.853 10.66A2 2 0 0 1 11.115 16h-6.23a2 2 0 0 1-1.994-1.84L2.038 3.5H1.5a.5.5 0 0 1 0-1H5v-1A1.5 1.5 0 0 1 6.5 0h3A1.5 1.5 0 0 1 11 1.5m-5 0v1h4v-1a.5.5 0 0 0-.5-.5h-3a.5.5 0 0 0-.5.5M4.5 5.029l.5 8.5a.5.5 0 1 0 .998-.06l-.5-8.5a.5.5 0 1 0-.998.06Zm6.53-.528a.5.5 0 0 0-.528.47l-.5 8.5a.5.5 0 0 0 .998.058l.5-8.5a.5.5 0 0 0-.47-.528ZM8 4.5a.5.5 0 0 0-.5.5v8.5a.5.5 0 0 0 1 0V5a.5.5 0 0 0-.5-.5"/></svg></span>
   <span className="pz-delete__text">{text}</span>
  </button>
 </span>;
}
