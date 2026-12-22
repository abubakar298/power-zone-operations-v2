import {workflowFeedback} from './workflow-feedback.js';
import {departmentViewHeaders} from './department-view.js';
export interface User {
  id: string;
  email: string;
  displayName: string;
  restrictedCostAccess?: boolean;
  supportAccess?: boolean;
  role:
    | "Admin"
    | "Management"
    | "Employee"
    | "Coordinator"
    | "Operations"
    | "Inventory"
    | "Accounts"
    | "Design"
    | "IT Support";
}
export interface Session {
  user: User;
  csrfToken: string;
  expiresAt: string;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
// Real activity: a click, key press, scroll or touch in the last 10 seconds (Moaz, 24 Oct 2026). Requests made
// without one (timers, background refreshes) are marked, so the server does not log them as user views.
let lastInput = Date.now();
if (typeof window !== "undefined")
  for (const name of ["pointerdown", "keydown", "wheel", "touchstart"])
    window.addEventListener(name, () => { lastInput = Date.now(); }, { capture: true, passive: true });
const background = () => Date.now() - lastInput > 10_000;

let principalId:string|undefined;
export function resetApiPrincipal(){principalId=undefined;}
function accountChanged(){resetApiPrincipal();if(typeof window!=="undefined")window.dispatchEvent(new Event('pz:account-changed'));}
// Double-click guard for every save: while a POST is on its way, the same POST (same address and same
// content) is not sent again; the second click gets the first one's answer. A later click, after the
// first has finished, is sent normally.
const inFlight = new Map<string, Promise<unknown>>();
export function api<T>(
  path: string,
  options?: { body: unknown; csrf?: string },
): Promise<T> {
  if (!options) return send<T>(path);
  let key: string;
  try { key = path + "\n" + JSON.stringify(options.body); } catch { return send<T>(path, options); }
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;
  const request = send<T>(path, options).finally(() => { inFlight.delete(key); });
  inFlight.set(key, request);
  return request;
}
/** How long a request may take. A phone photo on slow mobile data needs longer than 30 seconds just to
 * leave the phone, so a large upload also gets the time to send it at 40 KB a second, up to the
 * server's own 5-minute limit. Ordinary requests keep the 30 seconds. */
export function requestTimeLimit(bodyLength: number) {
  return bodyLength <= 256 * 1024 ? 30_000 : Math.min(300_000, 30_000 + Math.ceil(bodyLength / 40));
}
async function send<T>(
  path: string,
  options?: { body: unknown; csrf?: string },
): Promise<T> {
  let response: Response;
  const controller = new AbortController();
  const body = options ? JSON.stringify(options.body) : undefined;
  const timeout = setTimeout(() => controller.abort(), requestTimeLimit(body?.length ?? 0));
  try {
    response = await fetch(`/api${path}`, {
      method: options ? "POST" : "GET",
      signal: controller.signal,
      credentials: "same-origin",
      cache: "no-store",
      headers: {...(principalId?{"X-PZ-Session-User":principalId}:{}),...departmentViewHeaders(path),...(background() ? { "X-PZ-Background": "1" } : {}),...(options
        ? {
            "Content-Type": "application/json",
            ...(options.csrf ? { "X-CSRF-Token": options.csrf } : {}),
          }
        : {})},
      ...(body === undefined ? {} : { body }),
    });
  } catch {
    clearTimeout(timeout);
    throw new ApiError(
      0,
      controller.signal.aborted
        ? "The request took too long. Refresh to check whether it completed before trying again."
        : "Unable to connect. Check your connection and try again.",
    );
  }
  try {
    if (response.status === 204) { if(options)workflowFeedback(path,options.body); return undefined as T; }
    let reply: { message?: string; requestId?: string; code?:string; user?:User };
    try {
      reply = await response.json();
    } catch {
      if (controller.signal.aborted)
        throw new ApiError(
          0,
          "The request took too long. Refresh to check whether it completed before trying again.",
        );
      throw new ApiError(
        response.status,
        "The server returned an unexpected response. Please refresh and try again.",
      );
    }
    // An ended session (signed out or past its 12-hour limit) takes the app back to the sign-in page, which says why.
    if (response.status === 401 && path !== "/auth/login" && typeof window !== "undefined")
      window.dispatchEvent(new CustomEvent("pz:session-ended", { detail: reply.message ?? "" }));
    if(response.status===409&&reply.code==='SESSION_CHANGED')accountChanged();
    if(response.ok&&['/auth/session','/auth/login'].includes(path)&&reply.user){
      if(path==='/auth/session'&&principalId&&principalId!==reply.user.id){accountChanged();throw new ApiError(409,'The signed-in account changed. Reloading its workspace.');}
      principalId=reply.user.id;
    }
    if (!response.ok)
      throw new ApiError(
        response.status,
        `${reply.message ?? "The request could not be completed."}${reply.requestId ? ` Reference: ${reply.requestId}` : ""}`,
      );
    if(options)workflowFeedback(path,options.body);
    return reply as T;
  } finally {
    clearTimeout(timeout);
  }
}
