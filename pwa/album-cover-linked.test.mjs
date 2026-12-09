import test from "node:test";
import assert from "node:assert/strict";
import {planLinkedCover} from "./album-cover-linked.mjs";
const spotify="a000000000000000000000";
const fixtures=[
 ["spotify",spotify,"https://open.spotify.com/album/"+spotify+"?si=private","https://i.scdn.co/image/test"],
 ["tidal","tidal:8","https://tidal.com/browse/album/8","https://resources.tidal.com/images/test/640x640.jpg"],
 ["qobuz","qobuz:abc","https://play.qobuz.com/album/abc","https://static.qobuz.com/images/covers/test_600.jpg"]
];
const run=async([provider,id,link,image],{cover=null,current,source={id,image},shape={width:640,height:640}}={})=>{
  const row={id,link,cover,revision:"1"};let reads=0, measured=0;
  const result=await planLinkedCover(row,{signal:new AbortController().signal,current:()=>current?current(row):row,
    readers:{[provider]:async edition=>{reads++;assert.equal(edition.id,id);assert(!edition.link.includes("si="));return source;}},
    measure:async url=>{measured++;assert.equal(url,image);return shape;}});
  return {result,reads,measured};
};
for(const f of fixtures)test(f[0]+" exact link, same edition, measured artwork",async()=>{
  const {result,reads}=await run(f);assert.equal(result.status,"ready");assert.equal(result.albumId,f[1]);assert.equal(reads,1);
});
test("no catalog reads for personal/adequate/unknown or mismatched links",async()=>{
  for(const cover of [{kind:"personal"},{kind:"catalog",width:500,height:640},{kind:"catalog"}]){
    const r=await run(fixtures[0],{cover});assert.equal(r.result.status,"preserved");assert.equal(r.reads,0);
  }
  const r=await run([...fixtures[1].slice(0,2),"https://tidal.com/browse/album/9",fixtures[1][3]]);
  assert.equal(r.result.status,"unknown_link");assert.equal(r.reads,0);
});
test("another album or provider host is never loaded",async()=>{
  assert.equal((await run(fixtures[1],{source:{id:"tidal:9",image:fixtures[1][3]}})).measured,0);
  assert.equal((await run(fixtures[1],{source:{id:"tidal:8",image:fixtures[2][3]}})).measured,0);
});
test("too small, changed revision or edited personal image produce no candidate",async()=>{
  assert.equal((await run(fixtures[2],{shape:{width:160,height:160}})).result.status,"unsuitable_art");
  assert.equal((await run(fixtures[2],{current:r=>({...r,revision:"2"})})).result.status,"changed");
  assert.equal((await run(fixtures[2],{current:r=>({...r,cover:{kind:"personal"}})})).result.status,"changed");
});

test("batch reports one safe outcome per row; blocked services do not hide already sharp covers",async()=>{
  const {createLinkedCoverBatch}=await import("./album-cover-linked-queue.mjs");
  const row=(id,link,cover=null)=>({id,link,cover,revision:"1"});
  const bad=row(spotify,"https://open.spotify.com/album/"+spotify);
  const skipped=row("b".repeat(22),"https://open.spotify.com/album/"+"b".repeat(22));
  const sharp=row("c".repeat(22),"https://open.spotify.com/album/"+"c".repeat(22),{kind:"catalog",width:640,height:640});
  const personal=row("private","",{kind:"personal"});
  const absent=row("tidal:9","https://tidal.com/browse/album/9");
  const ready=row("tidal:8",fixtures[1][2]);
  const duplicate=row("duplicate","");
  const rows=[bad,skipped,sharp,personal,absent,ready,duplicate,duplicate];
  const outcomes=[],reads=[],writes=[];
  const batch=createLinkedCoverBatch({
    cache:{
      readCatalogReference:async()=>null,
      updateLinkedReference:async(id,_image,_expected,guard)=>{assert(guard());writes.push(id);return true;}
    },
    current:id=>rows.find(r=>r.id===id),pausedUntil:()=>0,
    measure:async()=>({width:640,height:640}),
    read:async x=>{
      reads.push(x.id);
      if(x.id===bad.id)throw Object.assign(Error("do not expose this"),{scope:"catalog-profile",status:403});
      if(x.id===absent.id)throw Object.assign(Error("404"),{scope:"linked-album",status:404});
      return {id:x.id,image:fixtures[1][3]};
    }
  });
  const result=await batch.run(rows,{signal:new AbortController().signal,onResult:(_row,o)=>outcomes.push(o)});
  assert.deepEqual(result,{status:"partial",written:1,unavailable:["Spotify"],missing:1});
  assert.deepEqual(outcomes.map(o=>o.status),["provider_failed","not_checked","adequate","personal","edition_missing","updated","duplicate","duplicate"]);
  assert.equal(outcomes[0].reason,"refused");
  assert(!JSON.stringify(outcomes).includes("do not expose this"));
  assert.deepEqual(reads,[bad.id,absent.id,ready.id]);
  assert.deepEqual(writes,[ready.id]);
});

test("one exact-album 5xx leaves later editions runnable, two consecutive 5xx stop that catalog",async()=>{
  const {createLinkedCoverBatch}=await import("./album-cover-linked-queue.mjs");
  const rows=["1","2","3","4","5","6"].map(n=>({id:"tidal:"+n,link:"https://tidal.com/browse/album/"+n,revision:"1"}));
  const reads=[], outcomes=[];
  const batch=createLinkedCoverBatch({
    cache:{readCatalogReference:async()=>null,updateLinkedReference:async()=>true},
    pausedUntil:()=>0,current:id=>rows.find(r=>r.id===id),measure:async()=>({width:640,height:640}),
    read:async({id})=>{
      reads.push(id);
      if(id!=="tidal:2")throw Object.assign(Error("upstream"),{scope:"linked-album",status:503});
      return {id,image:fixtures[1][3]};
    }
  });
  const result=await batch.run(rows,{signal:new AbortController().signal,onResult:(_row,o)=>outcomes.push(o.status)});
  assert.equal(result.status,"partial");assert.equal(result.written,1);assert.equal(result.temporary,3);
  assert.deepEqual(reads,rows.slice(0,4).map(r=>r.id));
  assert.deepEqual(outcomes,["provider_failed","updated","provider_failed","provider_failed","not_checked","not_checked"]);
});

test("the pasted cover list uses only exact local identities and refuses ambiguous editions",async()=>{
 const {matchCoverTargetList}=await import("./album-cover-linked-queue.mjs");
 const albums=[{id:"one",artist:"Artista X",name:"Prima edizione"},
  {id:"two",artist:"Artista Y",name:"「秋」"},{id:"two-2",artist:"Artista Y",name:"「秋」"},
  {id:"three",artist:"ALFA",name:"Disco – Live"},{id:"other",artist:"Alfa",name:"Disco"}];
 const r=matchCoverTargetList(" ARTISTA X ·  Prima edizione\nArtista X · Prima edizione\nArtista Y · 「秋」\nALFA · Disco – Live\nALFA · Disco – Reissue\nnessun separatore",albums);
 assert.deepEqual(r,{ids:["one","three"],unmatched:2,ambiguous:1,tooLong:false});
 assert.equal(matchCoverTargetList(Array(101).fill("ALFA · Disco").join("\n"),albums).tooLong,true);
});

test("an unchecked catalog is not hidden by another catalog's edition miss", async () => {
  const {keepCoverOutcome}=await import("./album-cover-linked-queue.mjs");
  const missing={status:"edition_missing",service:"Spotify"};
  const timeout={status:"provider_failed",service:"TIDAL",reason:"timeout"};
  const cooldown={status:"deferred",service:"TIDAL"};
  assert.equal(keepCoverOutcome(missing,timeout),timeout);
  assert.equal(keepCoverOutcome(timeout,missing),timeout);
  assert.equal(keepCoverOutcome(timeout,cooldown),cooldown);
  const updated={status:"updated",service:"Spotify"};
  assert.equal(keepCoverOutcome(cooldown,updated),updated);
});

test("recovery selects at most 12 exact transient rows and avoids cooldown and account failures", async () => {
  const {coverRecoveryRows}=await import("./album-cover-linked-queue.mjs");
  const rows=Array.from({length:20},(_,i)=>({id:String(i),editions:[
    {link:"https://open.spotify.com/album/ABCD000012345678901234",editionId:"spotify:ABCD000012345678901234"},
    {link:"https://tidal.com/browse/album/"+(i+1),editionId:"tidal:"+(i+1)},
  ]}));
  const outcomes=new Map(rows.map(row=>[row.id,{status:"not_checked",reason:"timeout",service:"TIDAL"}]));
  outcomes.set("0",{status:"updated"});
  outcomes.set("1",{status:"provider_failed",reason:"access",service:"TIDAL"});
  outcomes.set("2",{status:"deferred",service:"TIDAL"});
  outcomes.set("3",{status:"provider_failed",reason:"temporarily_unavailable",service:"Spotify"});
  const result=coverRecoveryRows(rows,outcomes,{stopReasons:new Map([["Spotify","access"]]),
    pausedUntil:row=>row.id==="4"?101:100,now:()=>100});
  assert.deepEqual(result.map(x=>+x.id),Array.from({length:12},(_,i)=>i+5));
  assert.ok(result.every(x=>x.attempts.length===1&&x.attempts[0].editionId===x.editionId&&x.editionId.startsWith("tidal:")));
});
