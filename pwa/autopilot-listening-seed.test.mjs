import test from "node:test";
import assert from "node:assert/strict";
import {describeAlbumSuggestions as suggest} from "./autopilot-listening-seed.mjs";
const row=(id,artist,genre,status="queued",more={})=>({id,artist,name:id,status,genres:[genre],...more});

test("uses the whole local queue, explains true affinity and gives distinct artists a turn",()=>{
 const albums=[row("liked","Faro","Prog","liked",{rating:5}),row("a1","Faro","Prog"),row("a2","Faro","Prog"),row("other","Città","Noise"),row("prog","Atlante","prog"),row("bad","Faro","Prog","queued",{rating:1})];
 const before=structuredClone(albums);
 const answer=suggest(albums,{limit:3});
 assert.deepEqual(answer.items.map(x=>x.album.id),["a1","prog","other"]);
 assert.deepEqual(answer.items.map(x=>x.reasons.map(y=>y.code)),[["artist","genres"],["genres"],["queued"]]);
 assert.equal(answer.hasTaste,true);
 assert.deepEqual(albums,before);
});
test("favorites and true durations count; unknown or too long remain visible as counts",()=>{
 const albums=[row("same","Faro","Prog"),row("missing","Città","Jazz"),row("short","Atlante","Prog"),row("long","Alto","Jazz")];
 const answer=suggest(albums,{favoriteIds:["same"],durations:{same:1800000,short:1200000,long:4000000},minutes:30});
 assert.deepEqual(answer.items.map(x=>x.album.id),["same","short"]);
 assert.deepEqual(answer.items[0].reasons,[{code:"favorite"}]);
 assert.equal(answer.missingDuration,1);
 assert.equal(answer.overTime,1);
 assert.equal(answer.hasTaste,false);
});
test("missing taste is explicit, out-of-range and ambiguous identities are not inferred",()=>{
 const albums=[row("dup","X","NA"),row("dup","Y","NA"),row("d","Z","Noise","disliked",{rating:5}),row("q","Z","Noise","queued",{rating:80}),null];
 const answer=suggest(albums);
 assert.deepEqual(answer.items.map(x=>x.album.id),["q"]);
 assert.deepEqual(answer.items[0].reasons,[{code:"queued"}]);
 assert.throws(()=>suggest(albums,{minutes:0}),/non valide/);
});
test("an explicit candidate scope and minimum rating do not limit the evidence seen by the profile",()=>{
 const albums=[row("evidence","Faro","Prog","liked",{rating:5}),row("a","Faro","Prog","queued",{rating:4.5}),row("b","Faro","Prog","queued",{rating:3.5}),row("c","Faro","Prog")];
 const answer=suggest(albums,{candidateIds:new Set(["a","b","c"]),minRating:4});
 assert.deepEqual(answer.items.map(x=>x.album.id),["a"]);
 assert.deepEqual(answer.items[0].reasons.map(x=>x.code),["artist","genres","ownRating"]);
 assert.equal(suggest(albums,{candidateIds:new Set()}).items.length,0);
});
