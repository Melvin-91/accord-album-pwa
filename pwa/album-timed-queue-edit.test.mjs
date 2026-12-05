import test from "node:test";
import assert from "node:assert/strict";
import {editTimedQueue,readTimedQueue,saveTimedQueue,TIMED_QUEUE_KEY as key} from "./album-next-listen.mjs";
const initial=["tidal:1","tidal:2","tidal:3"];
const snapshot=ids=>JSON.stringify({version:1,ids});
test("editing the timed queue is pure, boundary-safe and never removes its last entry",()=>{
 const copy=initial.slice();
 assert.deepEqual(editTimedQueue(initial,1,"up"),["tidal:2","tidal:1","tidal:3"]);
 assert.deepEqual(editTimedQueue(initial,0,"down"),["tidal:2","tidal:1","tidal:3"]);
 assert.deepEqual(editTimedQueue(initial,1,"remove"),["tidal:1","tidal:3"]);
 assert.deepEqual(editTimedQueue(initial,0,"up"),initial);
 assert.deepEqual(editTimedQueue(initial,2,"down"),initial);
 assert.deepEqual(editTimedQueue(["tidal:1"],0,"remove"),["tidal:1"]);
 assert.deepEqual(initial,copy);
 for(const args of [[initial,10,"remove"],[initial,1,"bogus"],[[initial[0],initial[0]],0,"down"],[[],0,"remove"]]){
   assert.throws(()=>editTimedQueue(...args),/Coda locale non leggibile/);
 }
});
test("saving a queue edit checks the exact prior snapshot under the same lock",async()=>{
 const map=new Map([[key,snapshot(initial)],["collection","untouched"]]);
 let writes=0,locks=0;
 const disk={getItem:k=>map.get(k)??null,setItem:(k,v)=>{writes++;map.set(k,v)}};
 const lock=async(name,fn)=>{assert.equal(name,key);locks++;return fn()};
 const current=readTimedQueue(disk),draft=editTimedQueue(current.ids,2,"up");
 assert.equal(writes,0);
 await saveTimedQueue(disk,draft,current.snapshot,lock);
 assert.equal(locks,1);assert.equal(writes,1);
 assert.deepEqual(readTimedQueue(disk).ids,["tidal:1","tidal:3","tidal:2"]);
 await assert.rejects(saveTimedQueue(disk,draft,current.snapshot,lock),/altra scheda/);
 await assert.rejects(saveTimedQueue(disk,draft,current.snapshot,null),/non disponibile/);
 assert.equal(writes,1);assert.equal(map.get("collection"),"untouched");
});
