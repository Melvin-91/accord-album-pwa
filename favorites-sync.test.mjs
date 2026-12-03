import test from "node:test";
import assert from "node:assert/strict";
import {favoriteDocument,readFavoriteDocument,reconcileFavorites,trackFavoriteEdits,favoritePending} from "./favorites-sync.mjs";
const ids=["a","b","c"];
const rev=()=>crypto.randomUUID();
const row=(id,wanted)=>({id,wanted,revision:rev()});
const edit=(id,wanted,base=null)=>({id,wanted,base});
const merge=(opts={})=>reconcileFavorites({activeIds:ids,...opts});
test("legacy local favorites merge without reviving a shared tombstone",()=>{
 const removed=row("a",false), remote=row("b",true);
 const r=merge({localIds:["a","c"],remoteRecords:[removed,remote]});
 assert.deepEqual(r.ids,["b","c"]);assert.deepEqual(r.records[0],removed);
 assert.deepEqual(readFavoriteDocument(favoriteDocument(r.records)),r.records);
});
test("concurrent offline removal wins; re-add after reading tombstone succeeds",()=>{
 const start=row("a",true);
 const removed=merge({localIds:[],base:[start],localIntents:[edit("a",false,start.revision)],remoteRecords:[start]});
 const stale=merge({localIds:["a"],base:[start],localIntents:[edit("a",true,start.revision)],remoteRecords:removed.records});
 assert.deepEqual(stale.ids,[]);assert.deepEqual(stale.records,removed.records);
 const readd=merge({localIds:["a"],base:removed.records,localIntents:[edit("a",true,removed.records[0].revision)],remoteRecords:removed.records});
 assert.deepEqual(readd.ids,["a"]);
 const opposite=merge({localIds:[],base:[start],localIntents:[edit("a",false,start.revision)],remoteRecords:readd.records});
 assert.deepEqual(opposite.ids,[]);
});
test("different album edits are merged, no-op and lost-response retry are idempotent",()=>{
 const a=row("a",true), b=row("b",true);
 const first=merge({localIds:["a"],base:[],localIntents:[edit("a",true)],remoteRecords:[b]});
 assert.deepEqual(first.ids,["a","b"]);
 assert.deepEqual(merge({localIds:["a"],base:[],localIntents:[edit("a",true)],remoteRecords:first.records}),first);
 assert.deepEqual(merge({localIds:first.ids,base:first.records,remoteRecords:first.records}),first);
});
test("first offline toggle twice records removal, unknown local list never overrides remote tombstone",()=>{
 const state={preferences:{favoriteIds:[]}};
 const added={...state,preferences:{favoriteIds:["a"]}};
 added.favoriteIntents=trackFavoriteEdits(state,added);
 const removed={...added,preferences:{favoriteIds:[]}};
 removed.favoriteIntents=trackFavoriteEdits(added,removed);
 assert.deepEqual(removed.favoriteIntents,[edit("a",false)]);
 assert.equal(favoritePending(removed),true);
 const result=merge({localIds:[],localIntents:removed.favoriteIntents});
 assert.equal(result.records[0].wanted,false);
 assert.deepEqual(merge({localIds:["a"],remoteRecords:result.records}).ids,[]);
});
test("merge duplicates carries remote favorite to survivor and tombstones removed ID",()=>{
 const b=row("b",true);
 const r=merge({activeIds:["a","c"],deletedIds:["b"],mergeIntents:[{from:["b"],to:"a"}],remoteRecords:[b]});
 assert.deepEqual(r.ids,["a"]);assert.equal(r.records.find(x=>x.id==="b").wanted,false);
 const removed=row("a",false);
 const kept=merge({activeIds:["a","c"],deletedIds:["b"],mergeIntents:[{from:["b"],to:"a"}],remoteRecords:[b,removed]});
 assert.deepEqual(kept.ids,[]);assert.deepEqual(kept.records[0],removed);
});
test("invalid or truncated archive fails closed and absent albums cannot be newly favored",()=>{
 const a=row("a",true);
 assert.throws(()=>merge({base:[a],remoteRecords:[]}),/incompleto/);
 assert.throws(()=>readFavoriteDocument({format:"accord-album-favorites",version:99,records:[]}),/non supportato/);
 assert.throws(()=>favoriteDocument([a,a]),/non valido/);
 assert.deepEqual(merge({activeIds:["b"],localIds:["a"],localIntents:[edit("a",true)]}).ids,[]);
});

test("unapplied remote favorite survives repeated sync and later album recovery",()=>{
 const remote=row("b",true);
 const first=merge({activeIds:["a"],remoteRecords:[remote]});
 assert.deepEqual(first.ids,[]);assert.deepEqual(first.records,[remote]);
 assert.equal(favoritePending({favoriteBase:first.records,preferences:{favoriteIds:first.ids},albums:[{id:"a"}]}),false);
 const second=merge({activeIds:["a"],previousActiveIds:["a"],localIds:first.ids,base:first.records,remoteRecords:first.records});
 assert.deepEqual(second,first);
 const restored=merge({activeIds:["a","b"],previousActiveIds:["a"],localIds:second.ids,base:second.records,remoteRecords:second.records});
 assert.deepEqual(restored.ids,["b"]);assert.deepEqual(restored.records,[remote]);
});
test("unapplied favorite is preserved alongside unrelated explicit local removal",()=>{
 const remote=row("b",true), applied=row("a",true);
 const r=merge({activeIds:["a"],previousActiveIds:["a"],base:[applied,remote],remoteRecords:[applied,remote],localIds:[],localIntents:[edit("a",false,applied.revision)]});
 assert.equal(r.records.find(x=>x.id==="a").wanted,false);
 assert.deepEqual(r.records.find(x=>x.id==="b"),remote);
});
test("legacy removal still applies to an actually selected favorite",()=>{
 const applied=row("a",true);
 const r=merge({activeIds:["a"],previousActiveIds:["a"],base:[applied],remoteRecords:[applied],localIds:[]});
 assert.equal(r.records[0].wanted,false);assert.deepEqual(r.ids,[]);
});
test("explicit removal and confirmed album deletion still create tombstones",()=>{
 const remote=row("b",true);
 const explicit=merge({activeIds:["a"],previousActiveIds:["a"],base:[remote],remoteRecords:[remote],localIntents:[edit("b",false,remote.revision)]});
 assert.equal(explicit.records[0].wanted,false);
 const deleted=merge({activeIds:["a"],previousActiveIds:["a"],base:[remote],remoteRecords:[remote],deletedIds:["b"]});
 assert.equal(deleted.records[0].wanted,false);
});
test("remote tombstone is not resurrected by later album recovery",()=>{
 const old=row("b",true), removed=row("b",false);
 const r=merge({activeIds:["a","b"],previousActiveIds:["a"],base:[old],remoteRecords:[removed],localIds:[]});
 assert.deepEqual(r.records,[removed]);assert.deepEqual(r.ids,[]);
});
