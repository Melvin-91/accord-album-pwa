import {linkedCoverPrecheck,planLinkedCover} from "./album-cover-linked.mjs?v=2";
import {abortable} from "./service-requests.mjs?v=4";

// Compose the exact-link readers and the catalog cache. One short unit at a time;
// an explicit next run after a long provider pause never repeats completed rows.
const providerByHost = new Map([
  ["open.spotify.com","Spotify"],["tidal.com","TIDAL"],["play.qobuz.com","Qobuz"]
]);
function coverProvider(link) {
  try { return providerByHost.get(new URL(link).hostname); }
  catch { return undefined; }
}

// Bound current-cover inspection, not provider API concurrency. Preserve row
// identities and finishing order of the later catalog pass.
export async function prepareCoverRows(rows,{signal,prepare,onProgress=()=>{},inspectTimeout=18000}){
  let next=0,done=0;
  async function worker(){
    while(next<rows.length){
      signal.throwIfAborted();
      const row=rows[next++];
      const limited=AbortSignal.any([signal,AbortSignal.timeout(inspectTimeout)]);
      try{
        const cover=await abortable(prepare(row,limited),limited);
        signal.throwIfAborted();
        row.cover=cover;
      }catch(error){
        signal.throwIfAborted();
        // An unknown existing image is not permission to replace it.
        row.cover={kind:"unmeasured"};
      }
      onProgress(++done,rows.length);
    }
  }
  await Promise.all(Array.from({length:Math.min(4,rows.length)},worker));
}

export function createLinkedCoverBatch({cache,read,measure,current,pausedUntil,now=()=>Date.now()}) {
  const completed=new Map();
  let active=false;
  async function run(rows,{signal,onChange=()=>{},onResult=()=>{}}) {
    if(active) return {status:"running",written:0};
    active=true;
    let written=0,until=0;
    const unavailable=new Set(), deferred=new Set();
    const temporaryFailures=new Map();
    let missing=0,temporary=0;
    try {
      const counts=new Map();
      for(const row of rows)counts.set(row.id,(counts.get(row.id)??0)+1);
      const readers={spotify:read,tidal:read,qobuz:read};
      for(const row of rows) {
        signal.throwIfAborted();
        const report=(status,service,reason)=>onResult(row,{status,service,reason});
        if(counts.get(row.id)!==1){report("duplicate");continue;}
        if(completed.get(row.id)===row.revision){report("previous");continue;}
        const preliminary=linkedCoverPrecheck(row);
        if(preliminary){report(preliminary);continue;}
        const service=coverProvider(row.link);
        if(unavailable.has(service)){report("not_checked",service);continue;}
        const pause=pausedUntil(row);
        if(Number.isFinite(pause)&&pause>now()){until=Math.max(until,pause);if(service)deferred.add(service);report("deferred",service);continue;}
        const expected=await abortable(cache.readCatalogReference(row.id),signal);
        let candidate;
        try{
          candidate=await planLinkedCover(row,{readers,measure,current,signal});
        }catch(e){
          signal.throwIfAborted();
          const pauseAfterError=pausedUntil(row);
          if(Number.isFinite(pauseAfterError)&&pauseAfterError>now()){
            until=Math.max(until,pauseAfterError);if(service)deferred.add(service);report("deferred",service);continue;
          }
          // A structured failure must refer to the exact album endpoint.
          // An untyped error still stops that service; never guess from its message.
          if(e?.scope==="linked-album"&&(e.status===404||e.status===410)){
            missing++;
            report("edition_missing",service);
            continue;
          }
          if(service&&e?.scope==="linked-album"&&e.status>=500&&e.status<=599){
            // A single edition's server error is not proof the whole service is down.
            // Do not retry that row; stop on the second consecutive 5xx for that service.
            const failures=(temporaryFailures.get(service)??0)+1;
            temporaryFailures.set(service,failures);
            temporary++;
            if(failures>=2)unavailable.add(service);
            report("provider_failed",service,"temporarily_unavailable");
            continue;
          }
          if(service)unavailable.add(service);
          const scoped=["linked-album","catalog-profile"].includes(e?.scope);
          const reason=["session_missing","session_mismatch","renewal_rejected","renewal_unavailable"].includes(e?.coverReason)?e.coverReason:
            scoped&&e.status===401?"access":
            scoped&&e.status===403?"refused":
            e?.name==="TimeoutError"?"timeout":"unknown";
          report("provider_failed",service,reason);
          continue;
        }
        temporaryFailures.delete(service);
        if(candidate.status!=="ready"){report(candidate.status,service);continue;}
        const applied=await cache.updateLinkedReference(row.id,candidate.image,expected,()=>{
          const live=current(row.id);
          return !signal.aborted&&live?.revision===row.revision&&live.link===row.link&&live.cover?.kind!=="personal";
        },candidate.albumId);
        if(!applied){report("write_skipped",service);continue;}
        completed.set(row.id,row.revision);
        written++;
        report("updated",service);
        onChange({...candidate,albumId:row.id});
      }
      const details={
        ...(unavailable.size?{unavailable:[...unavailable]}:{}),
        ...(deferred.size?{deferred:[...deferred]}:{}),
        ...(missing?{missing}:{}),
        ...(temporary?{temporary}:{})
      };
      if(until>now())return {status:"paused",until,written,...details};
      return {status:unavailable.size||missing||temporary?"partial":"complete",written,...details};
    }finally{active=false;}
  }
  return {run};
}
