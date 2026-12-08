import test from "node:test";
import assert from "node:assert/strict";
import {catalogEditions, preferredCatalog, PREFERRED_CATALOG_KEY, createEditionAvailability} from "./album-catalog-priority.mjs";
import {createLinkedCoverBatch} from "./album-cover-linked-queue.mjs";
import {sourceIdentity} from "./music-continuity.mjs";
const sid="ABCD000012345678901234";
const album={id:sid,artist:"Artista",name:"Album",url:"https://open.spotify.com/album/"+sid};
const linksKey="accord-music-edition-links-v1";
const storage=(values={})=>{const m=new Map(Object.entries(values));return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}};
const disk=()=>storage({"accord-music-service-v1":"spotify",[linksKey]:JSON.stringify({[sid]:{
  tidal:{id:"tidal:9",name:"Album",source:sourceIdentity(album)},qobuz:{id:"qobuz:7",name:"Album",source:sourceIdentity(album)}
}})});
test("a stored preference wins over a temporary catalog choice, without altering edition links",()=>{
 const db=disk(),before=db.getItem(linksKey);
 assert.equal(preferredCatalog(db),"spotify");
 db.setItem(PREFERRED_CATALOG_KEY,"tidal");
 db.setItem("accord-music-service-v1","qobuz");
 assert.equal(preferredCatalog(db),"tidal");
 assert.deepEqual(catalogEditions(db,album).map(row=>row.provider),["tidal","spotify","qobuz"]);
 assert.equal(db.getItem(linksKey),before);
});
test("missing, stale and damaged associations never displace a valid original",()=>{
 const db=disk();db.setItem(PREFERRED_CATALOG_KEY,"tidal");
 const data=JSON.parse(db.getItem(linksKey));
 data[sid].tidal.source="old";data[sid].qobuz.id="bad";
 assert.deepEqual(catalogEditions(db,album,undefined,data).map(row=>row.provider),["spotify"]);
});
const photos={tidal:"https://resources.tidal.com/images/test/640x640.jpg",spotify:"https://i.scdn.co/image/test",qobuz:"https://static.qobuz.com/images/test.jpg"};
function scenario(callback,source=()=>1000,cover=null) {
 const db=disk(),calls=[],accepted=[],results=[];
 db.setItem(PREFERRED_CATALOG_KEY,"tidal");
 let row={id:sid,revision:"1",cover,editions:catalogEditions(db,album).map(x=>({link:x.url,editionId:x.id}))};
 Object.assign(row,row.editions[0]);
 const get=()=>row;
 const replace=()=>{row={...row,revision:"2"};};
 const batch=createLinkedCoverBatch({cache:{readCatalogReference:async()=>null,
   updateLinkedReference:async(id,url,_expected,current,sourceId)=>{
    if(!current())return false;
    accepted.push([id,url,sourceId]);return true;
   }},
  read:async edition=>{calls.push(edition.provider);return callback(edition,replace);},
  measure:async url=>({width:url.endsWith("small")?200:640,height:url.endsWith("small")?200:640}),
  current:get,pausedUntil:row=>row.link.includes("tidal.com")?source():0,now:()=>2000});
 return {calls,accepted,results,run:()=>batch.run([get()],{signal:new AbortController().signal,onResult:(_row,result)=>results.push(result)})};
}
const result=edition=>({id:edition.id,image:photos[edition.provider]});
test("a suitable preferred cover short-circuits the alternates",async()=>{
 const x=scenario(result);
 assert.equal((await x.run()).written,1);
 assert.deepEqual(x.calls,["tidal"]);
 assert.deepEqual(x.accepted,[[sid,photos.tidal,"tidal:9"]]);
});
test("not found and a low resolution cover fall through to the next reliable catalog",async()=>{
 const x=scenario(edition=>{
  if(edition.provider==="tidal")throw Object.assign(Error(),{scope:"linked-album",status:404});
  if(edition.provider==="spotify")return {id:edition.id,image:"https://i.scdn.co/image/small"};
  return result(edition);
 });
 assert.equal((await x.run()).written,1);
 assert.deepEqual(x.calls,["tidal","spotify","qobuz"]);
 assert.deepEqual(x.accepted,[[sid,photos.qobuz,"qobuz:7"]]);
 assert.deepEqual(x.results,[{status:"updated",service:"Qobuz",reason:undefined}]);
});
test("a paused preferred catalog is not called, and a valid alternative still updates",async()=>{
 const x=scenario(result,()=>4000);
 assert.equal((await x.run()).written,1);
 assert.deepEqual(x.calls,["spotify"]);
});
test("a change during lookup invalidates the plan, and a personal cover is never queried",async()=>{
 const x=scenario((edition,replace)=>{replace();return result(edition);});
 assert.equal((await x.run()).written,0);assert.deepEqual(x.calls,["tidal"]);
 const personal=scenario(result,()=>0,{kind:"personal"});
 assert.equal((await personal.run()).written,0);assert.deepEqual(personal.calls,[]);
});
test("an exact missing edition is isolated by account and expires; alternative data stays intact",()=>{
 const db=disk();let now=10;
 const mark=createEditionAvailability(db,()=>now);
 mark.notFound("tidal:9");mark.flush();
 assert.equal(createEditionAvailability(db,()=>now).has("tidal:9"),true);
 mark.found("tidal:9");assert.equal(mark.has("tidal:9"),false);
 mark.notFound("tidal:9");mark.flush();
 db.setItem("accord-music-auth-revision-v1","different");
 assert.equal(mark.has("tidal:9"),false);
 db.setItem("accord-music-auth-revision-v1","original");mark.notFound("tidal:9");
 now+=24*60*60*1000;
 assert.equal(mark.has("tidal:9"),false);
 assert.equal(JSON.parse(db.getItem(linksKey))[sid].tidal.id,"tidal:9");
});

test("one forbidden exact edition does not suppress subsequent albums in that catalog",async()=>{
 const x=queueFailureScenario([Object.assign(new Error("synthetic 403"),{scope:"linked-album",status:403}),null]);
 const r=await x.run();
 assert.equal(r.written,1);
 assert.equal(r.unavailable,undefined);
 assert.deepEqual(x.calls,["tidal:1","tidal:2"]);
 assert.deepEqual(x.outcomes.map(x=>[x.status,x.reason]),[["provider_failed","edition_refused"],["updated",undefined]]);
});
test("one timeout allows the next distinct edition and success clears the failure streak",async()=>{
 const timeout=()=>Object.assign(new Error("synthetic timeout"),{name:"TimeoutError"});
 const x=queueFailureScenario([timeout(),null,timeout(),null]);
 const r=await x.run();
 assert.equal(r.written,2);
 assert.equal(r.unavailable,undefined);
 assert.deepEqual(x.calls,["tidal:1","tidal:2","tidal:3","tidal:4"]);
});
test("two failed reads across groups stop the catalog, but subsequent exact alternatives still run",async()=>{
 const transient=()=>Object.assign(new Error("synthetic 503"),{scope:"catalog-profile",status:503});
 const x=queueFailureScenario([transient(),transient(),null],{alternateAt:3});
 assert.equal((await x.run(x.rows.slice(0,1))).unavailable,undefined);
 assert.deepEqual((await x.run(x.rows.slice(1))).unavailable,["TIDAL"]);
 assert.deepEqual(x.calls,["tidal:1","tidal:2","qobuz:7"]);
 assert.equal(x.outcomes.at(-1).status,"updated");
});
test("a confirmed session failure stops further calls immediately",async()=>{
 const x=queueFailureScenario([Object.assign(new Error("synthetic session"),{scope:"catalog-profile",status:401}),null]);
 assert.deepEqual((await x.run()).unavailable,["TIDAL"]);
 assert.deepEqual(x.calls,["tidal:1"]);
 assert.deepEqual(x.outcomes.map(x=>x.reason),["access","access"]);
});
function queueFailureScenario(failures,{alternateAt}={}){
 const calls=[],outcomes=[],circuit={unavailable:new Set(),temporaryFailures:new Map()};
 const rows=failures.map((_,i)=>{
   const editionId="tidal:"+(i+1),link="https://tidal.com/browse/album/"+(i+1);
   return {id:editionId,editionId,link,revision:"1",editions:[{link,editionId},
      ...(i+1===alternateAt?[{link:"https://play.qobuz.com/album/7",editionId:"qobuz:7"}]:[])]};
 });
 const batch=createLinkedCoverBatch({cache:{readCatalogReference:async()=>null,
    updateLinkedReference:async(_id,_url,_expected,guard)=>guard()},
    read:async edition=>{calls.push(edition.id);const failure=failures[Number(edition.id.slice(6))-1];if(failure)throw failure;return result(edition);},
    measure:async()=>({width:640,height:640}),current:id=>rows.find(row=>row.id===id),pausedUntil:()=>0});
 return {rows,calls,outcomes,run:(selected=rows)=>batch.run(selected,{circuit,signal:new AbortController().signal,onResult:(_row,o)=>outcomes.push(o)})};
}
