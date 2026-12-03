// Shared favorites: explicit per-album decisions, including durable removals.
export const FAVORITES_KEY="album_favorites";
const validId=id=>typeof id==="string"&&id.length>0&&id.length<=250&&!/[\u0000-\u001f]/.test(id);
const validRevision=rev=>typeof rev==="string"&&/^[a-f0-9-]{36}$/.test(rev);
const sorted=rows=>[...rows].sort((a,b)=>a.id.localeCompare(b.id));
export function favoriteRecords(value){
 if(!Array.isArray(value)||value.length>20000)throw Error("Registro preferiti non valido.");
 const ids=new Set();
 for(const row of value){
  if(!row||!validId(row.id)||typeof row.wanted!=="boolean"||!validRevision(row.revision)||ids.has(row.id))throw Error("Registro preferiti non valido.");
  ids.add(row.id);
 }
 return sorted(value.map(({id,wanted,revision})=>({id,wanted,revision})));
}
export function readFavoriteDocument(value){
 if(!value||value.version!==1||value.format!=="accord-album-favorites")throw Error("Formato preferiti condivisi non supportato.");
 return favoriteRecords(value.records);
}
export const favoriteDocument=records=>({format:"accord-album-favorites",version:1,records:favoriteRecords(records)});
export function favoriteIds(value=[]){
 if(!Array.isArray(value)||value.length>20000||value.some(id=>!validId(id)))throw Error("Preferiti locali non validi.");
 return [...new Set(value)].sort((a,b)=>a.localeCompare(b));
}
function intents(value=[]){
 if(!Array.isArray(value)||value.length>20000)throw Error("Modifiche preferiti non valide.");
 const ids=new Set();
 for(const row of value){
  if(!row||!validId(row.id)||typeof row.wanted!=="boolean"||(row.base!==null&&!validRevision(row.base))||ids.has(row.id))throw Error("Modifiche preferiti non valide.");
  ids.add(row.id);
 }
 return value;
}
function merges(value=[]){
 if(!Array.isArray(value)||value.length>20000||value.some(row=>!row||!validId(row.to)||!Array.isArray(row.from)||row.from.some(id=>!validId(id)||id===row.to)))throw Error("Unioni preferiti non valide.");
 return value;
}
// Record explicit edits alongside local preferences in the same storage commit.
export function trackFavoriteEdits(before,next){
 const old=new Set(favoriteIds(before.preferences.favoriteIds)), current=new Set(favoriteIds(next.preferences.favoriteIds));
 const base=new Map(favoriteRecords(before.favoriteBase||[]).map(row=>[row.id,row]));
 const pending=new Map(intents(before.favoriteIntents).map(row=>[row.id,row]));
 for(const id of new Set([...old,...current]))if(old.has(id)!==current.has(id)){
  pending.set(id,{id,wanted:current.has(id),base:pending.get(id)?.base??base.get(id)?.revision??null});
 }
 return [...pending.values()];
}
export function reconcileFavorites({localIds=[],base,localIntents=[],mergeIntents=[],remoteRecords=[],activeIds=[],previousActiveIds=activeIds,deletedIds=[],revision=()=>crypto.randomUUID()}){
 const local=new Set(favoriteIds(localIds));
 const remote=new Map(favoriteRecords(remoteRecords).map(row=>[row.id,row]));
 const previous=new Map(favoriteRecords(base||[]).map(row=>[row.id,row]));
 const pending=new Map(intents(localIntents).map(row=>[row.id,row]));
 const active=new Set(favoriteIds(activeIds)),previousActive=new Set(favoriteIds(previousActiveIds)),deleted=new Set(favoriteIds(deletedIds));
 const next=new Map(remote);
 for(const id of previous.keys())if(!remote.has(id))throw Error("Registro preferiti condivisi incompleto. Ripristina l’archivio prima di sincronizzare.");
 // First migration is additive only for unknown IDs. A remote tombstone wins.
 // Older local clients may edit the local list without writing an intent.
 if(base===undefined){for(const id of local)if(!remote.has(id)&&!pending.has(id)&&active.has(id))pending.set(id,{id,wanted:true,base:null});}
 else for(const id of new Set([...local,...previous.keys()])){
  // The shared history can contain selected IDs that were not in the last synced library.
  // Their absence from local preferences is not an edit or a removal.
  const wasApplied=previousActive.has(id)&&previous.get(id)?.wanted===true;
  if(!pending.has(id)&&local.has(id)!==wasApplied)
   pending.set(id,{id,wanted:local.has(id),base:previous.get(id)?.revision??null});
 }
 const write=(id,wanted)=>{
  if(next.get(id)?.wanted===wanted)return;
  next.set(id,{id,wanted,revision:revision()});
 };
 // Move a remotely selected duplicate to the survivor unless the survivor
 // has an explicit removal or a newer incompatible decision.
 for(const {from,to} of merges(mergeIntents)){
  if(!active.has(to)||!from.some(id=>remote.get(id)?.wanted||local.has(id)||previous.get(id)?.wanted))continue;
  if(pending.get(to)?.wanted===false||next.get(to)?.wanted===false)continue;
  if(!pending.has(to))pending.set(to,{id:to,wanted:true,base:previous.get(to)?.revision??null});
 }
 for(const intent of pending.values()){
  const current=next.get(intent.id);
  if(intent.wanted&&!active.has(intent.id))continue;
  // Removal wins over a concurrent addition. Re-add is allowed after reading
  // the current tombstone; an old device cannot resurrect it.
  if(intent.wanted&&current?.wanted===false&&current.revision!==intent.base)continue;
  write(intent.id,intent.wanted);
 }
 for(const id of deleted)if(next.get(id)?.wanted===true||local.has(id)||previous.get(id)?.wanted)write(id,false);
 const records=favoriteRecords([...next.values()]);
 return {records,ids:favoriteIds(records.filter(row=>row.wanted&&active.has(row.id)).map(row=>row.id))};
}
export function favoritePending(state){
 if(state.favoriteBase===undefined||state.favoriteIntents?.length||state.favoriteMergeIntents?.length)return true;
 const ids=favoriteIds(state.preferences.favoriteIds);
 const active=new Set(state.albums.map(a=>a.id));
 return JSON.stringify(ids)!==JSON.stringify(favoriteIds(favoriteRecords(state.favoriteBase).filter(r=>r.wanted&&active.has(r.id)).map(r=>r.id)));
}
