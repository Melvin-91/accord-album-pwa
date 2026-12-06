export function sortRows(rows,mode="artist",reverse=false,durations={},positions={},added={}){
 const text=(a,b)=>String(a||"").localeCompare(String(b||""),"it",{numeric:true,sensitivity:"base"});
 const value=r=>mode==="year"?Number(r.album?.year)||null:mode==="rating"?r.album?.rating??null:mode==="duration"?durations[r.id]??null:mode==="position"?positions[r.id]??null:mode==="added"?added[r.id]??null:null;
 return rows.slice().sort((a,b)=>{let n;if(["year","rating","duration","position","added"].includes(mode)){const x=value(a),y=value(b);if(x==null||y==null){if(x!=null)return -1;if(y!=null)return 1;n=0}else n=x-y}else n=mode==="title"?text(a.name,b.name):text(a.artist,b.artist);return (reverse?-1:1)*(n||text(a.artist,b.artist)||text(a.name,b.name))});
}
export function collectionStats(rows,durations={}){
 const genres={},artists={},decades={},ratings={};let cd=0,vinyl=0,queued=0,totalDuration=0,knownDuration=0;
 for(const r of rows){if(r.physical?.cd)cd++;if(r.physical?.vinyl)vinyl++;if(r.album?.status==="queued")queued++;if(Number.isFinite(durations[r.id])&&durations[r.id]>0){totalDuration+=durations[r.id];knownDuration++}const artist=r.artist||"Non indicato";artists[artist]=(artists[artist]||0)+1;for(const g of new Set(r.genres||[]))genres[g]=(genres[g]||0)+1;const year=Number(r.album?.year);if(year>0){const decade=Math.floor(year/10)*10;decades[decade]=(decades[decade]||0)+1}if(Number.isFinite(r.album?.rating)){const k=r.album.rating;ratings[k]=(ratings[k]||0)+1}}
 const ranked=o=>Object.entries(o).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,10);
 return {total:rows.length,cd,vinyl,queued,totalDuration,knownDuration,genres:ranked(genres),artists:ranked(artists),decades:ranked(decades),ratings:ranked(ratings)};
}
export function listeningCandidates(rows,durations,minutes,minRating=0){return rows.filter(r=>r.album&&(!minutes||Number.isFinite(durations[r.id])&&durations[r.id]>0&&durations[r.id]<=minutes*60000)&&(!minRating||Number.isFinite(r.album.rating)&&r.album.rating>=minRating))}
export function scoutLink(artist,title,format){const url=new URL("https://music-wishlist-monitor.henryfelber.workers.dev/wishlist");url.hash=new URLSearchParams({add:"1",artist,album:title,format}).toString();return url.href}

export function importIntent(hash){const p=new URLSearchParams(String(hash||"").replace(/^#/,""));if(p.get("purchase")!=="1")return null;const artist=p.get("artist")?.trim(),title=p.get("album")?.trim(),format=p.get("format");return artist&&title&&artist.length<=200&&title.length<=200&&["CD","Vinyl"].includes(format)&&!/[\x00-\x1f]/.test(artist+title)?{artist,title,cd:format==="CD",vinyl:format==="Vinyl"}:null}
export function scoutIdentity(artist,title){return [artist,title].map(v=>String(v||"").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim()).join("|")}
export function scoutSnapshot(data){
 if(data?.format!=="music-wishlist-personal-backup"||data.version!==1||!Array.isArray(data.wishlist)||!Array.isArray(data.purchases)||data.wishlist.length>1000||data.purchases.length>10000)throw Error("Backup Scout non valido.");
 const rows=data.wishlist.map(r=>{if(typeof r.artist!=="string"||typeof r.album!=="string"||!r.artist.trim()||!r.album.trim()||!["CD","Vinyl"].includes(r.format))throw Error("Supporto non valido");return {artist:r.artist.slice(0,200),album:r.album.slice(0,200),format:r.format,priority:r.priority==="paused"?"paused":"active"}});
 const purchases=data.purchases.filter(r=>Number.isFinite(r.purchase_total)&&r.purchase_total>=0);
 return {rows,purchases:data.purchases.length,known:purchases.length,spend:purchases.reduce((sum,r)=>sum+Math.round(r.purchase_total*100),0)/100,imported_at:new Date().toISOString()};
}

export const PERSONAL_ART_KEY = "accord-qol:personal-art";
export function readPersonalCovers(storage){
 const raw=storage.getItem(PERSONAL_ART_KEY);
 try{
  const saved=raw===null?{}:JSON.parse(raw);
  if(!saved||typeof saved!=="object"||Array.isArray(saved))throw Error();
  return saved;
 }catch{throw Error("Archivio copertine personali non leggibile. Nessun dato modificato.")}
}
export function commitPersonalCover(storage,key,expected,cover){
 if(typeof key!=="string"||!key.includes("|"))throw Error("Album non valido.");
 const saved=readPersonalCovers(storage),current=Object.hasOwn(saved,key)?saved[key]:null;
 if(current!==expected)throw Error("La copertina è cambiata. Riapri la scheda prima di salvare.");
 if(cover===current)return saved;
 return cover===null?removePersonalCover(saved,key,storage):savePersonalCover(saved,key,cover,storage);
}
export function coverEditionSearch(artist,title){
 if(typeof artist!=="string"||typeof title!=="string"||!artist.trim()||!title.trim())return null;
 const literal=value=>'"'+value.trim().slice(0,200).replace(/[\\"]/g,"\\$&")+'"';
 const url=new URL("https://musicbrainz.org/search");
 url.searchParams.set("query",`release:${literal(title)} AND artist:${literal(artist)}`);
 url.searchParams.set("type","release");
 url.searchParams.set("method","advanced");
 return url.href;
}
export async function previewPersonalCovers(files,decode=makePersonalCover){
 const list=Array.from(files);
 if(list.length>3||list.reduce((sum,file)=>sum+file.size,0)>18000000)throw Error("Scegli al massimo 3 immagini e 18 MB complessivi.");
 const previews=[];
 let rejected=0;
 for(const [index,file] of list.entries()){
  try{
   const data=await decode(file);
   if(!validPersonalCover(data))throw Error();
   previews.push({name:String(file.name||`Immagine ${index+1}`).slice(0,100),data});
  }catch{rejected++;}
 }
 return {previews,rejected};
}
export function savePersonalCover(covers,key,cover,storage){
 if(!validPersonalCover(cover))throw Error("Immagine non leggibile.");
 const next={...covers,[key]:cover},raw=JSON.stringify(next);
 if(raw.length>1200000)throw Error("Archivio copertine personali pieno.");
 try{storage.setItem(PERSONAL_ART_KEY,raw)}catch{throw Error("Impossibile salvare la copertina personale. Riprova.")}
 return next;
}
export function removePersonalCover(covers,key,storage){
 const next={...covers};
 delete next[key];
 storage.setItem(PERSONAL_ART_KEY,JSON.stringify(next));
 return next;
}
export function validPersonalCover(value){return typeof value==="string"&&value.length<=50000&&/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)}
export async function makePersonalCover(file){
 if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>10000000)throw Error("Scegli JPEG, PNG o WebP fino a 10 MB.");
 const url=URL.createObjectURL(file),image=new Image();
 try{
  await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(Error("Immagine non leggibile."));image.src=url});
  const w=image.naturalWidth,h=image.naturalHeight,edge=Math.max(w,h);
  if(!w||!h||w*h>25000000)throw Error("Immagine troppo grande o non leggibile.");
  const canvas=document.createElement("canvas");
  const ctx=canvas.getContext("2d");
  if(!ctx)throw Error("Immagine non leggibile.");
  // Prefer a Retina-sized image, without upscaling or changing the v1 storage limits.
  for(const side of new Set([Math.min(edge,320),Math.min(edge,256),Math.min(edge,192),Math.min(edge,160)])){
   canvas.width=canvas.height=side;
   ctx.fillStyle="#15191e";ctx.fillRect(0,0,side,side);
   ctx.imageSmoothingQuality="high";
   const scale=side/edge,dw=w*scale,dh=h*scale;
   ctx.drawImage(image,(side-dw)/2,(side-dh)/2,dw,dh);
   for(const quality of [.86,.78,.70]){
    const data=canvas.toDataURL("image/jpeg",quality);
    if(validPersonalCover(data))return data;
   }
  }
  throw Error("Immagine troppo grande.");
 }finally{URL.revokeObjectURL(url)}
}
export function personalCards(rows,covers={}){
 return {format:"accord-personal-cards",version:1,exported_at:new Date().toISOString(),cards:rows.slice(0,1000).map(r=>({artist:r.artist,title:r.name,year:Number(r.album?.year)||null,genres:(r.genres||[]).filter(x=>typeof x==="string").slice(0,10),...(validPersonalCover(covers[scoutIdentity(r.artist,r.name)])?{cover:covers[scoutIdentity(r.artist,r.name)]}:{})}))};
}
export async function readScoutPersonal(token,fetcher=fetch){
 if(!token)throw Error("Token GitHub non configurato; usa il backup Scout.");
 const read=async name=>{const res=await fetcher("https://api.github.com/repos/Melvin-91/music-wishlist-monitor/contents/"+name+"?ref=main",{headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github.raw+json"},cache:"no-store",redirect:"error"});if(!res.ok)throw Error("Il token attuale non consente la lettura di Scout. Usa il backup JSON.");const raw=await res.text();if(raw.length>5000000)throw Error("Archivio Scout troppo grande.");return JSON.parse(raw)};
 const [wishlist,purchases]=await Promise.all([read("wishlist.json"),read("purchased.json")]);
 return scoutSnapshot({format:"music-wishlist-personal-backup",version:1,wishlist,purchases});
}
