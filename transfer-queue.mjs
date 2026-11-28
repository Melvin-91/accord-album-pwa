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
async function request(repo, suffix, options = {}) {
  const token = localStorage.getItem("accord-album-token");
  if (!token || localStorage.getItem("accord-album-owner")?.toLowerCase() !== owner.toLowerCase())
    throw Error("Configura in Album l’account GitHub della suite per usare i trasferimenti.");
  return fetch("https://api.github.com/repos/" + owner + "/" + repo + suffix, {
    ...options, redirect:"error", cache:"no-store", headers:{Authorization:"Bearer " + token, Accept:"application/vnd.github+json","Content-Type":"application/json"}
  });
}
async function read(repo) {
  const meta = await request(repo,"");
  if (!meta.ok || (await meta.json()).private !== true) throw Error("Verifica che il token di Album possa leggere il repository privato " + repo + ".");
  const res = await request(repo,"/contents/" + filename + "?ref=main");
  if (res.status === 404 && repo === own) return {box:empty()};
  if (!res.ok) throw Error("Coda " + repo + " non disponibile (HTTP " + res.status + ").");
  const file = await res.json();
  const bytes = Uint8Array.from(atob(file.content), c => c.charCodeAt(0));
  const box = JSON.parse(new TextDecoder().decode(bytes));
  if (box.version !== 1 || !Array.isArray(box.sent) || !box.sent.every(valid) || !Array.isArray(box.received)) throw Error("Formato della coda non riconosciuto.");
  return {box,sha:file.sha};
}
async function update(change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const {box,sha} = await read(own);
    if (!change(box)) return;
    const raw = new TextEncoder().encode(JSON.stringify(box));
    if (raw.length > 650000) throw Error("Archivio trasferimenti pieno.");
    const content = btoa(Array.from(raw, b => String.fromCharCode(b)).join(""));
    const res = await request(own,"/contents/" + filename,{method:"PUT",body:JSON.stringify({message:"Aggiorna trasferimenti Accord",branch:"main",content,sha})});
    if (res.ok) return;
    if (res.status !== 409 && !(res.status === 422 && !sha)) throw Error("Salvataggio coda non riuscito (HTTP " + res.status + "). Verifica la scrittura su accord-music-data.");
  }
  throw Error("Coda modificata contemporaneamente. Riprova.");
}
export async function sendTransfer(artist,album,format) {
  const row = {id:crypto.randomUUID(),artist,album,format};
  if (!valid(row)) throw Error("Artista, titolo o formato non validi.");
  const {box:remote} = await read(peer);
  await update(box => {
    box.sent = box.sent.filter(x => !remote.received.includes(x.id));
    if (box.sent.some(x => identity(x) === identity(row))) return false;
    box.sent.push(row);
    return true;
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
function outbox(){const rows=JSON.parse(localStorage.getItem(OUTBOX)||"[]");if(!Array.isArray(rows)||!rows.every(row=>valid(row)&&typeof row.wanted==="boolean"))throw Error("Coda locale desideri non valida.");return rows}
export function localWishIntents(){return outbox()}
export function queueWishIntent(artist,album,format,wanted){
 const row={id:crypto.randomUUID(),artist,album,format,wanted};if(!valid(row)||typeof wanted!=="boolean")throw Error("Supporto non valido.");
 const rows=outbox().filter(x=>identity(x)!==identity(row));rows.push(row);localStorage.setItem(OUTBOX,JSON.stringify(rows));return row;
}
let flushing=false;
export async function flushWishIntents(){
 if(flushing)return;flushing=true;
 try{
  const rows=outbox();if(!rows.length)return;
  const {box:remote}=await read(peer);
  await update(box=>{
   box.sent=box.sent.filter(x=>!remote.received.includes(x.id));
   for(const row of rows){
    if(remote.received.includes(row.id)||box.sent.some(x=>x.id===row.id))continue;
    box.sent=box.sent.filter(x=>identity(x)!==identity(row));
    box.sent.push(row);
   }
   return true;
  });
  const sent=new Set(rows.map(x=>x.id));localStorage.setItem(OUTBOX,JSON.stringify(outbox().filter(x=>!sent.has(x.id))));
 }finally{flushing=false}
}
export async function readScoutWishlist(){
 const [local,remote]=await Promise.all([read(own),read(peer)]);
 const response=await request(peer,"/contents/wishlist.json?ref=main");
 if(!response.ok)throw Error("Wishlist Scout non raggiungibile (HTTP "+response.status+").");
 const file=await response.json(),rows=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content),c=>c.charCodeAt(0))));
 if(!Array.isArray(rows)||rows.length>1000||!rows.every(x=>typeof x.artist==="string"&&typeof x.album==="string"&&["CD","Vinyl"].includes(x.format)))throw Error("Wishlist Scout non valida.");
 return {rows,pending:local.box.sent.filter(x=>!remote.box.received.includes(x.id)&&typeof x.wanted==="boolean"),checkedAt:Date.now()};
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
