import test from "node:test";
import assert from "node:assert/strict";
import { createCollectionStore } from "./collection-store.mjs";
import { RECOVERY_KEY, openAlbumRecoveryStorage, recoveryDestination, exportAlbumMusic,
  inspectAlbumMusic, restoreAlbumMusic } from "./album-music-backup.mjs";

const album = { id:"tidal:1", artist:"Prova", name:"Disco", url:"https://tidal.com/browse/album/1",
  year:"2002", status:"liked", rating:4.5, genres:["Rock"], primary_genre:"Rock",
  tags:["live"], collections:["test"], notes:"Nota personale", cover_sha256:"a".repeat(64) };
const physical = [{artist:"Prova", title:"Disco", cd:true, vinyl:true}];
const ref = "76df3287-6cda-33eb-8e9a-044b5e15ffdd";
const fixture = {
 "accord-album-pwa-v1":JSON.stringify({albums:[album],physical,preferences:{favoriteIds:[album.id]},favoriteIntents:[{id:album.id}],scoutPhysicalTouched:["test"]}),
 "accord-music-edition-links-v1":JSON.stringify({[album.id]:{qobuz:{id:"qobuz:100",name:"Ristampa",source:JSON.stringify([album.id,album.artist,album.name])}}}),
 "accord-listening-album-durations-v1":'{"tidal:1":120003}',
 "accord-qol:personal-art":'{"prova|disco":"data:image/jpeg;base64,/9j/AAAA"}',
 "accord-album-cover-references-v1":JSON.stringify({[album.id]:ref}),
 "accord-album-token":"NOT_FOR_EXPORT",
 "accord-suite:desired-outbox":"NOT_FOR_EXPORT",
 "accord-library-sync-pending-v1":"NOT_FOR_EXPORT",
};
function disk(values={}) {
  const data = new Map(Object.entries(values));
  return { data, get length(){return data.size;}, key:i=>[...data.keys()][i]??null,
    getItem:k=>data.get(k)??null, setItem:(k,v)=>data.set(k,String(v)), removeItem:k=>data.delete(k) };
}
const lock = { request: async (_key, fn) => fn() };
const copy = async () => { const raw=disk(fixture); return exportAlbumMusic(createCollectionStore(raw),raw); };
test("music backup round-trips all categories through the active collection store and excludes operational data", async () => {
  const text = await copy(), data = await inspectAlbumMusic(text);
  assert.doesNotMatch(text,/NOT_FOR_EXPORT|favoriteIntents|scoutPhysicalTouched|aaaaaa/);
  const target=disk();
  await restoreAlbumMusic(target,data,recoveryDestination(target),lock);
  assert.deepEqual([...target.data.keys()],[RECOVERY_KEY]);
  const hydrated = openAlbumRecoveryStorage(target), actual=createCollectionStore(hydrated);
  assert.deepEqual(actual.state.albums,[{...album,cover_sha256:null}]);
  assert.deepEqual(actual.state.preferences.favoriteIds,[album.id]);
  assert.deepEqual(actual.state.physical,physical);
  assert.deepEqual(actual.durations(),data.durations);
  assert.equal(actual.links()[album.id].qobuz.id,"qobuz:100");
  assert.deepEqual(await inspectAlbumMusic(await exportAlbumMusic(actual,hydrated)),data);
});
test("truncated/tampered file, quota error and concurrent changes never produce a partial recovery", async () => {
  const original=await copy(), data=await inspectAlbumMusic(original);
  await assert.rejects(inspectAlbumMusic(original.slice(0,-12)), /non valido/);
  await assert.rejects(inspectAlbumMusic(original.replace("Nota personale","Nota cambiata")), /non valido/);
  const target=disk(), empty=recoveryDestination(target);
  target.setItem=()=>{throw new Error("Quota esaurita");};
  await assert.rejects(restoreAlbumMusic(target,data,empty,lock), /Quota/);
  assert.equal(target.data.size,0);
  target.data.set("accord-album-pwa-v1",'{"albums":[]}');
  await assert.rejects(restoreAlbumMusic(target,data,empty,lock), /cambiato/);
  assert.deepEqual([...target.data.entries()],[["accord-album-pwa-v1",'{"albums":[]}']]);
  assert.throws(()=>restoreAlbumMusic(target,data,recoveryDestination(target),lock), /vuoto/);
});
test("two simultaneous restore attempts cannot both apply", async () => {
  const data=await inspectAlbumMusic(await copy()), target=disk(), empty=recoveryDestination(target);
  let chain=Promise.resolve();
  const serial={ request(_key,fn){ const next=chain.then(fn); chain=next.catch(()=>{}); return next;} };
  const results=await Promise.allSettled([restoreAlbumMusic(target,data,empty,serial),restoreAlbumMusic(target,data,empty,serial)]);
  assert.deepEqual(results.map(r=>r.status),["fulfilled","rejected"]);
  assert.deepEqual([...target.data.keys()],[RECOVERY_KEY]);
});
test("an older tab writing raw collection after restore does not mask or erase either copy", async () => {
  const data=await inspectAlbumMusic(await copy()), target=disk();
  await restoreAlbumMusic(target,data,recoveryDestination(target),lock);
  const original=target.getItem(RECOVERY_KEY);
  target.setItem("accord-album-pwa-v1",'{"albums":[]}');
  const hydrated=openAlbumRecoveryStorage(target);
  assert.throws(()=>createCollectionStore(hydrated),/Nessun dato è stato sovrascritto/);
  assert.equal(target.getItem(RECOVERY_KEY),original);
  assert.equal(target.getItem("accord-album-pwa-v1"),'{"albums":[]}');
});
