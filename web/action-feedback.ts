// Every action must show that it is done, and pressing a button again must never make a duplicate
// (user request after a C&I quotation was saved several times, 1 December 2026).
// showActionDone shows the green message at the top right (WorkflowToast). web/workflow-feedback.ts already
// shows it after the portal's main actions; call this for a screen-specific message, e.g. with the saved number.
// Double clicks: web/api.ts never sends the same save twice at once, and the shared workflow form
// (department-workspace/parts.tsx Action) ignores a second press while saving.
export function showActionDone(message:string){
 if(typeof window!=='undefined'&&message)window.dispatchEvent(new CustomEvent('pz:workflow-completed',{detail:{message}}));
}
