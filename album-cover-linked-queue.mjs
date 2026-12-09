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

const recoverableCoverReasons=new Set(["timeout","temporarily_unavailable"]);

// An exact-edition miss on one catalog does not prove that the others completed.
export function keepCoverOutcome(previous,next) {
  const ranks={deferred:3,not_checked:2,provider_failed:2};
  if(!previous||["updated","personal","adequate","previous","changed","preserved","write_skipped"].includes(next.status))return next;
  return (ranks[previous.status]??0)>=(ranks[next.status]??0)?previous:next;
}

// Pick a bounded second pass, without repeating working editions or touching
// a catalog with an active cooldown or a terminal account failure.
export function coverRecoveryRows(rows,outcomes,{stopReasons,pausedUntil,now=()=>Date.now(),limit=12}) {
  const result=[];
  for(const row of rows){
    if(result.length>=limit)break;
    const outcome=outcomes.get(row.id);
    if(!outcome?.service||!["provider_failed","not_checked"].includes(outcome.status)
      ||!recoverableCoverReasons.has(outcome.reason))continue;
    const stop=stopReasons?.get(outcome.service);
    if(stop&&!recoverableCoverReasons.has(stop))continue;
    const edge=row.editions?.find(item=>coverProvider(item.link)===outcome.service);
    if(!edge||pausedUntil({...row,...edge})>now())continue;
    result.push({...row,...edge,attempts:[edge]});
  }
  return result;
}

export function createLinkedCoverBatch({cache,read,measure,current,pausedUntil,now=()=>Date.now()}) {
  const completed=new Map();
  let active=false;
  async function run(rows,{signal,onChange=()=>{},onResult=()=>{},onEditionFound=()=>{},onEditionMissing=()=>{},circuit}) {
    if(active) return {status:"running",written:0};
    active=true;
    let written=0,until=0;
    const unavailable=circuit?.unavailable??new Set(), deferred=new Set();
    const temporaryFailures=circuit?.temporaryFailures??new Map();
    const stopReasons=circuit?(circuit.stopReasons??=new Map()):new Map();
    let missing=0,temporary=0,failed=0;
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
        const edges=row.attempts??(row.editions?.length?row.editions:[row]);
        let last=null;
        const miss=(status,service,reason)=>{last=keepCoverOutcome(last,{status,service,reason});};
        for(const edge of edges){
          signal.throwIfAborted();
          const candidateRow={...row,link:edge.link,editionId:edge.editionId};
          const liveEdge=id=>{
            const live=current(id);
            if(!live||live.revision!==row.revision)return null;
            const selected=(live.editions?.length?live.editions:[live]).find(item=>item.link===edge.link&&item.editionId===edge.editionId);
            return selected?{...live,link:selected.link,editionId:selected.editionId}:null;
          };
          const service=coverProvider(edge.link);
          if(unavailable.has(service)){miss("not_checked",service,stopReasons.get(service));continue;}
          const pause=pausedUntil(candidateRow);
          if(Number.isFinite(pause)&&pause>now()){
            until=Math.max(until,pause);if(service)deferred.add(service);miss("deferred",service);continue;
          }
          const expected=await abortable(cache.readCatalogReference(row.id),signal);
          let candidate;
          try{
            candidate=await planLinkedCover(candidateRow,{readers,measure,current:liveEdge,signal});
          }catch(e){
            signal.throwIfAborted();
            const pauseAfterError=pausedUntil(candidateRow);
            if(Number.isFinite(pauseAfterError)&&pauseAfterError>now()){
              until=Math.max(until,pauseAfterError);if(service)deferred.add(service);miss("deferred",service);continue;
            }
            if(e?.scope==="linked-album"&&(e.status===404||e.status===410)){
              temporaryFailures.delete(service);
              if(liveEdge(row.id))onEditionMissing(candidateRow.editionId??row.id);
              miss("edition_missing",service);continue;
            }
            const exact=e?.scope==="linked-album",profile=e?.scope==="catalog-profile";
            // A refusal of a single edition is not evidence that the account
            // or the catalog is unavailable. The adapter still owns Retry-After.
            if(exact&&[400,403,422].includes(e.status)){
              temporaryFailures.delete(service);
              miss("provider_failed",service,"edition_refused");continue;
            }
            const reason=["session_missing","session_mismatch","renewal_rejected","renewal_unavailable"].includes(e?.coverReason)?e.coverReason:
              (exact||profile)&&e.status===401?"access":profile&&e.status===403?"refused":
              e?.name==="TimeoutError"?"timeout":(exact||profile)&&e.status>=500&&e.status<=599?"temporarily_unavailable":"unknown";
            if(service){
              const accountFailure=["session_missing","session_mismatch","renewal_rejected","access","refused"].includes(reason);
              const failures=(temporaryFailures.get(service)??0)+1;
              temporaryFailures.set(service,failures);
              // No repeat of this edition. Only the next distinct read gets
              // a chance after one transient or unclassified failure.
              if(accountFailure||failures>=2){
                unavailable.add(service);
                stopReasons.set(service,reason);
              }
            }
            miss("provider_failed",service,reason);continue;
          }
          temporaryFailures.delete(service);
          if(candidate.status==="changed"||candidate.status==="preserved"){last={status:candidate.status,service};break;}
          if(candidate.status!=="ready"){miss(candidate.status,service);continue;}
          onEditionFound(candidate.albumId);
          const applied=await cache.updateLinkedReference(row.id,candidate.image,expected,()=>{
            const live=liveEdge(row.id);
            return !signal.aborted&&!!live&&live.cover?.kind!=="personal";
          },candidate.albumId);
          if(!applied){last={status:"write_skipped",service};break;}
          completed.set(row.id,row.revision);
          written++;
          last={status:"updated",service};
          onChange({...candidate,albumId:row.id});
          break;
        }
        if(last?.status==="edition_missing")missing++;
        if(last?.status==="provider_failed"){
          failed++;
          if(last.reason==="temporarily_unavailable")temporary++;
        }
        if(last)report(last.status,last.service,last.reason);
      }
      const details={
        ...(unavailable.size?{unavailable:[...unavailable]}:{}),
        ...(deferred.size?{deferred:[...deferred]}:{}),
        ...(missing?{missing}:{}),
        ...(temporary?{temporary}:{})
      };
      if(until>now())return {status:"paused",until,written,...details};
      return {status:unavailable.size||missing||failed?"partial":"complete",written,...details};
    }finally{active=false;}
  }
  return {run};
}


// Optional pasted list for a report from an earlier version (which was not stored).
// Local exact matches only. Reprints with identical labels stay manual.
export function matchCoverTargetList(text, albums) {
  const clean=value=>String(value??"").normalize("NFKC").trim().replace(/\s+/gu," ").toLowerCase();
  const key=(a,b)=>JSON.stringify([clean(a),clean(b)]);
  const rows=String(text??"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(rows.length>100||String(text??"").length>25000)return {ids:[],unmatched:0,ambiguous:0,tooLong:true};
  const index=new Map(),ids=new Set(),seen=new Set();
  for(const a of albums){
    if(!a?.id||!a.artist||!a.name)continue;
    const k=key(a.artist,a.name),matches=index.get(k)??new Set();
    matches.add(a.id);index.set(k,matches);
  }
  let unmatched=0,ambiguous=0;
  for(const row of rows){
    const fields=row.split(/\s+[·—]\s+/u);
    if(fields.length!==2||fields.some(value=>!clean(value))){unmatched++;continue;}
    const k=key(...fields);
    if(seen.has(k))continue;
    seen.add(k);
    const matches=index.get(k);
    if(!matches)unmatched++;
    else if(matches.size!==1)ambiguous++;
    else ids.add([...matches][0]);
  }
  return {ids:[...ids],unmatched,ambiguous,tooLong:false};
}
