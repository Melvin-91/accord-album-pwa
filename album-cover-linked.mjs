import { catalogCoverOrigin } from "./collection-store.mjs";
const providers={
  spotify:{host:"open.spotify.com",path:/^\/album\/([A-Za-z0-9]{22})$/,prefix:""},
  tidal:{host:"tidal.com",path:/^\/browse\/album\/([1-9][0-9]{0,31})$/,prefix:"tidal:"},
  qobuz:{host:"play.qobuz.com",path:/^\/album\/([A-Za-z0-9]{1,120})$/,prefix:"qobuz:"}
};
function linkedEdition(row){
  try{
    const url=new URL(row?.link), id=row.editionId??row.id;
    if(url.protocol!=="https:"||url.port||url.username||url.password)return null;
    for(const [provider,rule] of Object.entries(providers)){
      const match=rule.host===url.hostname&&rule.path.exec(url.pathname);
      if(!match||rule.prefix+match[1]!==id)continue;
      if(provider!=="spotify"&&(url.search||url.hash))return null;
      return {id,provider,link:url.origin+url.pathname};
    }
  }catch{}
  return null;
}
// Temporary diagnostic: one already-linked exact edition per requested service.
// No cache, collection update, telemetry, account selection or new sign-in.
export async function inspectLinkedCovers(rows,{read,measure,signal}){
  const editions=new Map();
  for(const row of rows){
    const edition=linkedEdition(row);
    if(edition&&["spotify","tidal"].includes(edition.provider)&&!editions.has(edition.provider)){
      editions.set(edition.provider,{edition,title:row.title});
      if(editions.size===2)break;
    }
  }
  const findings=[];
  for(const provider of ["spotify","tidal"]){
    signal.throwIfAborted();
    if(!editions.has(provider)){findings.push({provider,status:"unlinked"});continue;}
    const {edition,title}=editions.get(provider);
    let phase="catalog";
    const note=(status,extra={})=>findings.push({provider,title,status,phase,...extra});
    try{
      const data=await read(edition,{signal,onPhase:value=>{phase=value;}});
      signal.throwIfAborted();
      if(!data||data.id!==edition.id){note("no_cover");continue;}
      phase="image";
      const image=catalogCoverOrigin(data.image,edition.id);
      if(image?.provider!==provider){note("no_cover");continue;}
      const size=await measure(image.image,{signal});
      signal.throwIfAborted();
      if(!size||!pixels(size)){note("no_cover");continue;}
      note("ok",{width:size.width,height:size.height});
    }catch(error){
      signal.throwIfAborted();
      const status=error?.coverReason==="renewal_rejected"?"renewal_rejected":
        error?.name==="TimeoutError"?"timeout":"unavailable";
      const code=Number.isInteger(error?.status)&&error.status>=400&&error.status<=599?error.status:undefined;
      note(status,code?{code}:{});
    }
  }
  return findings;
}

const pixels = cover => {
  const values=[cover?.width,cover?.height];
  return values.every(n=>Number.isSafeInteger(n)&&n>0)?Math.min(...values):null;
};

// Describe the row without provider calls. Keep these checks in one place.
export function linkedCoverPrecheck(row,target=500){
  if(row.cover?.kind==="personal")return "personal";
  const before=pixels(row.cover);
  if(row.cover?.kind==="catalog"&&before!==null&&before>=target)return "adequate";
  if(!linkedEdition(row))return "unknown_link";
  if(row.cover&&(row.cover.kind!=="catalog"||before===null))return "unmeasured";
  return null;
}

// Shared planning/read result for a single already-linked edition.
// The caller supplies existing provider adapters and a cancellable measurement.
// Never switches accounts, discovers another edition, or writes.
export async function planLinkedCover(row,{readers,measure,current,signal,target=500}){
  signal.throwIfAborted();
  const edition=linkedEdition(row);
  if(!edition)return {status:"unknown_link"};
  if(row.cover?.kind==="personal")return {status:"preserved"};
  const before=pixels(row.cover);
  if(row.cover&&(row.cover.kind!=="catalog"||before===null||before>=target))return {status:"preserved"};
  const read=readers[edition.provider];
  if(typeof read!=="function")return {status:"provider_unavailable"};
  const source=await read(edition,{signal});
  signal.throwIfAborted();
  if(!source || source.id!==edition.id)return {status:source?"wrong_edition":"missing_art"};
  const origin=catalogCoverOrigin(source.image,source.id);
  if(origin?.provider!==edition.provider)return {status:"untrusted_art"};
  const shape=await measure(origin.image,{signal});
  signal.throwIfAborted();
  const sharpness=pixels(shape);
  if(sharpness===null||sharpness<target||Math.max(shape.width,shape.height)>2000||
    (before!==null&&(shape.width<row.cover.width||shape.height<row.cover.height)))return {status:"unsuitable_art"};
  const live=current(row.id);
  const targetNow=linkedEdition(live);
  if(targetNow?.provider!==edition.provider||targetNow?.link!==edition.link||
    live.revision!==row.revision||live.cover?.kind==="personal")return {status:"changed"};
  return {status:"ready",albumId:edition.id,provider:edition.provider,image:origin.image,width:shape.width,height:shape.height};
}
