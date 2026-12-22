import {Button} from './Button.js';
/** The one zoom control for every document preview: − , the current size, + . */
export function ZoomControls({title,zoom,onZoom,min=50,max=250,step=25}:{title:string;zoom:number;onZoom:(zoom:number)=>void;min?:number;max?:number;step?:number}){
 return <div className="pz-zoom" role="group" aria-label={title+' zoom controls'}>
  <Button aria-label="Zoom out" title="Zoom out" disabled={zoom<=min} onClick={()=>onZoom(Math.max(min,zoom-step))}>−</Button>
  <span aria-live="polite" aria-atomic="true">{zoom}%</span>
  <Button aria-label="Zoom in" title="Zoom in" disabled={zoom>=max} onClick={()=>onZoom(Math.min(max,zoom+step))}>+</Button>
 </div>;
}
