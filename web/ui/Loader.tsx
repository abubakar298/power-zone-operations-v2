import type {ReactNode} from 'react';
import './loader.css';
/** The one "please wait" sign of the portal: three bouncing dots with the message under them.
 * `page`: nothing else is on the screen yet, so it sits in the middle of it. */
export function Loader({children="Loading…",page=false}:{children?:ReactNode;page?:boolean}){
 return <div className={`pz-loader${page?' pz-loader--page':''}`} role="status">
  <LoaderDots/>
  <span className="pz-loader__label">{children}</span>
 </div>;
}
export function LoaderDots(){
 return <span className="pz-loader__dots" aria-hidden="true">
  <span className="pz-loader__dot"/><span className="pz-loader__dot"/><span className="pz-loader__dot"/>
  <span className="pz-loader__shadow"/><span className="pz-loader__shadow"/><span className="pz-loader__shadow"/>
 </span>;
}
