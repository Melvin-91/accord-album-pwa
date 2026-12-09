import { setPhysicalRecordFormat } from "./physical-collection.mjs?v=2";
const owner = "Melvin-91";
const own = "accord-music-data";
const peer = "music-wishlist-monitor";
const filename = "accord-transfers.json";
const empty = () => ({version: 1, sent: [], received: []});
const identity = row => JSON.stringify([row.artist, row.album, row.format].map(s => s.normalize("NFKC").trim().toLowerCase()));
function valid(row) {
  return typeof row?.id === "string" && /^[a-f0-9-]{36}$/.test(row.id) &&
    [row.artist,row.album].every(s => typeof s === "string" && s.trim() && s.length <= 200 && !/[\u0000-\u001f]/.test(s)) && ["CD","Vinyl"].includes(row.format);
}
// Wishlist identity follows Scout Python NFKC + Unicode 15.1 full casefold + word tokens.
 // Keep original punctuation for names containing no word characters (e.g. !!!).
const WISH_FOLD={"µ":"μ","ß":"ss","ŉ":"ʼn","ſ":"s","ǰ":"ǰ","ͅ":"ι","ΐ":"ΐ","ΰ":"ΰ","ς":"σ","ϐ":"β","ϑ":"θ","ϕ":"φ","ϖ":"π","ϰ":"κ","ϱ":"ρ","ϵ":"ε","և":"եւ","ᲀ":"в","ᲁ":"д","ᲂ":"о","ᲃ":"с","ᲄ":"т","ᲅ":"т","ᲆ":"ъ","ᲇ":"ѣ","ᲈ":"ꙋ","ẖ":"ẖ","ẗ":"ẗ","ẘ":"ẘ","ẙ":"ẙ","ẚ":"aʾ","ẛ":"ṡ","ẞ":"ss","ὐ":"ὐ","ὒ":"ὒ","ὔ":"ὔ","ὖ":"ὖ","ᾀ":"ἀι","ᾁ":"ἁι","ᾂ":"ἂι","ᾃ":"ἃι","ᾄ":"ἄι","ᾅ":"ἅι","ᾆ":"ἆι","ᾇ":"ἇι","ᾈ":"ἀι","ᾉ":"ἁι","ᾊ":"ἂι","ᾋ":"ἃι","ᾌ":"ἄι","ᾍ":"ἅι","ᾎ":"ἆι","ᾏ":"ἇι","ᾐ":"ἠι","ᾑ":"ἡι","ᾒ":"ἢι","ᾓ":"ἣι","ᾔ":"ἤι","ᾕ":"ἥι","ᾖ":"ἦι","ᾗ":"ἧι","ᾘ":"ἠι","ᾙ":"ἡι","ᾚ":"ἢι","ᾛ":"ἣι","ᾜ":"ἤι","ᾝ":"ἥι","ᾞ":"ἦι","ᾟ":"ἧι","ᾠ":"ὠι","ᾡ":"ὡι","ᾢ":"ὢι","ᾣ":"ὣι","ᾤ":"ὤι","ᾥ":"ὥι","ᾦ":"ὦι","ᾧ":"ὧι","ᾨ":"ὠι","ᾩ":"ὡι","ᾪ":"ὢι","ᾫ":"ὣι","ᾬ":"ὤι","ᾭ":"ὥι","ᾮ":"ὦι","ᾯ":"ὧι","ᾲ":"ὰι","ᾳ":"αι","ᾴ":"άι","ᾶ":"ᾶ","ᾷ":"ᾶι","ᾼ":"αι","ι":"ι","ῂ":"ὴι","ῃ":"ηι","ῄ":"ήι","ῆ":"ῆ","ῇ":"ῆι","ῌ":"ηι","ῒ":"ῒ","ΐ":"ΐ","ῖ":"ῖ","ῗ":"ῗ","ῢ":"ῢ","ΰ":"ΰ","ῤ":"ῤ","ῦ":"ῦ","ῧ":"ῧ","ῲ":"ὼι","ῳ":"ωι","ῴ":"ώι","ῶ":"ῶ","ῷ":"ῶι","ῼ":"ωι","ﬀ":"ff","ﬁ":"fi","ﬂ":"fl","ﬃ":"ffi","ﬄ":"ffl","ﬅ":"st","ﬆ":"st","ﬓ":"մն","ﬔ":"մե","ﬕ":"մի","ﬖ":"վն","ﬗ":"մխ"};
export function wishText(value){
 const normalized=String(value??"").normalize("NFKC");
 const folded=Array.from(normalized,c=>{
  const cp=c.codePointAt(0);
  if(cp>=0x13a0&&cp<=0x13f5)return c;
  if(cp>=0x13f8&&cp<=0x13fd)return String.fromCodePoint(cp-8);
  if(cp>=0xab70&&cp<=0xabbf)return String.fromCodePoint(cp-0x97d0);
  return WISH_FOLD[c]??c.toLowerCase();
 }).join("");
 const trimPython=s=>s.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu,"");
 return folded.replace(/[^\p{L}\p{N}_]+/gu," ").trim()||"\u0000"+trimPython(folded);
}
export function wishIdentity(row){return JSON.stringify([row.artist,row.album,row.format].map(wishText))}
// Additive v1 mailbox extension: decisions survive receipt pruning.
export function wishHeads(box){
 const rows=box.wish_heads===undefined?[]:box.wish_heads;
 if(!Array.isArray(rows)||rows.length>10000||!rows.every(r=>valid(r)&&typeof r.wanted==="boolean")||new Set(rows.map(wishIdentity)).size!==rows.length)throw Error("Registro desideri non valido.");
 return rows;
}
function wishBase(row){
 const b=row.wish_base;
 if(b===undefined)return {album:[],scout:[],observed:null};
 if(!b||!["album","scout"].every(k=>Array.isArray(b[k])&&b[k].length<=16&&b[k].every(id=>typeof id==="string"&&/^[a-f0-9-]{36}$/.test(id)))||!(b.observed===null||typeof b.observed==="boolean"))throw Error("Revisione desideri non valida.");
 return b;
}
export function wishObservation(artist,album,format,snapshot){
 const key=wishIdentity({artist,album,format}),same=r=>wishIdentity(r)===key;
 const ids=rows=>[...new Set((rows||[]).filter(same).map(r=>r.id))].slice(-16);
 const pending=ids(snapshot?.pending);
 return {album:[...new Set([...ids(snapshot?.albumHeads),...pending])].slice(-16),scout:[...new Set([...ids(snapshot?.scoutHeads),...pending])].slice(-16),observed:snapshot?!!snapshot.rows.some(same):null};
}
export function reconcileWishHead(box,row){
 const heads=wishHeads(box),key=wishIdentity(row),stored=heads.find(r=>wishIdentity(r)===key),prior=stored||box.sent.find(r=>wishIdentity(r)===key&&typeof r.wanted==="boolean");
 const base=wishBase(row);
 if(stored?.id===row.id)return "already";
 if(prior?.id!==row.id&&row.wanted&&prior?.wanted===false&&!base.album.includes(prior.id))return "conflict";
 box.wish_heads=[...heads.filter(r=>wishIdentity(r)!==key),{id:row.id,artist:row.artist,album:row.album,format:row.format,wanted:row.wanted}];
 if(box.wish_heads.length>10000)throw Error("Registro desideri pieno.");
 return "accepted";
}
// Keep legacy desired decisions before any receipt pruning, including the
// manual physical-transfer path. Never silently forward a stale legacy add.
export function adoptLegacyWishRows(box,received){
 const ack=new Set(received);
 for(const old of box.sent.filter(x=>typeof x.wanted==="boolean")){
  const prior=wishHeads(box).find(r=>wishIdentity(r)===wishIdentity(old));
  if(prior?.id===old.id)continue;
  const decision=reconcileWishHead(box,old);
  if(decision==="conflict"){
   box.wish_heads=wishHeads(box).map(r=>r.id===prior.id?{...r,rejected:old.id}:r);
   box.sent=box.sent.filter(x=>x.id!==old.id);
   if(!ack.has(prior.id)&&!box.sent.some(r=>r.id===prior.id)){
    const {id,artist,album,format,wanted}=prior;
    box.sent.push({id,artist,album,format,wanted});
   }
  }
 }
 box.sent=box.sent.filter(x=>!ack.has(x.id));
}
export function albumGitHubAuthError() {
  const error = new Error("Accesso GitHub non valido. Aggiorna il token in Impostazioni → Sincronizzazione.");
  error.name = "AccordGitHubUnauthorized";
  return error;
}
async function request(repo, suffix, options = {}) {
  const token = localStorage.getItem("accord-album-token");
  if (!token || localStorage.getItem("accord-album-owner")?.toLowerCase() !== owner.toLowerCase())
    throw Error("Configura in Album l’account GitHub della suite per usare i trasferimenti.");
  const response = await fetch("https://api.github.com/repos/" + owner + "/" + repo + suffix, {
    ...options, redirect:"error", cache:"no-store", headers:{Authorization:"Bearer " + token, Accept:"application/vnd.github+json","Content-Type":"application/json"}
  });
  if (response.status === 401) throw albumGitHubAuthError();
  return response;
}
async function read(repo, ref="main") {
  const meta = await request(repo,"");
  if (!meta.ok || (await meta.json()).private !== true) throw Error("Verifica che il token di Album possa leggere il repository privato " + repo + ".");
  const res = await request(repo,"/contents/" + filename + "?ref="+encodeURIComponent(ref));
  if (res.status === 404 && repo === own) return {box:empty()};
  if (!res.ok) throw Error("Coda " + repo + " non disponibile (HTTP " + res.status + ").");
  const file = await res.json();
  const bytes = Uint8Array.from(atob(file.content), c => c.charCodeAt(0));
  const box = JSON.parse(new TextDecoder().decode(bytes));
  if (box.version !== 1 || !Array.isArray(box.sent) || !box.sent.every(valid) || !Array.isArray(box.received)) throw Error("Formato della coda non riconosciuto.");
  wishHeads(box);return {box,sha:file.sha};
}
async function update(change, canWrite = () => true) {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!canWrite()) return false;
    const {box,sha} = await read(own);
    if (!canWrite()) return false;
    if (!change(box)) return true;
    const raw = new TextEncoder().encode(JSON.stringify(box));
    if (raw.length > 650000) throw Error("Archivio trasferimenti pieno.");
    const content = btoa(Array.from(raw, b => String.fromCharCode(b)).join(""));
    if (!canWrite()) return false;
    const res = await request(own,"/contents/" + filename,{method:"PUT",body:JSON.stringify({message:"Aggiorna trasferimenti Accord",branch:"main",content,sha})});
    if (res.ok) return true;
    if (res.status !== 409 && !(res.status === 422 && !sha)) throw Error("Salvataggio coda non riuscito (HTTP " + res.status + "). Verifica la scrittura su accord-music-data.");
  }
  throw Error("Coda modificata contemporaneamente. Riprova.");
}
export async function sendTransfer(artist,album,format) {
  const row = {id:crypto.randomUUID(),artist,album,format};
  if (!valid(row)) throw Error("Artista, titolo o formato non validi.");
  const {box:remote} = await read(peer);
  await update(box => {
    const before=JSON.stringify(box);
    adoptLegacyWishRows(box,remote.received);
    if (!box.sent.some(x => typeof x.wanted!=="boolean" && identity(x) === identity(row))) box.sent.push(row);
    return JSON.stringify(box)!==before;
  });
}
export async function pendingTransfers() {
  const [local,remote] = await Promise.all([read(own),read(peer)]);
  return remote.box.sent.filter(x => !local.box.received.includes(x.id)).map(row => row.cancelled === true
    ? {...row, confirmedPurchase: Array.isArray(row.purchase_ids) && row.purchase_ids.some(id => typeof id === "string" && local.box.received.includes(id))}
    : row);
}
export async function acknowledgeTransfers(rows) {
  await update(box => {
    const ids = rows.map(x => x.id).filter(id => !box.received.includes(id));
    box.received.push(...ids);
    return ids.length > 0;
  });
}

const OUTBOX="accord-suite:desired-outbox";
function outbox(){const rows=JSON.parse(localStorage.getItem(OUTBOX)||"[]");if(!Array.isArray(rows)||!rows.every(row=>valid(row)&&typeof row.wanted==="boolean")||new Set(rows.map(wishIdentity)).size!==rows.length)throw Error("Coda locale desideri non valida o ambigua.");return rows}
export function localWishIntents(){return outbox()}
// One origin, including standalone PWA tabs. Lock only local mutations;
 // a separate non-waiting flush lock serializes network writers across tabs.
export function withWishLock(name,task,{ifAvailable=false,locks=globalThis.navigator?.locks}={}){
 if(!locks){
  if(typeof window!=="undefined")throw Error("Sincronizzazione non disponibile in questo browser. Le modifiche in attesa restano salvate.");
  return Promise.resolve().then(task); // non-browser unit tests; not a browser fallback
 }
 return locks.request("accord-suite:"+name,{mode:"exclusive",...(ifAvailable?{ifAvailable:true}:{})},lock=>lock?task():false);
}
export async function queueWishIntent(artist,album,format,wanted,validate=()=>{},observation){
 const row={id:crypto.randomUUID(),artist,album,format,wanted};if(!valid(row)||typeof wanted!=="boolean")throw Error("Supporto non valido.");
 return withWishLock("wish-outbox",()=>{
  validate();const all=outbox(),old=all.find(x=>wishIdentity(x)===wishIdentity(row));
  if(observation!==undefined){
   const b=wishBase({wish_base:observation});
   const prior=old&&!old.conflict?[old.id]:[];
   row.wish_base={album:[...new Set([...b.album,...prior])].slice(-16),scout:[...new Set([...b.scout,...prior])].slice(-16),observed:b.observed};
  }
  const rows=all.filter(x=>wishIdentity(x)!==wishIdentity(row));rows.push(row);localStorage.setItem(OUTBOX,JSON.stringify(rows));return row;
 });
}
let flushing=false;
export async function flushWishIntents(canStart = () => true){
 if(flushing||!canStart())return false;flushing=true;
 try{return await withWishLock("wish-flush",async()=>{
  if(!canStart())return false;
  const rows=outbox().filter(r=>!r.conflict);if(!rows.length)return true;
  const token=localStorage.getItem("accord-album-token"),ownerAtStart=localStorage.getItem("accord-album-owner");
  const sameConnection=()=>localStorage.getItem("accord-album-token")===token&&localStorage.getItem("accord-album-owner")===ownerAtStart;
  const canWrite=()=>sameConnection()&&canStart();
  const {box:remote}=await read(peer);
  let sent=new Set(),conflicts=new Set();
  const completed=await update(box=>{
   const live=new Set(outbox().map(x=>x.id));
   const current=rows.filter(x=>live.has(x.id));
   sent=new Set(current.map(x=>x.id));conflicts=new Set();
   if(!current.length)return false;
   const before=JSON.stringify(box);
   adoptLegacyWishRows(box,remote.received);
   for(const row of current){
    if(remote.received.includes(row.id)||box.sent.some(x=>x.id===row.id))continue;
    const decision=reconcileWishHead(box,row);
    if(decision==="conflict"){conflicts.add(row.id);continue;}
    if(decision==="already")continue;
    box.sent=box.sent.filter(x=>wishIdentity(x)!==wishIdentity(row)||typeof x.wanted!=="boolean");
    box.sent.push(row);
   }
   return JSON.stringify(box)!==before;
  },canWrite);
  if(!completed||!sameConnection())return false;
  // A committed write must be reconciled even if the UI became busy while it was in flight.
  // Remove only confirmed snapshot IDs, never a newer choice queued during the request.
  return withWishLock("wish-outbox",()=>{
   if(!sameConnection())return false;
   localStorage.setItem(OUTBOX,JSON.stringify(outbox().flatMap(x=>conflicts.has(x.id)?[{...x,conflict:true}]:sent.has(x.id)?[]:[x])));
   return true;
  });
 },{ifAvailable:true})}finally{flushing=false}
}
export async function readScoutWishlist(){
 // Pin both Scout files to the same commit, rather than combining two revisions.
 const revisionResponse=await request(peer,"/git/ref/heads/main");
 if(!revisionResponse.ok)throw Error("Revisione Scout non disponibile.");
 const ref=(await revisionResponse.json()).object?.sha;
 if(typeof ref!=="string"||!/^[a-f0-9]{40}$/.test(ref))throw Error("Revisione Scout non valida.");
 const [local,remote]=await Promise.all([read(own),read(peer,ref)]);
 const response=await request(peer,"/contents/wishlist.json?ref="+ref);
 if(!response.ok)throw Error("Wishlist Scout non raggiungibile (HTTP "+response.status+").");
 const file=await response.json(),rows=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content),c=>c.charCodeAt(0))));
 if(!Array.isArray(rows)||rows.length>1000||!rows.every(x=>typeof x.artist==="string"&&typeof x.album==="string"&&["CD","Vinyl"].includes(x.format)))throw Error("Wishlist Scout non valida.");
 return {rows,pending:local.box.sent.filter(x=>!remote.box.received.includes(x.id)&&typeof x.wanted==="boolean"),albumHeads:wishHeads(local.box),scoutHeads:wishHeads(remote.box),checkedAt:Date.now()};
}


/* The private library transaction records both ownership and applied Scout events.
   A mailbox receipt alone never proves that Scout created ownership. */
export const SCOUT_ORIGIN_KEY = "scout_purchase_origin";
const normalized = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const normalizedAlbum = (artist,title) => JSON.stringify([normalized(artist),normalized(title)]);
export const scoutSupportKey = (artist,title,format) => JSON.stringify([normalized(artist),normalized(title),format.toLowerCase()==="cd"?"CD":"Vinyl"]);
const isId = id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id);
const formats = [["cd","CD"],["vinyl","Vinyl"]];
export function physicalTouchKeys(before,after) {
  const owned = rows => {
    const counts=new Map();
    for(const row of rows)for(const [field,format] of formats)if(row[field]){
      const key=scoutSupportKey(row.artist,row.title,format);
      counts.set(key,(counts.get(key)||0)+1);
    }
    return counts;
  };
  const a=owned(before), b=owned(after);
  return [...new Set([...a.keys(),...b.keys()])].filter(key=>a.get(key)!==b.get(key));
}
function validateOrigins(value) {
  if (!value || value.version!==1 || !Array.isArray(value.records) || value.records.length>20000 ||
      typeof value.guard!=="string" || !/^[a-f0-9]{64}$/.test(value.guard)) throw Error("Provenienza acquisti Scout non leggibile.");
  const ids=new Set();
  for (const record of value.records) {
    if (!record || !isId(record.id) || ids.has(record.id) || typeof record.key!=="string" || record.key.length>1600 ||
        !["added","preexisting","unknown","resolved"].includes(record.origin)) throw Error("Registro acquisti Scout non valido.");
    ids.add(record.id);
  }
  return value.records;
}
async function originGuard(document, records) {
  const value={...document,extensions:{...document.extensions,[SCOUT_ORIGIN_KEY]:{version:1,records}}};
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(b=>b.toString(16).padStart(2,"0")).join("");
}
export async function readScoutOrigins(document) {
  const value=document.extensions?.[SCOUT_ORIGIN_KEY];
  if (value===undefined) return {records:[],trusted:true};
  const records=validateOrigins(value);
  return {records,trusted:value.guard===await originGuard(document,records)};
}
export async function sealScoutOrigins(document, records) {
  const guard=await originGuard(document,records);
  document.extensions={...document.extensions,[SCOUT_ORIGIN_KEY]:{version:1,records,guard}};
  return document;
}
export function reconcileScoutTransfers({physical,albums,origins=[],trusted=true,touched=[],rows=[]}) {
  let next=physical;
  const touchedSet=new Set(touched);
  const records=origins.map(record=>record.origin==="added"&&(!trusted||touchedSet.has(record.key))?{...record,origin:"unknown"}:record);
  const byId=new Map(records.map(record=>[record.id,record]));
  const confirmed=[];
  const remember=(row,key,origin)=>{
    if(records.length>=20000)throw Error("Registro provenienza acquisti Scout pieno.");
    const record={id:row.id,key,origin};records.push(record);byId.set(row.id,record);confirmed.push(row);
  };
  const invalidateAdded=key=>{
    for(let i=0;i<records.length;i++)if(records[i].key===key&&records[i].origin==="added"){
      records[i]={...records[i],origin:"unknown"};byId.set(records[i].id,records[i]);
    }
  };
  for(const row of rows){
    if(!valid(row)||(!row.automatic&&row.cancelled!==true))continue;
    const key=scoutSupportKey(row.artist,row.album,row.format);
    const prior=byId.get(row.id);
    if(prior){if(prior.key===key&&(row.cancelled===true)===(prior.origin==="resolved"))confirmed.push(row);continue;}
    const match=entry=>normalizedAlbum(entry.artist,entry.title)===normalizedAlbum(row.artist,row.album);
    const cards=albums.filter(album=>normalizedAlbum(album.artist,album.name)===normalizedAlbum(row.artist,row.album));
    const entries=next.filter(match);
    const field=row.format==="CD"?"cd":"vinyl";
    const owned=entries.some(entry=>entry[field]);
    if(row.cancelled===true){
      if(row.decision==="keep"){invalidateAdded(key);remember(row,key,"resolved");continue;}
      if(entries.length>1||cards.length>1)continue;
      if(!owned){invalidateAdded(key);remember(row,key,"resolved");continue;}
      const ids=Array.isArray(row.purchase_ids)?[...new Set(row.purchase_ids)]:[];
      const claims=ids.map(id=>byId.get(id));
      const known=ids.length>0&&claims.every(claim=>claim&&claim.key===key&&claim.origin!=="resolved");
      if(claims.some(claim=>claim?.key===key&&claim.origin==="preexisting")&&row.decision!=="remove"){invalidateAdded(key);remember(row,key,"resolved");continue;}
      if(row.decision!=="remove"&&!(known&&claims.length===1&&claims[0].origin==="added"))continue;
      const [entry]=entries;
      next=setPhysicalRecordFormat(next,entry.artist,entry.title,field,false);
      invalidateAdded(key);
      remember(row,key,"resolved");
    }else{
      if(cards.length!==1||entries.length>1)continue;
      const [card]=cards;
      const target=entries[0]||{artist:card.artist,title:card.name};
      if(!owned)next=setPhysicalRecordFormat(next,target.artist,target.title,field,true);
      // A new ID for an already present copy is deliberately protected.
      invalidateAdded(key);
      remember(row,key,owned?"preexisting":"added");
    }
  }
  return {physical:next,records,confirmed};
}
