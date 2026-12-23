import {Children, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {ListPagination,paginateRows,useListPage} from './ListPagination.js';

/** How many columns the table really shows, read from its heading row. The row of page buttons must span exactly
 * these: a larger number adds empty columns, and a fixed-layout table then squeezes its real columns to a few pixels. */
function useColumnCount(paged:boolean){
 const body=useRef<HTMLTableSectionElement>(null),[columns,setColumns]=useState(1);
 useLayoutEffect(()=>{
  if(!paged)return;
  const table=body.current?.closest('table'),row=table?.tHead?.rows[0]??body.current?.rows[0];
  const count=[...(row?.cells??[])].filter(cell=>getComputedStyle(cell).display!=='none').reduce((sum,cell)=>sum+cell.colSpan,0);
  setColumns(Math.max(1,count));
 });
 return {body,columns};
}

/** Page search results without truncating their source, totals or selection state. */
export function PagedTableBody({children,label='records'}:{children:ReactNode;label?:string}){
 const rows=Children.toArray(children);
 const key=JSON.stringify(rows.map((row:any)=>row.key));
 const [page,setPage]=useListPage(key);
 const pagination=paginateRows(rows,page);
 const {body,columns}=useColumnCount(pagination.pages>1);
 return <tbody ref={body}>{pagination.rows}{pagination.pages>1&&<tr className="pz-pagination-row"><td colSpan={columns}><ListPagination pagination={pagination} onPageChange={setPage} label={label}/></td></tr>}</tbody>;
}

export function PagedResults({children,label='documents',className,optionList=false}:{children:ReactNode;label?:string;className?:string;optionList?:boolean}){
 const rows=Children.toArray(children),key=JSON.stringify(rows.map((row:any)=>row.key));
 const [page,setPage]=useListPage(key),pagination=paginateRows(rows,page);
 return <div className={className}>{optionList?<div role="listbox" aria-label={label}>{pagination.rows}</div>:pagination.rows}<ListPagination pagination={pagination} onPageChange={setPage} label={label}/></div>;
}
