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
 queueWishIntent("Artist","Album","CD",true);queueWishIntent("Artist","Album","Vinyl",true);queueWishIntent("Artist","Album","CD",false);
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
