import {planLinkedCover} from "./album-cover-linked.mjs";

// Compose the exact-link readers and the catalog cache. One short unit at a time;
// an explicit next run after a long provider pause never repeats completed rows.
export function createLinkedCoverBatch({cache,read,measure,current,pausedUntil,now=()=>Date.now()}) {
  const completed=new Map();
  let active=false;
  async function run(rows,{signal,onChange=()=>{}}) {
    if(active) return {status:"running",written:0};
    active=true;
    let written=0,until=0;
    const unavailable=new Set();
    try {
      const counts=new Map();
      for(const row of rows)counts.set(row.id,(counts.get(row.id)??0)+1);
      const readers={spotify:read,tidal:read,qobuz:read};
      for(const row of rows) {
        signal.throwIfAborted();
        if(counts.get(row.id)!==1||completed.get(row.id)===row.revision)continue;
        const service=/^https:\/\/([^/]+)/.exec(row.link??"")?.[1]??"unknown";
        if(unavailable.has(service))continue;
        const pause=pausedUntil(row);
        if(Number.isFinite(pause)&&pause>now()){until=Math.max(until,pause);continue;}
        const expected=await cache.readCatalogReference(row.id);
        let candidate;
        try{
          candidate=await planLinkedCover(row,{readers,measure,current,signal});
        }catch(e){
          signal.throwIfAborted();
          const pauseAfterError=pausedUntil(row);
          if(Number.isFinite(pauseAfterError)&&pauseAfterError>now()){
            until=Math.max(until,pauseAfterError);continue;
          }
          unavailable.add(service);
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
      if(until>now())return {status:"paused",until,written};
      return {status:unavailable.size?"partial":"complete",written};
    }finally{active=false;}
  }
  return {run};
}
