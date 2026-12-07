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
