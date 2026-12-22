import {useBackStep} from '../navigation/useBackStep.js';

/** Shows nothing. The page's one Back button (top left) calls `onBack` first, so an opened record or step closes
 * before the page changes. No screen needs a "Back to …" button of its own.
 * `address`: the screen was opened under its own address, so Back already returns from it; `onBack` is then used
 * only when the address was opened directly and there is no earlier page. */
export function BackStep({onBack,disabled=false,address=false}:{onBack?:()=>unknown;disabled?:boolean;address?:boolean}){
 useBackStep(true,()=>disabled?undefined:onBack?.(),address);
 return null;
}
