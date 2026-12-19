import {useEffect,useRef,useState} from 'react';
import {api,request,type MediaTokenRequest} from './api.js';

type CachedGrant = { token: string; expiresAt: number };
const sharedGrants = new Map<string, CachedGrant>();
const sharedPending = new Map<string, Promise<CachedGrant>>();

function grantCacheKey(authorization: MediaTokenRequest, generation: number): string | null {
  if (!authorization.authorizationId) return null;
  return `${authorization.authorizationId}:${generation}`;
}

function fetchSharedGrant(authorization: MediaTokenRequest, generation: number, signal: AbortSignal): Promise<CachedGrant> {
  const key = grantCacheKey(authorization, generation);
  if (!key) return api.mediaToken(authorization, signal);
  const cached = sharedGrants.get(key);
  if (cached && cached.expiresAt - Date.now() > 30_000) {
    return Promise.resolve(cached);
  }
  let pending = sharedPending.get(key);
  if (!pending) {
    // Do not bind the shared in-flight request to a single tile's AbortSignal so other
    // sprite tiles sharing the same sheet can still receive the resolved token.
    pending = api.mediaToken(authorization).then((grant) => {
      sharedPending.delete(key);
      if (sharedGrants.size > 512) {
        const now = Date.now();
        for (const [k, v] of sharedGrants) {
          if (v.expiresAt <= now) sharedGrants.delete(k);
        }
        if (sharedGrants.size > 512) sharedGrants.clear();
      }
      sharedGrants.set(key, grant);
      return grant;
    }, (err) => {
      sharedPending.delete(key);
      throw err;
    });
    sharedPending.set(key, pending);
  }
  return new Promise<CachedGrant>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (grant) => { signal.removeEventListener('abort', onAbort); resolve(grant); },
      (err) => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

/** Renew against the server-owned resource identity; URLs never come from the player. */
export function useMediaGrant(authorization:MediaTokenRequest|undefined|null,generation:number,onChange?:()=>void){
  const [token,setToken]=useState<string>(),[error,setError]=useState<string>();
  const changing=useRef(onChange);changing.current=onChange;
  const authId=authorization?.authorizationId,source=authorization?.source,resourceKey=authorization?.resourceKey;
  useEffect(()=>{const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;setToken(undefined);setError(undefined);
    const cacheKey=authorization?grantCacheKey(authorization,generation):null;
    const accept=(grant:{token:string;expiresAt:number})=>{if(controller.signal.aborted)return;if(cacheKey)sharedGrants.set(cacheKey,grant);setToken(grant.token);timer=setTimeout(()=>{void request<{token:string;expiresAt:number;changed:boolean}>('/api/v1/media/'+encodeURIComponent(grant.token)+'/renew',{method:'POST',body:'{}',signal:controller.signal}).then(next=>{if(controller.signal.aborted)return;if(next.changed)changing.current?.();accept(next);}).catch(fail);},Math.max(1000,grant.expiresAt-Date.now()-15000));};
    const fail=(reason:unknown)=>{if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:String(reason));};
    if(authorization)void fetchSharedGrant(authorization,generation,controller.signal).then(accept).catch(fail);
    return()=>{controller.abort();if(timer)clearTimeout(timer);};
  },[authId,source,resourceKey,generation]);
  return {token,error};
}
