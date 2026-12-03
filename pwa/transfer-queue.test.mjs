import test from "node:test";
import assert from "node:assert/strict";
import {sendTransfer,pendingTransfers,acknowledgeTransfers} from "./transfer-queue.mjs";
test("reciprocal mailboxes preserve formats, receipts and concurrent sends",async t=>{
  const remote={version:1,sent:[],received:[]};
  let own,revision=0,conflict=true;
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    const peer=url.includes("/music-wishlist-monitor");
    if(!url.includes("/contents/")) return Response.json({private:true});
    if(opts.method==="PUT"){
      assert.equal(peer,false);
      if(conflict){conflict=false;return new Response(null,{status:409})}
      const data=JSON.parse(opts.body);
      if(own)assert.equal(data.sha,String(revision));
      own=JSON.parse(Buffer.from(data.content,"base64").toString());revision++;
      return Response.json({});
    }
    const box=peer?remote:own;
    return box?Response.json({sha:String(revision),content:Buffer.from(JSON.stringify(box)).toString("base64")}):new Response(null,{status:404});
  });
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>k.endsWith("owner")?"Melvin-91":"test"}});
  t.after(()=>delete globalThis.localStorage);
  await sendTransfer("Artista","È", "CD");
  await sendTransfer("artista","È", "CD");
  await sendTransfer("Artista","È", "Vinyl");
  assert.equal(own.sent.length,2);
  remote.sent.push({...own.sent[0],id:crypto.randomUUID()});
  const rows=await pendingTransfers();
  assert.equal(rows.length,1);
  await acknowledgeTransfers(rows);await acknowledgeTransfers(rows);
  assert.deepEqual(await pendingTransfers(),[]);
  assert.equal(own.received.length,1);
});

test("offline wish intent is persistent and last explicit choice replaces previous choice",async t=>{
 const {queueWishIntent,localWishIntents}=await import("./transfer-queue.mjs");
 const storage=new Map();Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}});
 t.after(()=>delete globalThis.localStorage);
 await queueWishIntent("Artist","Album","CD",true);await queueWishIntent("Artist","Album","Vinyl",true);await queueWishIntent("Artist","Album","CD",false);
 assert.equal(localWishIntents().length,2);assert.equal(localWishIntents().find(x=>x.format==="CD").wanted,false);assert.equal(localWishIntents().find(x=>x.format==="Vinyl").wanted,true);
});


const {reconcileScoutTransfers,scoutSupportKey,physicalTouchKeys,readScoutOrigins,sealScoutOrigins}=await import("./transfer-queue.mjs");
const fakeAlbum={artist:"Fixture Artist",name:"Fixture Record"};
const cd={artist:fakeAlbum.artist,title:fakeAlbum.name,cd:true,vinyl:false};
const both={...cd,vinyl:true};
const vinyl={...cd,cd:false,vinyl:true};
const purchase=(format="CD")=>({id:crypto.randomUUID(),artist:fakeAlbum.artist,album:fakeAlbum.name,format,automatic:true});
const cancel=(p,extras={})=>({id:crypto.randomUUID(),artist:p.artist,album:p.album,format:p.format,cancelled:true,purchase_ids:[p.id],...extras});
const apply=(physical,rows,origins=[],extra={})=>reconcileScoutTransfers({physical,rows,origins,albums:[fakeAlbum],...extra});
test("prior possession is preserved; Scout-created possession alone is removed",()=>{
 const p=purchase(),c=cancel(p);
 const existed=apply([both],[p]);
 assert.equal(existed.records[0].origin,"preexisting");
 const kept=apply(existed.physical,[c],existed.records);
 assert.deepEqual(kept.physical,[both]);assert.deepEqual(kept.confirmed,[c]);
 const added=apply([vinyl],[p]);
 assert.equal(added.records[0].origin,"added");
 const removed=apply(added.physical,[c],added.records);
 assert.deepEqual(removed.physical,[vinyl]);assert.deepEqual(removed.confirmed,[c]);
});
test("legacy receipts, missing provenance and uncertain identity never remove possession",()=>{
 const p=purchase(), c=cancel(p,{confirmedPurchase:true});
 assert.deepEqual(apply([both],[c]).physical,[both]);assert.deepEqual(apply([both],[c]).confirmed,[]);
 const keep=apply([both],[{...c,decision:"keep"}]);
 assert.deepEqual(keep.physical,[both]);assert.equal(keep.confirmed.length,1);
 const remove=apply([both],[{...c,decision:"remove"}]);
 assert.deepEqual(remove.physical,[vinyl]);assert.equal(remove.confirmed.length,1);
 const ambiguous=apply([both],[{...c,decision:"remove"}],[],{albums:[fakeAlbum,{...fakeAlbum}]});
 assert.deepEqual(ambiguous.physical,[both]);assert.equal(ambiguous.confirmed.length,0);
});
test("retry after lost receipt never re-adds or removes an independently changed format",()=>{
 const p=purchase(), c=cancel(p), first=apply([vinyl],[p]);
 const repeat=apply(first.physical,[p],first.records);
 assert.deepEqual(repeat.records,first.records);assert.deepEqual(repeat.confirmed,[p]);
 const cancelled=apply(first.physical,[c],first.records);
 const readded=apply([both],[c],cancelled.records,{touched:[scoutSupportKey(cd.artist,cd.title,"CD")]});
 assert.deepEqual(readded.physical,[both]);assert.deepEqual(readded.confirmed,[c]);
 assert.deepEqual(apply([vinyl],[p],first.records,{touched:[scoutSupportKey(cd.artist,cd.title,"CD")]}).physical,[vinyl]);
});
test("independent edits and older client writes make added provenance uncertain, other format does not",async()=>{
 const p=purchase(), c=cancel(p), first=apply([vinyl],[p]);
 const key=scoutSupportKey(cd.artist,cd.title,"CD");
 assert.deepEqual(physicalTouchKeys([vinyl],[both]),[key]);
 assert.deepEqual(apply([both],[c],first.records,{touched:[key]}).confirmed,[]);
 const other=apply([both],[c],first.records,{touched:[scoutSupportKey(cd.artist,cd.title,"Vinyl")]});
 assert.deepEqual(other.physical,[vinyl]);
 const doc=await sealScoutOrigins({music:{updated_at:"fixture"},physical:[both],extensions:{extra:{ok:true}}},first.records);
 assert.equal((await readScoutOrigins(doc)).trusted,true);
 doc.music.updated_at="legacy change";
 const stale=await readScoutOrigins(doc);assert.equal(stale.trusted,false);
 assert.deepEqual(apply([both],[c],stale.records,{trusted:stale.trusted}).confirmed,[]);
 assert.deepEqual(doc.extensions.extra,{ok:true});
});
test("a newer purchase protects against stale cancellation; new purchase after resolved cancellation works",()=>{
 const p=purchase(), c=cancel(p), first=apply([],[p]), newer=purchase();
 const overlapping=apply(first.physical,[newer],first.records);
 assert.equal(overlapping.records.find(r=>r.id===p.id).origin,"unknown");
 assert.deepEqual(apply(overlapping.physical,[c],overlapping.records).confirmed,[]);
 const resolved=apply(first.physical,[c],first.records);
 const again=apply(resolved.physical,[newer],resolved.records);
 assert.equal(again.records.find(r=>r.id===newer.id).origin,"added");
 assert.equal(apply(again.physical,[cancel(newer)],again.records).physical[0].cd,false);
});
test("cancellation referencing a different album, format, or missing claim cannot remove owned CD",()=>{
 const p=purchase(),first=apply([],[p]),c=cancel(p);
 for(const row of [{...c,purchase_ids:[crypto.randomUUID()]},{...c,purchase_ids:[p.id,crypto.randomUUID()]},{...c,format:"Vinyl"}]){
  const current=apply([both],[row],first.records);
  assert.deepEqual(current.physical,[both]);assert.equal(current.confirmed.length,0);
 }
});

// Synthetic mailbox only: no real account, no network.
test("wish flush defers before PUT, resumes and never discards a newer choice",async t=>{
 const {queueWishIntent,localWishIntents,flushWishIntents}=await import("./transfer-queue.mjs");
 const storage=new Map([["accord-album-owner","Melvin-91"],["accord-album-token","fixture"]]);
 Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}});
 t.after(()=>delete globalThis.localStorage);
 let allow=true,phase="peer-block",own={version:1,sent:[],received:[]},writes=0,revision=0;
 const remote={version:1,sent:[],received:[]};
 t.mock.method(globalThis,"fetch",async(url,opts)=>{
  const peer=url.includes("/music-wishlist-monitor");
  if(!url.includes("/contents/"))return Response.json({private:true});
  if(opts.method==="PUT"){
   assert.equal(peer,false);writes++;
   if(phase==="conflict"){phase="own-block";return new Response(null,{status:409})}
   own=JSON.parse(Buffer.from(JSON.parse(opts.body).content,"base64").toString());revision++;
   if(phase==="during-put"){await queueWishIntent("Artist","Album","CD",false);allow=false}
   return Response.json({});
  }
  if(peer&&phase==="peer-block")allow=false;
  if(!peer&&phase==="own-block")allow=false;
  if(peer&&phase==="replace"){phase="idle";await queueWishIntent("Artist","Album","CD",false)}
  return Response.json({sha:String(revision),content:Buffer.from(JSON.stringify(peer?remote:own)).toString("base64")});
 });
 const guard=()=>allow;
 await queueWishIntent("Artist","Album","CD",true);await queueWishIntent("Artist","Album","Vinyl",true);
 assert.equal(await flushWishIntents(guard),false);assert.equal(writes,0);assert.equal(localWishIntents().length,2);
 allow=true;phase="own-block";assert.equal(await flushWishIntents(guard),false);assert.equal(writes,0);assert.equal(localWishIntents().length,2);
 allow=true;phase="conflict";assert.equal(await flushWishIntents(guard),false);assert.equal(writes,1);assert.equal(localWishIntents().length,2);
 allow=true;phase="replace";assert.equal(await flushWishIntents(guard),true);assert.equal(own.sent.length,1);assert.equal(own.sent[0].format,"Vinyl");assert.equal(localWishIntents().length,1);assert.equal(localWishIntents()[0].wanted,false);
 phase="during-put";assert.equal(await flushWishIntents(guard),true);assert.equal(localWishIntents().length,1);assert.equal(localWishIntents()[0].wanted,false);
 allow=true;phase="idle";assert.equal(await flushWishIntents(guard),true);assert.equal(localWishIntents().length,0);assert.equal(own.sent.length,2);
 assert.equal(own.sent.find(x=>x.format==="CD").wanted,false);assert.equal(own.sent.find(x=>x.format==="Vinyl").wanted,true);
});

test("Web Locks serialize outbox mutations separately from the non-waiting network flush",async()=>{
 const {withWishLock}=await import("./transfer-queue.mjs");
 const held=new Set(),pending=new Map();
 const locks={async request(name,options,callback){
  if(held.has(name)&&options.ifAvailable)return callback(null);
  while(held.has(name))await new Promise(resolve=>{const waiters=pending.get(name)||[];waiters.push(resolve);pending.set(name,waiters)});
  held.add(name);try{return await callback({name})}finally{held.delete(name);for(const resolve of pending.get(name)||[])resolve();pending.delete(name)}
 }};
 let release;const trace=[];
 const first=withWishLock("wish-flush",async()=>{trace.push("first");await new Promise(r=>release=r);trace.push("complete")},{locks});
 assert.equal(await withWishLock("wish-flush",()=>assert.fail("parallel PUT"),{locks,ifAvailable:true}),false);
 await withWishLock("wish-outbox",()=>trace.push("local choice"),{locks});
 let unlock;const local=withWishLock("wish-outbox",async()=>{trace.push("local 1");await new Promise(r=>unlock=r)},{locks});
 const second=withWishLock("wish-outbox",()=>trace.push("local 2"),{locks});
 assert.deepEqual(trace,["first","local choice","local 1"]);unlock();await Promise.all([local,second]);release();await first;
 assert.deepEqual(trace,["first","local choice","local 1","local 2","complete"]);
});

test("causal wishlist heads retain removal after receipt and distinguish formats",async()=>{
 const {reconcileWishHead,wishObservation}=await import("./transfer-queue.mjs");
 const record={artist:"Fixture",album:"Record",format:"CD"},id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
 const box={version:1,sent:[],received:[]};
 const add={...record,id:id(1),wanted:true},remove={...record,id:id(2),wanted:false};
 assert.equal(reconcileWishHead(box,add),"accepted");
 assert.equal(reconcileWishHead(box,remove),"accepted");
 box.sent=[];box.received=[remove.id];
 assert.equal(reconcileWishHead(box,{...add,id:id(3)}),"conflict");
 assert.equal(reconcileWishHead(box,{...add,id:id(4),format:"Vinyl"}),"accepted");
 const observation=wishObservation(record.artist,record.album,record.format,{rows:[],albumHeads:box.wish_heads,scoutHeads:[]});
 assert.deepEqual(observation.album,[remove.id]);
 assert.equal(reconcileWishHead(box,{...add,id:id(5),wish_base:observation}),"accepted");
 assert.equal(box.wish_heads.length,2);
});

test("observation includes a removal already visible as pending and no other format",async()=>{
 const {wishObservation}=await import("./transfer-queue.mjs");
 const row={artist:"Fixture",album:"Record",format:"CD",id:"11111111-1111-4111-8111-111111111111",wanted:false};
 const result=wishObservation(row.artist,row.album,row.format,{rows:[row],pending:[row,{...row,format:"Vinyl",id:"22222222-2222-4222-8222-222222222222"}]});
 assert.deepEqual(result,{album:[row.id],scout:[row.id],observed:true});
});

test("adopting an old received removal persists its head before pruning",async()=>{
 const {reconcileWishHead}=await import("./transfer-queue.mjs");
 const row={artist:"Fixture",album:"Record",format:"CD",id:"11111111-1111-4111-8111-111111111111",wanted:false};
 const box={version:1,sent:[row],received:[]};
 assert.equal(reconcileWishHead(box,row),"accepted");
 box.sent=[];
 assert.deepEqual(box.wish_heads,[row]);
 assert.equal(reconcileWishHead(box,{...row,id:"22222222-2222-4222-8222-222222222222",wanted:true}),"conflict");
});

test("wishlist Unicode identity follows Scout casefold, tokens and punctuation fallback",async()=>{
 const {wishIdentity,wishText,reconcileWishHead}=await import("./transfer-queue.mjs");
 for(const [a,b] of [["Straße","STRASSE"],["Σίσυφος","ΣΊΣΥΦΟΣ"],["ＡＢＣ","abc"],["Cafe\u0301","Café"],["Ꭰ","ꭰ"],["ﬃ","ffi"],["Rock—Metal","rock metal"]])assert.equal(wishText(a),wishText(b));
 assert.notEqual(wishText("!!!"),wishText("???"));assert.notEqual(wishText("A_B"),wishText("A B"));
 const row={artist:"Straße",album:"ＣＤ",format:"CD",id:"11111111-1111-4111-8111-111111111111",wanted:false};
 const box={version:1,sent:[],received:[]};assert.equal(reconcileWishHead(box,row),"accepted");
 assert.equal(reconcileWishHead(box,{...row,artist:"STRASSE",album:"CD",id:"22222222-2222-4222-8222-222222222222",wanted:true}),"conflict");
 assert.notEqual(wishIdentity(row),wishIdentity({...row,format:"Vinyl"}));
});

test("legacy stale add cannot replace an unacknowledged removal during pruning",async()=>{
 const {adoptLegacyWishRows}=await import("./transfer-queue.mjs");
 const removal={artist:"Straße",album:"Record",format:"CD",id:"11111111-1111-4111-8111-111111111111",wanted:false};
 const stale={...removal,artist:"STRASSE",id:"22222222-2222-4222-8222-222222222222",wanted:true};
 const manual={artist:"Straße",album:"Record",format:"CD",id:"33333333-3333-4333-8333-333333333333"};
 const box={version:1,sent:[stale,manual],received:[],wish_heads:[removal]};
 adoptLegacyWishRows(box,[]);
 assert.deepEqual(box.sent,[manual,removal]);
 assert.equal(box.wish_heads[0].rejected,stale.id);
 adoptLegacyWishRows(box,[removal.id]);
 assert.deepEqual(box.sent,[manual]);assert.equal(box.wish_heads[0].wanted,false);
});
test("punctuation fallback matches Python whitespace semantics",async()=>{
 const {wishText}=await import("./transfer-queue.mjs");
 assert.equal(wishText("\u0085!!!\u0085"),wishText("!!!"));
 assert.notEqual(wishText("\ufeff!!!"),wishText("!!!"));
});
