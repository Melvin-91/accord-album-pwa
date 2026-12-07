import {planLinkedCover} from "./album-cover-linked.mjs";

// Compose the exact-link readers and the catalog cache. One short unit at a time;
// an explicit next run after a long provider pause never repeats completed rows.
const providerByHost = new Map([
  ["open.spotify.com","Spotify"],["tidal.com","TIDAL"],["play.qobuz.com","Qobuz"]
]);
function coverProvider(link) {
  try { return providerByHost.get(new URL(link).hostname); }
  catch { return undefined; }
}

export function createLinkedCoverBatch({cache,read,measure,current,pausedUntil,now=()=>Date.now()}) {
  const completed=new Map();
  let active=false;
  async function run(rows,{signal,onChange=()=>{}}) {
    if(active) return {status:"running",written:0};
    active=true;
    let written=0,until=0;
    const unavailable=new Set(), deferred=new Set();
    let missing=0;
    try {
      const counts=new Map();
      for(const row of rows)counts.set(row.id,(counts.get(row.id)??0)+1);
      const readers={spotify:read,tidal:read,qobuz:read};
      for(const row of rows) {
        signal.throwIfAborted();
        if(counts.get(row.id)!==1||completed.get(row.id)===row.revision)continue;
        const service=coverProvider(row.link);
        if(unavailable.has(service))continue;
        const pause=pausedUntil(row);
        if(Number.isFinite(pause)&&pause>now()){until=Math.max(until,pause);if(service)deferred.add(service);continue;}
        const expected=await cache.readCatalogReference(row.id);
        let candidate;
        try{
          candidate=await planLinkedCover(row,{readers,measure,current,signal});
        }catch(e){
          signal.throwIfAborted();
          const pauseAfterError=pausedUntil(row);
          if(Number.isFinite(pauseAfterError)&&pauseAfterError>now()){
            until=Math.max(until,pauseAfterError);if(service)deferred.add(service);continue;
          }
          // A structured failure must refer to the exact album endpoint.
          // An untyped error still stops that service; never guess from its message.
          if(e?.scope==="linked-album"&&(e.status===404||e.status===410)){
            missing++;
            continue;
          }
          if(service)unavailable.add(service);
          continue;
        }
        if(candidate.status!=="ready")continue;
        const applied=await cache.updateLinkedReference(row.id,candidate.image,expected,()=>{
          const live=current(row.id);
          return !signal.aborted&&live?.revision===row.revision&&live.link===row.link&&live.cover?.kind!=="personal";
        });
        if(!applied)continue;
        completed.set(row.id,row.revision);
        written++;
        onChange(candidate);
      }
      const details={
        ...(unavailable.size?{unavailable:[...unavailable]}:{}),
        ...(deferred.size?{deferred:[...deferred]}:{}),
        ...(missing?{missing}:{})
      };
      if(until>now())return {status:"paused",until,written,...details};
      return {status:unavailable.size||missing?"partial":"complete",written,...details};
    }finally{active=false;}
  }
  return {run};
}
