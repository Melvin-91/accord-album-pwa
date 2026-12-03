import test from "node:test";import assert from "node:assert/strict";import {sortRows,collectionStats,listeningCandidates,scoutLink} from "./album-qol-v2.mjs";
const rows=[{id:"1",name:"B",artist:"A",genres:["Metal"],album:{rating:4,year:2020,status:"queued"},physical:{cd:true}},{id:"2",name:"A",artist:"B",genres:[],album:{rating:2,year:2000},physical:{vinyl:true}}];
test("sort and collection stats",()=>{assert.equal(sortRows(rows,"rating",true)[0].id,"1");assert.equal(sortRows(rows,"title")[0].id,"2");assert.equal(collectionStats(rows).cd,1);assert.equal(collectionStats(rows).vinyl,1);assert.equal(listeningCandidates(rows,{"1":120000},3).length,1);assert(new URL(scoutLink("A","B","CD")).hash.includes("format=CD"))});

import {importIntent,scoutSnapshot} from "./album-qol-v2.mjs";
test("explicit Scout purchase and private snapshot",()=>{assert.deepEqual(importIntent("#purchase=1&artist=A&album=B&format=CD"),{artist:"A",title:"B",cd:true,vinyl:false});assert.equal(importIntent("#purchase=1&artist=A&album=B&format=X"),null);assert.equal(scoutSnapshot({format:"music-wishlist-personal-backup",version:1,wishlist:[{artist:"A",album:"B",format:"CD"}],purchases:[{purchase_total:12.30}]}).spend,12.30);assert.throws(()=>scoutSnapshot({wishlist:[]}))});

import {personalCards,readScoutPersonal,validPersonalCover} from "./album-qol-v2.mjs";
test("export personal artwork only and read Scout without writes",async()=>{const data=personalCards(rows,{});assert.equal(data.cards.length,2);assert(!("cover" in data.cards[0]));assert(!validPersonalCover("https://x"));let calls=0;const r=await readScoutPersonal("test",async(url,opts)=>{calls++;assert.equal(opts.headers.Authorization,"Bearer test");assert(url.includes("music-wishlist-monitor/contents/"));return Response.json(url.includes("wishlist.json")?[{artist:"A",album:"B",format:"CD"}]:[])});assert.equal(r.rows.length,1);assert.equal(calls,2)});

test("new local addition dates are sortable; old unknown dates stay unknown; listening can filter rating",()=>{assert.equal(sortRows(rows,"added",true,{}, {},{"2":100})[0].id,"2");assert.equal(listeningCandidates(rows,{},0,4).length,1)});

import {removePersonalCover} from "./album-qol-v2.mjs";
test("personal cover removal commits only after persistence succeeds",()=>{
 const covers={"artist|album":"fixture","other|album":"other"};
 let writes=0,stored=null;
 const storage={setItem(key,value){assert.equal(key,"accord-qol:personal-art");writes++;stored=JSON.parse(value)}};
 const next=removePersonalCover(covers,"artist|album",storage);
 assert.deepEqual(next,{"other|album":"other"});
 assert.deepEqual(stored,next);
 assert.deepEqual(covers,{"artist|album":"fixture","other|album":"other"});
 assert.equal(writes,1);
 assert.throws(()=>removePersonalCover(covers,"artist|album",{setItem(){throw Error("fixture storage denied")}}),/fixture storage denied/);
 assert.equal(covers["artist|album"],"fixture");
 assert.deepEqual(removePersonalCover(next,"artist|album",storage),next);
});

import {savePersonalCover} from "./album-qol-v2.mjs";
test("personal cover save is atomic, validated and bounded",()=>{
 const cover="data:image/jpeg;base64,/9j/AA==",old={"other|album":cover};let stored=null;
 const storage={setItem(key,value){assert.equal(key,"accord-qol:personal-art");stored=JSON.parse(value)}};
 const next=savePersonalCover(old,"artist|album",cover,storage);
 assert.deepEqual(next,{...old,"artist|album":cover});assert.deepEqual(stored,next);assert.equal(old["artist|album"],undefined);
 assert.throws(()=>savePersonalCover(old,"artist|album","invalid",storage),/Immagine non leggibile/);
 assert.throws(()=>savePersonalCover(old,"artist|album",cover,{setItem(){throw Error("denied")}}),/Impossibile salvare/);
 assert.throws(()=>savePersonalCover({large:"x".repeat(1200000)},"artist|album",cover,storage),/Archivio copertine/);
 assert.equal(old["artist|album"],undefined);
});

import {commitPersonalCover,coverEditionSearch,previewPersonalCovers,readPersonalCovers,PERSONAL_ART_KEY} from "./album-qol-v2.mjs";
test("cover manager stores only the chosen local image and protects concurrent entries",()=>{
 const first="data:image/jpeg;base64,/9j/AA==", fresh="data:image/jpeg;base64,/9j/AQ==";
 let raw=JSON.stringify({"artist|album":first}),writes=0;
 const storage={getItem(key){assert.equal(key,PERSONAL_ART_KEY);return raw;},setItem(key,value){assert.equal(key,PERSONAL_ART_KEY);raw=value;writes++;}};
 const opened=readPersonalCovers(storage);
 raw=JSON.stringify({...opened,"other|album":first});
 assert.throws(()=>commitPersonalCover(storage,"artist|album",opened["artist|album"],"https://example.test/cover.jpg"),/non leggibile/);
 assert.equal(writes,0);
 assert.deepEqual(commitPersonalCover(storage,"artist|album",opened["artist|album"],fresh),{"artist|album":fresh,"other|album":first});
 assert.equal(writes,1);
 assert.throws(()=>commitPersonalCover(storage,"artist|album",opened["artist|album"],null),/cambiata/);
 assert.deepEqual(commitPersonalCover(storage,"artist|album",fresh,null),{"other|album":first});
 assert.deepEqual(commitPersonalCover(storage,"artist|album",null,null),{"other|album":first});
 assert.equal(writes,2);
 raw="{broken";
 assert.throws(()=>commitPersonalCover(storage,"artist|album",null,first),/Nessun dato modificato/);
 assert.equal(raw,"{broken"); assert.equal(writes,2);
});

test("cover previews are bounded, skip invalid files and do not persist",async()=>{
 const a={name:"Prima.png",size:9}, b={name:"Seconda.webp",size:16};
 const picture="data:image/jpeg;base64,/9j/AA==";
 let decoded=0;
 const result=await previewPersonalCovers([a,b],async (file)=>{decoded++;if(file===b)throw Error("malformed image");return picture;});
 assert.deepEqual(result,{previews:[{name:"Prima.png",data:picture}],rejected:1});
 assert.equal(decoded,2);
 await assert.rejects(previewPersonalCovers([a,a,a,a],async()=>{decoded++;return picture;}),/3 immagini/);
 await assert.rejects(previewPersonalCovers([{...a,size:10000000},{...b,size:9000000}],async()=>{decoded++;return picture;}),/18 MB/);
 assert.equal(decoded,2);
});

test("cover catalog link uses a fixed MusicBrainz destination and escapes album text",()=>{
 const url=new URL(coverEditionSearch('Artista & Co','Titolo "Speciale"'));
 assert.equal(url.origin,"https://musicbrainz.org");
 assert.equal(url.pathname,"/search");
 assert.deepEqual([...url.searchParams.keys()], ["query","type","method"]);
 assert.equal(url.searchParams.get("type"),"release");
 assert.equal(url.searchParams.get("method"),"advanced");
 assert.equal(url.searchParams.get("query"),'release:"Titolo \\"Speciale\\"" AND artist:"Artista & Co"');
 assert.equal(coverEditionSearch("", "Titolo"),null);
});

test("Scout backup counts explicit zero prices as known, not missing or invalid values",()=>{
 const prices=[0,12.34,undefined,null,-1,"5",1.01,NaN,Infinity];
 const data={format:"music-wishlist-personal-backup",version:1,wishlist:[],purchases:prices.map((purchase_total,i)=>({artist:"Fixture",album:"Record "+i,format:i%2?"CD":"Vinyl",purchase_total}))};
 const stats=scoutSnapshot(data);assert.equal(stats.purchases,9);assert.equal(stats.known,3);assert.equal(stats.spend,13.35);
 const free=scoutSnapshot({...data,purchases:[{format:"CD",purchase_total:0}]});assert.equal(free.known,1);assert.equal(free.spend,0);
 const missing=scoutSnapshot({...data,purchases:[{format:"CD",purchase_total:null}]});assert.equal(missing.known,0);assert.equal(missing.spend,0);
});
