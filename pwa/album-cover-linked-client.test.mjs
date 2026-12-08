import test from "node:test";
import assert from "node:assert/strict";
import {createCollectionServices} from "./collection-services.mjs";
const sid="ABCD000012345678901234";
const storage=(entries={})=>{const m=new Map(Object.entries(entries));return {
  getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};};
const setup=(selected,route)=>{const calls=[];const disk=storage({
  "accord-music-service-v1":selected,"accord-spotify-client-id":"test-client",
  "accord-spotify-token-client-id":"test-client","accord-spotify-access-token":"test-access",
  "accord-spotify-token-expires":String(Date.now()+3600_000),
  "accord-tidal-client-id-v1":"tidal-client","accord-tidal-token-v1":JSON.stringify({
    clientId:"tidal-client",access_token:"test-access",expires:Date.now()+3600_000}),
  "accord-qobuz-session-v1":JSON.stringify({appId:"test-app",token:"test-session"}),
});const service=createCollectionServices({storage:disk,session:storage(),pageUrl:"https://example.test/pwa/",fetch:async(url,options)=>{
  const u=new URL(url); calls.push(u);const body=await route(u,options,disk);
  if(body instanceof Response)return body;
  return new Response(JSON.stringify(body),{headers:{"content-type":"application/json"}});
}});return {service,calls,disk};};
test("linked Spotify exact album chooses the larger declared variant, keeps other provider selected",async()=>{
  const {service,calls}=setup("tidal",u=>{
    assert.equal(u.pathname,"/v1/albums/"+sid);
    return {id:sid,images:[{width:300,height:300,url:"https://i.scdn.co/image/small"},
      {width:640,height:640,url:"https://i.scdn.co/image/big"}]};
  });
  assert.deepEqual(await service.linkedCatalogCover({provider:"spotify",id:sid}),{id:sid,image:"https://i.scdn.co/image/big"});
  assert.equal(service.provider,"tidal");assert.equal(calls.length,1);
});
test("linked TIDAL uses exact ID and declared image, not catalog search",async()=>{
  const {service,calls}=setup("spotify",u=>{
    if(u.pathname==="/v2/users/me")return {data:{attributes:{country:"IT"}}};
    assert.equal(u.pathname,"/v2/albums");assert.equal(u.searchParams.get("filter[id]"),"81");
    assert.equal(u.searchParams.get("include"),"artists,coverArt");
    return {data:[{type:"albums",id:"81",relationships:{coverArt:{data:{type:"artworks",id:"cover"}}}}],
      included:[{type:"artworks",id:"cover",attributes:{files:[{href:"https://resources.tidal.com/images/test/640x640.jpg",meta:{width:640,height:640}}]}}]};
  });
  assert.deepEqual(await service.linkedCatalogCover({provider:"tidal",id:"tidal:81"}),{id:"tidal:81",image:"https://resources.tidal.com/images/test/640x640.jpg"});
  assert.equal(service.provider,"spotify");assert.equal(calls.length,2);
});
test("linked Qobuz reuses single-album reader and largest existing variant",async()=>{
  const {service,calls}=setup("spotify",u=>{
    assert.match(u.pathname,/\/album\/get$/);assert.equal(u.searchParams.get("album_id"),"123");
    return {id:"123",title:"Test Album",artist:{name:"Artist"},image:{large:"https://static.qobuz.com/images/test.jpg"}};
  });
  assert.deepEqual(await service.linkedCatalogCover({provider:"qobuz",id:"qobuz:123"}),{id:"qobuz:123",image:"https://static.qobuz.com/images/test.jpg"});
  assert.equal(service.provider,"spotify");assert.equal(calls.length,1);
});
test("wrong exact album discarded and mismatched provider format never queried",async()=>{
  const {service,calls}=setup("tidal",()=>({id:"Z".repeat(22),images:[]}));
  assert.equal(await service.linkedCatalogCover({provider:"spotify",id:sid}),null);
  assert.equal(await service.linkedCatalogCover({provider:"qobuz",id:sid}),null);
  assert.equal(calls.length,1);
});
test("concurrent account revision discards results",async()=>{
  const {service}=setup("tidal",(_u,_o,disk)=>{
    disk.setItem("accord-music-auth-revision-v1","changed");return {id:sid,images:[]};
  });
  await assert.rejects(service.linkedCatalogCover({provider:"spotify",id:sid}),/Account cambiato/);
});

test("Spotify 429 after a saved cover honors cooldown and resumes without another read for completed IDs",async()=>{
  const {createLinkedCoverBatch}=await import("./album-cover-linked-queue.mjs");
  const sid2="ZXCV000012345678901234";
  const urls=[], refs=new Map();
  let tick=1000, attempt2=0;
  const disk=storage({
    "accord-music-service-v1":"spotify","accord-spotify-client-id":"test-client",
    "accord-spotify-token-client-id":"test-client","accord-spotify-access-token":"test-access",
    "accord-spotify-token-expires":String(Date.now()+3600_000),
  });
  const reply=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json",...headers}});
  const service=createCollectionServices({
    storage:disk,session:storage(),pageUrl:"https://example.test/pwa/",
    spotifyTiming:{now:()=>tick,wait:ms=>{tick+=ms;}},
    fetch:async(url)=>{
      const id=new URL(url).pathname.split("/").at(-1); urls.push(id);
      if(id===sid2&&attempt2++===0)return reply({error:{message:"rate-limited"}},429,{"Retry-After":"60"});
      return reply({id,images:[{width:640,height:640,url:"https://i.scdn.co/image/"+id}]});
    },
  });
  const rows=[sid,sid2].map(id=>({id,link:"https://open.spotify.com/album/"+id,revision:"1",cover:{kind:"catalog",width:160,height:160}}));
  const batch=createLinkedCoverBatch({
    cache:{
      readCatalogReference:async id=>refs.get(id)??null,
      updateLinkedReference:async(id,url,expected,current)=>{
        assert.equal(refs.get(id)??null,expected);
        if(!current())return false;
        refs.set(id,url);return true;
      },
    },
    read:service.linkedCatalogCover,
    measure:async()=>({width:640,height:640}),current:id=>rows.find(r=>r.id===id),
    pausedUntil:()=>Number(disk.getItem("accord-spotify-rate-limit-until-v1")),now:()=>tick,
  });
  const opts={signal:new AbortController().signal};
  const first=await batch.run(rows,opts);
  assert.deepEqual(first,{status:"paused",until:64_000,written:1,deferred:["Spotify"]});
  assert.deepEqual(urls,[sid,sid2]);assert.equal(refs.size,1);
  assert.deepEqual(await batch.run(rows,opts),{status:"paused",until:64_000,written:0,deferred:["Spotify"]});assert.equal(urls.length,2);
  tick=64_000;
  assert.deepEqual(await batch.run(rows,opts),{status:"complete",written:1});
  assert.deepEqual(urls,[sid,sid2,sid2]);assert.equal(refs.size,2);
});
test("unavailable Spotify leaves two other exact providers able to complete",async()=>{
  const {createLinkedCoverBatch}=await import("./album-cover-linked-queue.mjs");
  const rows=[
    {id:sid,link:"https://open.spotify.com/album/"+sid,revision:"1"},
    {id:"tidal:8",link:"https://tidal.com/browse/album/8",revision:"1"},
    {id:"qobuz:123",link:"https://play.qobuz.com/album/123",revision:"1"}
  ];
  const accepted=[];
  const batch=createLinkedCoverBatch({
    cache:{readCatalogReference:async()=>null,updateLinkedReference:async(id,url,_expect,current)=>{
      assert(current());accepted.push({id,url});return true;
    }},
    read:async edition=>{
      if(edition.provider==="spotify")throw Object.assign(Error("Account unavailable"),{coverReason:"session_missing"});
      return {id:edition.id,image:edition.provider==="tidal"?"https://resources.tidal.com/images/test/640x640.jpg":"https://static.qobuz.com/images/test.jpg"};
    },
    measure:async()=>({width:640,height:640}),current:id=>rows.find(r=>r.id===id),pausedUntil:()=>null,
  });
  assert.deepEqual(await batch.run(rows,{signal:new AbortController().signal}),{status:"partial",written:2,unavailable:["Spotify"]});
  assert.deepEqual(accepted.map(x=>x.id),["tidal:8","qobuz:123"]);
});
test("read-only TIDAL check refuses expired token and other album IDs before any request",async()=>{
  const {service,calls,disk}=setup("spotify",()=>{throw Error("network not expected");});
  assert.equal(await service.linkedCatalogCover({provider:"tidal",id:"tidal:8"},{checkOnly:true}),null);
  disk.setItem("accord-tidal-token-v1",JSON.stringify({
    clientId:"tidal-client",access_token:"test-access",refresh_token:"test-refresh",expires:1
  }));
  await assert.rejects(service.linkedCatalogCover({provider:"tidal",id:"tidal:1550545"},{checkOnly:true}),/da rinnovare/);
  assert.equal(calls.length,0);
});
test("read-only TIDAL check does not repeat the GET after a transient server error",async()=>{
 const {service,calls}=setup("spotify",()=>new Response("{}",{status:503}));
 // Inject an actual 503 separately; the setup helper otherwise wraps JSON.
 const disk=storage({"accord-music-service-v1":"spotify","accord-tidal-client-id-v1":"tidal-client",
 "accord-tidal-token-v1":JSON.stringify({clientId:"tidal-client",access_token:"test",expires:Date.now()+3600_000})});
 let liveAttempts=0;
 const readOnly=createCollectionServices({storage:disk,session:storage(),pageUrl:"https://example.test/pwa/",fetch:async(url,options)=>{
   liveAttempts++;assert.match(url,/\/users\/me$/);assert.equal(options.method,"GET");
   return new Response("{}",{status:503});
 }});
 await assert.rejects(readOnly.linkedCatalogCover({provider:"tidal",id:"tidal:1550545"},{checkOnly:true}));
 assert.equal(liveAttempts,1);assert.equal(calls.length,0);assert.equal(service.provider,"spotify");
});
test("profile failures cannot mislabel an edition as missing",async()=>{
  for(const [provider,id] of [["spotify",sid],["tidal","tidal:8"],["qobuz","qobuz:abc"]]){
    const {service,calls}=setup(provider,u=>u.pathname.endsWith("/users/me")
      ? {data:{attributes:{country:"IT"}}}
      : new Response("{}",{status:404}));
    await assert.rejects(service.linkedCatalogCover({provider,id}),{status:404,scope:"linked-album"});
    assert.equal(calls.length,provider==="tidal"?2:1);
  }
  const {service,calls}=setup("tidal",()=>new Response("{}",{status:404}));
  await assert.rejects(service.linkedCatalogCover({provider:"tidal",id:"tidal:8"}),{status:404,scope:"catalog-profile"});
  assert.equal(calls.length,1);
});
test("linked TIDAL renews an expired existing session while Spotify is selected, without switching",async()=>{
  for(const selected of ["spotify","qobuz"]){
    const {service,calls,disk}=setup(selected,(u,options)=>{
      if(u.origin==="https://auth.tidal.com"){
        assert.equal(options.method,"POST");
        assert.equal(options.body.get("grant_type"),"refresh_token");
        return {access_token:"renewed",expires_in:3600};
      }
      assert.equal(options.headers.Authorization,"Bearer renewed");
      if(u.pathname==="/v2/users/me")return {data:{attributes:{country:"IT"}}};
      return {data:[]};
    });
    disk.setItem("accord-tidal-token-v1",JSON.stringify({
      clientId:"tidal-client",access_token:"expired",refresh_token:"fixture-refresh",expires:1
    }));
    assert.equal(await service.linkedCatalogCover({provider:"tidal",id:"tidal:8"}),null);
    assert.deepEqual(calls.map(u=>u.pathname),["/v1/oauth2/token","/v2/users/me","/v2/albums"]);
    assert.equal(service.provider,selected);
    assert.equal(JSON.parse(disk.getItem("accord-tidal-token-v1")).access_token,"renewed");
  }
});
test("linked TIDAL discards a renewal arriving after account revision changes",async()=>{
  const {service,calls,disk}=setup("spotify",(u,options,storage)=>{
    assert.equal(u.pathname,"/v1/oauth2/token");
    storage.setItem("accord-music-auth-revision-v1","changed-by-other-context");
    return {access_token:"stale",expires_in:3600};
  });
  const prior=JSON.stringify({
    clientId:"tidal-client",access_token:"expired",refresh_token:"fixture-refresh",expires:1
  });
  disk.setItem("accord-tidal-token-v1",prior);
  await assert.rejects(service.linkedCatalogCover({provider:"tidal",id:"tidal:8"}),/cambiato/);
  assert.equal(disk.getItem("accord-tidal-token-v1"),prior);
  assert.equal(calls.length,1);
});
test("linked Spotify can renew an expired existing session while TIDAL is selected",async()=>{
  const {service,calls,disk}=setup("tidal",(u,options)=>{
    if(u.origin==="https://accounts.spotify.com"){
      assert.equal(options.method,"POST");
      assert.equal(options.body.get("grant_type"),"refresh_token");
      return {access_token:"renewed",expires_in:3600};
    }
    assert.equal(options.headers.Authorization,"Bearer renewed");
    return {id:sid,images:[]};
  });
  disk.setItem("accord-spotify-token-expires","1");
  disk.setItem("accord-spotify-refresh-token","fixture-refresh");
  assert.equal(await service.linkedCatalogCover({provider:"spotify",id:sid}),null);
  assert.deepEqual(calls.map(u=>u.pathname),["/api/token","/v1/albums/"+sid]);
  assert.equal(service.provider,"tidal");
});

test("linked Spotify retries an early 401 once using the existing refresh while TIDAL stays selected",async()=>{
  const {service,calls,disk}=setup("tidal",(u,options,storage)=>{
    storage.removeItem("accord-spotify-request-at-v1");
    if (u.pathname==="/api/token"){
      assert.equal(options.body.get("grant_type"),"refresh_token");
      return {access_token:"renewed",expires_in:3600};
    }
    assert.equal(u.pathname,"/v1/albums/"+sid);
    if(options.headers.Authorization==="Bearer test-access")return new Response(null,{status:401});
    assert.equal(options.headers.Authorization,"Bearer renewed");
    return {id:sid,images:[{width:640,height:640,url:"https://i.scdn.co/image/big"}]};
  });
  disk.setItem("accord-spotify-refresh-token","fixture-refresh");
  assert.deepEqual(await service.linkedCatalogCover({provider:"spotify",id:sid}),{id:sid,image:"https://i.scdn.co/image/big"});
  assert.deepEqual(calls.map(u=>u.pathname),["/v1/albums/"+sid,"/api/token","/v1/albums/"+sid]);
  assert.equal(service.provider,"tidal");
});

for(const mode of ["denied","repeat401","alreadyRenewed","accountChanged","noRefresh"]){
  test("linked Spotify bounded renewal: "+mode,async()=>{
    const {service,calls,disk}=setup("tidal",(u,options,storage)=>{
      storage.removeItem("accord-spotify-request-at-v1");
      if (u.pathname==="/api/token"){
        if(mode==="accountChanged")storage.setItem("accord-music-auth-revision-v1","changed");
        return {access_token:"renewed",expires_in:3600};
      }
      return new Response(null,{status:mode==="denied"?403:401});
    });
    if(mode!=="noRefresh")disk.setItem("accord-spotify-refresh-token","fixture-refresh");
    if(mode==="alreadyRenewed")disk.setItem("accord-spotify-token-expires","1");
    await assert.rejects(service.linkedCatalogCover({provider:"spotify",id:sid}),
      mode==="accountChanged"?/Account cambiato/:{status:mode==="denied"?403:401});
    assert.equal(calls.filter(u=>u.pathname==="/api/token").length,["denied","noRefresh"].includes(mode)?0:1);
    assert.equal(calls.filter(u=>u.pathname.startsWith("/v1/albums/")).length,mode==="repeat401"?2:1);
    if(mode==="accountChanged")assert.equal(disk.getItem("accord-spotify-access-token"),"test-access");
  });
}

for(const site of ["profile","album","refused","noRefresh","checkOnly","repeat401","alreadyRenewed"]){
  test("linked TIDAL bounded renewal for "+site,async()=>{
    const exact=site==="checkOnly"?"1550545":"8";
    const {service,calls,disk}=setup("spotify",(u,options)=>{
      if(u.pathname==="/v1/oauth2/token"){
        assert.equal(options.body.get("grant_type"),"refresh_token");
        return {access_token:"renewed",expires_in:3600};
      }
      const bearer=options.headers.Authorization;
      if(u.pathname==="/v2/users/me"){
        if(site!=="album"&&(bearer==="Bearer test-access"||["repeat401","alreadyRenewed"].includes(site)))
          return new Response(null,{status:site==="refused"?403:401});
        return {data:{attributes:{country:"IT"}}};
      }
      assert.equal(u.pathname,"/v2/albums");
      assert.equal(u.searchParams.get("filter[id]"),exact);
      if(site==="album"&&bearer==="Bearer test-access")return new Response(null,{status:401});
      assert.equal(bearer,"Bearer renewed");
      return {data:[]};
    });
    const saved=JSON.parse(disk.getItem("accord-tidal-token-v1"));
    if(site!=="noRefresh")saved.refresh_token="fixture-refresh";
    if(site==="alreadyRenewed")saved.expires=1;
    disk.setItem("accord-tidal-token-v1",JSON.stringify(saved));
    const lookup=service.linkedCatalogCover({provider:"tidal",id:"tidal:"+exact},{checkOnly:site==="checkOnly"});
    if(["profile","album"].includes(site))assert.equal(await lookup,null);
    else await assert.rejects(lookup,new RegExp("HTTP "+(site==="refused"?403:401)));
    assert.equal(calls.filter(u=>u.pathname==="/v1/oauth2/token").length,
      ["profile","album","repeat401","alreadyRenewed"].includes(site)?1:0);
    assert.equal(calls.filter(u=>u.pathname==="/v2/albums").length,site==="album"?2:site==="profile"?1:0);
    assert.equal(service.provider,"spotify");
  });
}

test("Spotify distinguishes an explicitly rejected session refresh without leaking its body",async()=>{
  const {service,calls,disk}=setup("tidal",u=>{
    assert.equal(u.pathname,"/api/token");
    return new Response(JSON.stringify({error:"invalid_grant",error_description:"not for display"}),{status:400});
  });
  disk.setItem("accord-spotify-token-expires","1");
  disk.setItem("accord-spotify-refresh-token","fixture-refresh");
  await assert.rejects(service.linkedCatalogCover({provider:"spotify",id:sid}),
    e=>e.coverReason==="renewal_rejected"&&!e.message.includes("not for display"));
  assert.equal(calls.length,1);
});

test("linked Spotify reuses a correctly bound active session with an old same-origin callback",async()=>{
  const {service,calls,disk}=setup("tidal",u=>{
    assert.equal(u.pathname,"/v1/albums/"+sid);
    return {id:sid,images:[{width:640,height:640,url:"https://i.scdn.co/image/big"}]};
  });
  disk.setItem("accord-spotify-redirect-uri","https://example.test/");
  assert.deepEqual(await service.linkedCatalogCover({provider:"spotify",id:sid}),{id:sid,image:"https://i.scdn.co/image/big"});
  assert.throws(()=>service.settings("spotify"),/Redirect Spotify diverso/);
  assert.equal(service.provider,"tidal");
  assert.equal(calls.length,1);
});

test("linked Spotify refresh sends no callback and still enforces the bound client",async()=>{
  const {service,calls,disk}=setup("tidal",(u,options)=>{
    if(u.pathname==="/api/token"){
      assert.equal(options.body.get("grant_type"),"refresh_token");
      assert.equal(options.body.get("client_id"),"test-client");
      assert.equal(options.body.has("redirect_uri"),false);
      return {access_token:"new-fixture-access",expires_in:3600};
    }
    assert.equal(u.pathname,"/v1/albums/"+sid);
    return {id:sid,images:[{width:640,height:640,url:"https://i.scdn.co/image/big"}]};
  });
  disk.setItem("accord-spotify-redirect-uri","https://example.test/");
  disk.setItem("accord-spotify-token-expires","1");
  disk.setItem("accord-spotify-refresh-token","fixture-refresh");
  disk.setItem("accord-spotify-token-client-id","other-fixture-client");
  await assert.rejects(service.linkedCatalogCover({provider:"spotify",id:sid}),/Client ID Spotify cambiato/);
  assert.equal(calls.length,0);
  disk.setItem("accord-spotify-token-client-id","test-client");
  assert.deepEqual(await service.linkedCatalogCover({provider:"spotify",id:sid}),{id:sid,image:"https://i.scdn.co/image/big"});
  assert.equal(calls.length,2);
});

test("Linked Spotify distinguishes missing access, changed client and a failed renewal",async()=>{
  for(const [fixture,reason] of [
    ["missing","session_missing"],["client","session_mismatch"],["busy","renewal_unavailable"],
  ]){
    const {service,calls,disk}=setup("tidal",u=>{
      assert.equal(u.pathname,"/api/token");
      return new Response("raw private error should never be shown",{status:503});
    });
    disk.setItem("accord-spotify-token-expires","1");
    if(fixture==="client")disk.setItem("accord-spotify-token-client-id","other");
    if(fixture==="busy")disk.setItem("accord-spotify-refresh-token","fixture-refresh");
    await assert.rejects(service.linkedCatalogCover({provider:"spotify",id:sid}),
      e=>e.coverReason===reason&&!e.message.includes("raw private error"));
    assert.equal(calls.length,fixture==="busy"?1:0);
    assert.equal(service.provider,"tidal");
  }
});

test("preflight traverses a large collection in stable order with bounded concurrency",async()=>{
  const {prepareCoverRows}=await import("./album-cover-linked-queue.mjs");
  const rows=Array.from({length:360},(_,id)=>({id,cover:null}));
  let live=0,peak=0,progress=[];
  await prepareCoverRows(rows,{signal:new AbortController().signal,onProgress:(i,n)=>progress.push([i,n]),
    prepare:async row=>{
      live++;peak=Math.max(peak,live);
      await Promise.resolve();
      live--;
      return {width:row.id+1,height:512,kind:"catalog"};
    }});
  assert.equal(peak,4);
  assert.deepEqual(progress[0],[1,360]);assert.deepEqual(progress.at(-1),[360,360]);
  assert.ok(rows.every((row,i)=>row.cover.width===i+1));
});

test("preflight preserves an unresponsive existing cover and still measures following rows",async()=>{
  const {prepareCoverRows}=await import("./album-cover-linked-queue.mjs");
  const rows=Array.from({length:6},(_,id)=>({id,cover:null}));
  const keepAlive=setTimeout(()=>{},100);
  try{
    await prepareCoverRows(rows,{signal:new AbortController().signal,inspectTimeout:10,
      prepare:row=>row.id===0?new Promise(()=>{}):{kind:"catalog",width:512,height:512}});
    assert.deepEqual(rows[0].cover,{kind:"unmeasured"});
    assert.equal(rows[5].cover.width,512);
  }finally{clearTimeout(keepAlive);}
});

test("stopping preflight interrupts outstanding work and never starts another row",async()=>{
  const {prepareCoverRows}=await import("./album-cover-linked-queue.mjs");
  const controller=new AbortController(),starts=[];
  const rows=Array.from({length:9},(_,id)=>({id,cover:null}));
  const pending=prepareCoverRows(rows,{signal:controller.signal,prepare(row){
    starts.push(row.id);return new Promise(()=>{});
  }});
  controller.abort();
  await assert.rejects(pending,{name:"AbortError"});
  assert.deepEqual(starts,[0,1,2,3]);assert.ok(rows.every(r=>r.cover===null));
});

test("an explicitly associated edition updates the original album card using its own provider ID",async()=>{
  const {createLinkedCoverBatch}=await import("./album-cover-linked-queue.mjs");
  const row={id:sid,editionId:"tidal:8",link:"https://tidal.com/browse/album/8",revision:"with-associated-tidal",cover:{kind:"catalog",width:160,height:160}};
  const attempts=[],updates=[],changes=[];
  let current=row;
  const cache={readCatalogReference:async()=>({url:null,sourceId:null}),
    updateLinkedReference:async(id,url,expected,guard,sourceId)=>{
      if(!guard())return false;
      updates.push([id,url,sourceId]);return true;
    }};
  const batch=createLinkedCoverBatch({cache,read:async edition=>{
    attempts.push(edition);return {id:"tidal:8",image:"https://resources.tidal.com/images/sample.png"};
  },measure:async()=>({width:640,height:640}),current:()=>current,pausedUntil:()=>0});
  assert.equal((await batch.run([row],{signal:new AbortController().signal,onChange:x=>changes.push(x.albumId)})).written,1);
  assert.equal(attempts[0].id,"tidal:8");
  assert.deepEqual(updates,[[sid,"https://resources.tidal.com/images/sample.png","tidal:8"]]);
  assert.deepEqual(changes,[sid]);
  current={...row,revision:"association-removed",link:"https://open.spotify.com/album/"+sid};
  assert.equal((await batch.run([{...row,revision:"fresh-attempt"}],{signal:new AbortController().signal})).written,0);
});

const coverFixture=(id,linkage,files)=>({data:[{type:"albums",id,relationships:{coverArt:{data:linkage}}}],
  ...(files?{included:[{type:"artworks",id:"cover-1",attributes:{files}}]}:{})});
const artRef={type:"artworks",id:"cover-1"};
const artFile={href:"https://resources.tidal.com/images/test/640x640.jpg",meta:{width:640,height:640}};
test("targeted TIDAL rerun follows only declared artwork and reuses the successful country for distinct albums",async()=>{
 const {service,calls}=setup("spotify",u=>{
   if(u.pathname==="/v2/users/me")return{data:{attributes:{country:"IT"}}};
   assert.equal(u.searchParams.get("countryCode"),"IT");
   if(u.pathname==="/v2/artworks/cover-1")return{data:{...artRef,attributes:{files:[artFile]}}};
   assert.equal(u.pathname,"/v2/albums");
   const id=u.searchParams.get("filter[id]");return coverFixture(id,artRef,id==="82"?[artFile]:null);
 });
 const coverReadScope={targeted:true};
 assert.equal((await service.linkedCatalogCover({provider:"tidal",id:"tidal:81"},{coverReadScope})).image,artFile.href);
 assert.equal((await service.linkedCatalogCover({provider:"tidal",id:"tidal:82"},{coverReadScope})).image,artFile.href);
 assert.deepEqual(calls.map(x=>x.pathname),["/v2/users/me","/v2/albums","/v2/artworks/cover-1","/v2/albums"]);
 assert.equal(service.provider,"spotify");
});
for(const kind of ["whole-collection","wrong-album","no-link","two-links","bad-link","already-small","wrong-artwork","missing-artwork","auth-changed"]){
 test("exact artwork boundary: "+kind,async()=>{
  const {service,calls}=setup("spotify",(u,_o,disk)=>{
   if(u.pathname==="/v2/users/me")return{data:{attributes:{country:"IT"}}};
   if(u.pathname==="/v2/albums"){
    const id=kind==="wrong-album"?"999":"81";
    const refs=kind==="two-links"?[artRef,{...artRef,id:"cover-2"}]:kind==="bad-link"?{...artRef,id:"../cover"}:kind==="no-link"?null:artRef;
    return coverFixture(id,refs,kind==="already-small"?[{...artFile,meta:{width:300,height:300}}]:null);
   }
   assert.equal(u.pathname,"/v2/artworks/cover-1");
   if(kind==="missing-artwork")return new Response("{}",{status:404});
   if(kind==="auth-changed")disk.setItem("accord-music-auth-revision-v1","changed");
   return{data:{...artRef,id:kind==="wrong-artwork"?"cover-2":"cover-1",attributes:{files:[artFile]}}};
  });
  const result=service.linkedCatalogCover({provider:"tidal",id:"tidal:81"},{coverReadScope:{targeted:kind!=="whole-collection"}});
  if(kind==="auth-changed")await assert.rejects(result,/cambiato/);
  else assert.equal(await result,null);
  assert.equal(calls.length,["wrong-artwork","missing-artwork","auth-changed"].includes(kind)?3:2);
 });
}
test("a new batch, account revision or token never inherits TIDAL country",async()=>{
 const {service,calls,disk}=setup("spotify",u=>{
  if(u.pathname==="/v2/users/me")return {data:{attributes:{country:disk.getItem("test-country")??"IT"}}};
  return coverFixture(u.searchParams.get("filter[id]"),artRef,[artFile]);
 });
 const coverReadScope={targeted:true}, lookup=(id,scope=coverReadScope)=>service.linkedCatalogCover({provider:"tidal",id:"tidal:"+id},{coverReadScope:scope});
 await lookup("81"); await lookup("82");
 disk.setItem("test-country","US");disk.setItem("accord-music-auth-revision-v1","new");
 await lookup("83");
 disk.setItem("test-country","FR");disk.setItem("accord-tidal-token-v1",JSON.stringify({clientId:"tidal-client",access_token:"new-token",expires:Date.now()+3600_000}));
 await lookup("84");await lookup("85",{targeted:true});
 assert.equal(calls.filter(x=>x.pathname==="/v2/users/me").length,4);
 assert.deepEqual(calls.filter(x=>x.pathname==="/v2/albums").map(x=>x.searchParams.get("countryCode")),["IT","IT","US","FR","FR"]);
});
