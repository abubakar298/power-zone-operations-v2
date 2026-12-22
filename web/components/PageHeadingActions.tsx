import {createPortal} from 'react-dom';
import type {ReactNode} from 'react';
/** Buttons shown at the top right, in front of the page heading. `slot` is the place the page heading keeps for them. */
export function PageHeadingActions({slot,children}:{slot?:HTMLElement|null;children:ReactNode}){
 return slot?createPortal(children,slot):null;
}
