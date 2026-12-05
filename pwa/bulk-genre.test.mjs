import test from "node:test";
import assert from "node:assert/strict";
import {createCollectionStore,COLLECTION_KEY} from "./collection-store.mjs";
const album=(i,fields={})=>({id:"tidal:"+i,name:"Album "+i,artist:"Artista",url:"https://tidal.com/browse/album/"+i,year:"2000",status:"queued",rating:null,genres:["Metal"],primary_genre:"Metal",notes:"",collections:[],tags:[],cover_sha256:null,...fields});
function fixture(records){
 const data=new Map([[COLLECTION_KEY,JSON.stringify({albums:records,base:records})]]);
 const counts={writes:0};
 return {counts,disk:{getItem:k=>data.get(k)??null,setItem:(k,v)=>{counts.writes++;data.set(k,v)},removeItem:k=>data.delete(k)}};
}
test("genre draft is read-only and writes only missing normalized genres in one atomic save",()=>{
 const a=album(1,{genres:["Metal","Progressive Rock"],notes:"Originale",tags:["Tag"]}),b=album(2,{genres:[],primary_genre:""}),c=album(3);
 const {counts,disk}=fixture([a,b,c]),store=createCollectionStore(disk);
 const ids=[a.id,b.id,b.id,c.id],draft=store.bulkGenreSnapshot(ids,"  progressive  rock  ");
 assert.deepEqual(draft.rows.map(x=>[x.id,x.existing]),[[a.id,true],[b.id,false],[c.id,false]]);
 assert.equal(counts.writes,0);
 ids.pop();assert.throws(()=>{draft.rows[0].existing=false},TypeError);
 store.update(c.id,{notes:"Modifica indipendente",rating:4});
 counts.writes=0;
 assert.equal(store.applyBulkGenre(draft),2);
 assert.equal(counts.writes,1);
 assert.deepEqual(store.state.albums,[a,{...b,genres:["progressive rock"],primary_genre:"progressive rock"},
  {...c,genres:["Metal","progressive rock"],notes:"Modifica indipendente",rating:4}]);
 assert.deepEqual(store.state.base,[a,b,c]);
 assert.equal(store.applyBulkGenre(store.bulkGenreSnapshot([a.id,b.id,c.id],"PROGRESSIVE ROCK")),0);
 assert.equal(counts.writes,1);
});
test("genre draft rejects invalid limits, unknown selection, forged confirmation, and stale genre/identity",()=>{
 const a=album(1),b=album(2),c=album(3,{genres:Array.from({length:20},(_,i)=>"Genere "+i),primary_genre:"Genere 0"});
 for(const change of [s=>s.update(b.id,{genres:["Metal","Jazz"]}),s=>s.update(b.id,{name:"Nuova edizione"}),s=>s.remove([b.id])]){
  const {disk}=fixture([a,b]),store=createCollectionStore(disk);
  const draft=store.bulkGenreSnapshot([a.id,b.id],"Rock");
  change(store);const before=disk.getItem(COLLECTION_KEY);
  assert.throws(()=>store.applyBulkGenre(draft),/cambiati/);assert.equal(disk.getItem(COLLECTION_KEY),before);
 }
 const {disk,counts}=fixture([a,b,c]),store=createCollectionStore(disk);
 assert.throws(()=>store.applyBulkGenre({}),/non valida/);
 for(const label of [" ","x".repeat(81),"genere\u200b"])assert.throws(()=>store.bulkGenreSnapshot([a.id],label),/genere valido/);
 assert.throws(()=>store.bulkGenreSnapshot([a.id,"unknown"],"Rock"),/non è più presente/);
 assert.throws(()=>store.bulkGenreSnapshot([a.id,c.id],"Rock"),/20 generi/);
 assert.equal(store.applyBulkGenre(store.bulkGenreSnapshot([c.id],"Genere 0")),0);
 assert.equal(counts.writes,0);
});
test("genre modification leaves other tabs' changes and failed local writes intact",()=>{
 const a=album(1),b=album(2),{disk}=fixture([a,b]),store=createCollectionStore(disk);
 const draft=store.bulkGenreSnapshot([a.id,b.id],"Rock"),before=disk.getItem(COLLECTION_KEY);
 const write=disk.setItem;disk.setItem=()=>{throw new Error("Quota exceeded")};
 const memory=store.state;
 assert.throws(()=>store.applyBulkGenre(draft),/Quota exceeded/);
 assert.equal(store.state,memory);assert.equal(disk.getItem(COLLECTION_KEY),before);
 disk.setItem=write;
 createCollectionStore(disk).update(b.id,{notes:"Altra scheda"});
 const other=disk.getItem(COLLECTION_KEY);
 assert.throws(()=>store.applyBulkGenre(draft),/altra scheda/);
 assert.equal(disk.getItem(COLLECTION_KEY),other);
});
