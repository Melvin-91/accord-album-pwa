import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
const read=p=>readFileSync(new URL(p,import.meta.url),"utf8");
const scout=existsSync(new URL("suite-style.mjs",import.meta.url));
const blob=s=>createHash("sha1").update("blob "+Buffer.byteLength(s)+"\0").update(s).digest("hex");
// Baseline of canonical common source, checked in both apps. Update both tests
// in the same coordinated change after reviewing the actual equivalent surfaces.
// This is an initial source gate, not evidence that the whole UI is identical.
const canonical={
  "suite.css": "bb3af5ccdcfff85b1f47531036c4feecc4a7cfd1",
  "suite-accessibility.mjs": "e150ea680736c05dd5f6d0781c0a0fea4e677f71",
  "suite-interactions.mjs": "c89e44df86fcf106494c20c5586dc5469fb85b40",
  "suite-switch.mjs": "12578bd7a170e1d1cfe12eb2b343bd54cf09e237",
  "command-icons.mjs": "b07c58cb2a064804e211da8f667b2bd183e55cd1"
};
test("P0: shared source byte identity against coordinated baseline",()=>{
 const css=scout?JSON.parse(read("suite-style.mjs").match(/export const suiteStyle=(.*);/s)[1]):read("suite.css");
 assert.equal(blob(css),canonical["suite.css"]);
 for(const name of ["suite-accessibility.mjs","suite-interactions.mjs"])assert.equal(blob(read(name)),canonical[name],name);
 const sw=read("suite-switch.mjs"),source=scout?sw.slice(0,sw.indexOf("export const suiteSwitchScript=")):sw;
 // Scout appends its literal after a blank separator; accept only canonical bytes.
 assert.ok(blob(source)===canonical["suite-switch.mjs"]||blob(source.trimEnd()+"\n")===canonical["suite-switch.mjs"],"suite-switch source");
 if(!scout)assert.equal(blob(read("command-icons.mjs")),canonical["command-icons.mjs"]);
 else{
  const literal=(path,name)=>JSON.parse(read(path).match(new RegExp("export const "+name+"=(.*);","s"))[1]);
  const strip=s=>s.replace(/^export /gm,"").trim();
  assert.ok(literal("suite-accessibility-script.mjs","suiteAccessibilityScript").includes(strip(read("suite-accessibility.mjs"))));
  assert.ok(literal("suite-switch.mjs","suiteSwitchScript").includes(strip(source)));
  const icons=literal("suite-icons.mjs","suiteIconScript");
  const canonicalIcons=icons.slice(0,icons.lastIndexOf("installCommandIcons(document);")).trimEnd().replace(/^function (commandIconName|commandIconElement|decorateCommandIcons|installCommandIcons)\(/gm,"export function $1(")+"\n";
  assert.equal(blob(canonicalIcons),canonical["command-icons.mjs"]);
 }
 const shell=read(scout?"worker.mjs":"index.html");
 assert.ok(shell.includes('aria-label="Navigazione principale"'));
});

test("P0: equivalent browsing labels and update control",()=>{
 const shell=read(scout?"worker.mjs":"index.html");
 const ui=read(scout?"simple-ui.mjs":"collection-app.mjs");
 const home=scout?ui:shell;
 for(const label of ["Cerca titolo o artista","Filtri attivi","Azzera filtri","Mostra risultati","Supporto","Vinile","Chiudi"])assert.ok(home.includes(label),label);
 assert.ok(ui.includes("Nessun album corrisponde ai filtri."));
 assert.ok(home.includes("Mostra altri risultati"));
 assert.ok(home.includes("suite-active-filters"));
 if(scout){
  const update=read("update-ui.mjs");
  assert.ok(update.includes('aria-label="Aggiorna PWA" data-command-icon="download">Aggiorna</button>'));
  assert.ok(update.includes('export const updateStyle="";'));
  assert.ok(!update.includes("app-update-version"));
  assert.ok(ui.includes('search.autocomplete="off"'));
 }else{
  assert.ok(shell.includes('aria-label="Aggiorna PWA" data-command-icon="download"'));
  assert.ok(shell.includes('id="empty" class="empty-state" role="status" aria-live="polite"'));
 }
});

test("P0: advanced settings disclosure has explicit canonical layout",()=>{
 const css=scout?JSON.parse(read("suite-style.mjs").match(/export const suiteStyle=(.*);/s)[1]):read("suite.css");
 assert.ok(css.includes('[data-accord-suite] .suite-settings-advanced>summary{min-height:48px;justify-content:space-between;padding:8px 0}'));
});

test("P0: catalog feedback and advanced hover share the same canonical primitive",()=>{
 const css=scout?JSON.parse(read("suite-style.mjs").match(/export const suiteStyle=(.*);/s)[1]):read("suite.css");
 assert.ok(css.includes('[data-accord-suite] .suite-catalog-feedback{margin:0}'));
 assert.ok(css.includes('[data-accord-suite] .suite-settings-advanced>summary:hover{color:var(--accent-hover)}'));
 const source=read(scout?"simple-ui.mjs":"index.html");
 assert.ok(source.includes('suite-catalog-feedback'));
 const ui=read(scout?"simple-ui.mjs":"collection-app.mjs");
 for(const name of ["Supporti in wishlist","Acquisti Scout","Spesa totale","Prezzi noti","suite-stat-metric","suite-stat-grid"])assert.ok(ui.includes(name),name);
});

test("P0: shared information panel and catalog result action",()=>{
 const ui=read(scout?"simple-ui.mjs":"collection-app.mjs");
 assert.ok(ui.includes("suiteInformation("));
 assert.ok(read("suite-interactions.mjs").includes('dialog.classList.add("suite-panel","suite-information")'));
 const css=scout?JSON.parse(read("suite-style.mjs").match(/export const suiteStyle=(.*);/s)[1]):read("suite.css");
 assert.ok(css.includes(':root[data-accord-suite] .suite-catalog-card>button.primary-action{min-height:44px;padding:10px 12px;font-size:.875rem;line-height:1.4}'));
});

test("P0: catalog metadata occupies the available line width",()=>{
 const css=scout?JSON.parse(read("suite-style.mjs").match(/export const suiteStyle=(.*);/s)[1]):read("suite.css");
 assert.ok(css.includes('[data-accord-suite] .suite-catalog-card .catalog-line>div{min-width:0;flex:1}'));
});

test("P0: comparison table and selection controls share their contract",()=>{
 const css=scout?JSON.parse(read("suite-style.mjs").match(/export const suiteStyle=(.*);/s)[1]):read("suite.css");
 assert.ok(css.includes('.suite-comparison-table :is(th,td){min-width:125px;padding:8px 10px;border:1px solid var(--line)'));
 assert.ok(css.includes('label.suite-comparison-choice{display:flex;align-items:center;gap:12px;min-height:44px'));
 const source=read(scout?"simple-ui.mjs":"edition-comparison.mjs");
 for(const name of ["suite-comparison-table","suite-table-scroll","Dettaglio"])assert.ok(source.includes(name),name);
 if(scout){assert.ok(source.includes('if(previousRetry)previousRetry.disabled=true'));assert.ok(source.includes('field("artist","Artista",item?.artist||"","search").required=true'))}else assert.ok(read("album-association.mjs").includes("check suite-comparison-choice"));
});
