/* From Uiverse.io by gleydson_9898 - https://uiverse.io/gleydson_9898/new-treefrog-13
   MIT License, Copyright (c) gleydson_9898 (Gleydson Dyego) */
import {useEffect,useLayoutEffect,useRef,type ReactNode} from 'react';

export type Choice<T extends string>=readonly [value:T,label:ReactNode,state?:{disabled?:boolean;busy?:boolean}];

/**
 * A row of choices where one is on, with a slider that moves to it. For short choices that switch a list, a section
 * or a mode; dashboard cards with a count and a note stay cards.
 * `clearTo`: pressing the choice that is on switches it off (sends this value).
 * `kind`: how a screen reader hears it: buttons (default), tabs, or links to pages.
 */
export function ChoiceBar<T extends string>({label,value,options,onChange,clearTo,disabled=false,kind='buttons',className=''}:{label:string;value:T;options:readonly Choice<T>[];onChange:(value:T)=>void;clearTo?:T;disabled?:boolean;kind?:'buttons'|'tabs'|'pages';className?:string}){
 const bar=useRef<HTMLDivElement>(null),slider=useRef<HTMLSpanElement>(null),last=useRef({place:'',value:''});
 // Labels have different widths and wrap on phones, so the slider takes the place and size of the chosen button.
 const place=()=>{
  const mark=slider.current,on=bar.current?.querySelector<HTMLElement>('[data-on]');
  if(!mark)return;
  if(!on||!on.offsetWidth){delete mark.dataset.shown;last.current={place:'',value:''};return;}
  const next=[on.offsetLeft,on.offsetTop,on.offsetWidth,on.offsetHeight].join();
  if(next===last.current.place)return;
  // It slides only between two choices; it appears, or follows a resized window, in place.
  const slides=last.current.place!==''&&last.current.value!==value;
  if(!slides)mark.style.transition='none';
  mark.style.transform=`translate(${on.offsetLeft}px,${on.offsetTop}px)`;mark.style.width=on.offsetWidth+'px';mark.style.height=on.offsetHeight+'px';mark.dataset.shown='';
  if(!slides){void mark.offsetWidth;mark.style.transition='';}
  last.current={place:next,value};
 };
 const latest=useRef(place);latest.current=place;
 useLayoutEffect(()=>latest.current());
 useEffect(()=>{
  const observer=new ResizeObserver(()=>latest.current());
  for(const item of [bar.current!,...bar.current!.querySelectorAll('button')])observer.observe(item);
  return()=>observer.disconnect();
 },[options.length]);
 return <div ref={bar} className={`pz-choice ${className}`.trim()} role={kind==='tabs'?'tablist':kind==='pages'?'navigation':'group'} aria-label={label}>
  {options.map(([id,text,state])=>{
   const on=id===value;
   return <button key={id} type="button" className="pz-choice-option" data-on={on?'':undefined} disabled={disabled||state?.disabled||state?.busy} aria-busy={state?.busy||undefined}
    role={kind==='tabs'?'tab':undefined} aria-selected={kind==='tabs'?on:undefined} aria-pressed={kind==='buttons'?on:undefined} aria-current={kind==='pages'&&on?'page':undefined}
    onClick={()=>onChange(on&&clearTo!==undefined?clearTo:id)}>{text}</button>;
  })}
  <span ref={slider} className="pz-choice-slider" aria-hidden="true"/>
 </div>;
}
