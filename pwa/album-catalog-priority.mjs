import { editionLink, validEdition } from "./music-continuity.mjs?v=13";

export const PREFERRED_CATALOG_KEY="accord-album-preferred-catalog-v1";
export const CATALOGS=Object.freeze(["spotify","tidal","qobuz"]);
const known=value=>CATALOGS.includes(value);

export function preferredCatalog(storage){
  const saved=storage.getItem(PREFERRED_CATALOG_KEY);
  const old=storage.getItem("accord-music-service-v1");
  return known(saved)?saved:known(old)?old:"spotify";
}
export function catalogEditions(storage,album,preferred=preferredCatalog(storage),links){
  const source=CATALOGS.find(provider=>validEdition(provider,album?.id));
  const result=[];
  for(const provider of new Set([preferred,source,...CATALOGS])){
    if(!known(provider))continue;
    let edition;
    try{edition=provider===source?album:editionLink(storage,album,provider,links);}
    catch{continue;}
    if(edition?.url)result.push({provider,id:edition.id,url:edition.url});
  }
  return result;
}


// Exact catalog 404/410 only. A timeout, missing image or expired login does not
// prove absence. Isolate negative evidence by account revision and exact ID.
export function createEditionAvailability(storage,clock=()=>Date.now()){
  const key="accord-album-edition-availability-v1";
  let revision,missing=new Map();
  const current=()=>{
    const active=storage.getItem("accord-music-auth-revision-v1");
    if(revision!==active){
      revision=active;missing=new Map();
      try{
        const data=JSON.parse(storage.getItem(key)||"null");
        if(data?.revision===active&&Array.isArray(data.missing))
          missing=new Map(data.missing.slice(0,2000).filter(row=>Array.isArray(row)&&typeof row[0]==="string"&&Number.isFinite(row[1])&&row[1]>clock()));
      }catch{}
    }
    return missing;
  };
  return {
    has(id){return (current().get(id)??0)>clock();},
    notFound(id){if(id)current().set(id,clock()+24*60*60*1000);},
    found(id){current().delete(id);},
    flush(){
      try{const kept=[...current()].filter(([,until])=>until>clock()).slice(-2000);storage.setItem(key,JSON.stringify({revision,missing:kept}));}catch{}
    }
  };
}
