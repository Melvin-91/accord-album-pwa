import { createLinkedCoverBatch, prepareCoverRows, matchCoverTargetList, coverRecoveryRows, keepCoverOutcome } from "./album-cover-linked-queue.mjs?v=9";
import { catalogEditions, preferredCatalog, PREFERRED_CATALOG_KEY, CATALOGS, createEditionAvailability } from "./album-catalog-priority.mjs?v=1";
import { linkedCoverPrecheck } from "./album-cover-linked.mjs?v=2";
import { abortable } from "./service-requests.mjs?v=4";
import { RECOVERY_KEY, MAX_BACKUP_BYTES, openAlbumRecoveryStorage, recoveryDestination, exportAlbumMusic, inspectAlbumMusic, backupCounts, restoreAlbumMusic } from "./album-music-backup.mjs?v=1";
import {suiteFeedback,suiteSyncState,suiteConfirm,suiteInformation,installSuiteUpdate} from "./suite-interactions.mjs?v=2";
import {readAppearance,applyAppearance,mountAppearance} from "./suite-accessibility.mjs?v=1";
import {pendingTransfers, acknowledgeTransfers, queueWishIntent, flushWishIntents, readScoutWishlist, localWishIntents, wishObservation, wishText} from "./transfer-queue.mjs?v=6";
import { exportCredentials, decryptCredentials, restoreCredentials } from "./credential-backup.mjs?v=1";
import { reconcileAlbumCards, validateAlbum } from "./core.mjs?v=54";
import { createCollectionStore, createCollectionCoverCache } from "./collection-store.mjs?v=27";
import { createCollectionSync } from "./collection-sync.mjs?v=17";
import { configureMusicAppLink, openAssociatedEditionDialog, setTidalAlbumLinkResolver,
  webMusicLink, MUSIC_LINK_TARGET_KEY } from "./music-app-links.mjs?v=8";
import { editionLink, sourceIdentity } from "./music-continuity.mjs?v=13";
import { associationUpdates, openAssociationDialog, openEditionChooser, prepareAssociations } from "./album-association.mjs?v=20";
import { LIBRARY_CHOICES_KEY, readLibraryChoices, changeLibraryChoice, manuallyUnavailable, recordAssociationChecks, libraryChoice } from "./music-library-choices.mjs?v=3";
import { openTidalPreview } from "./tidal-preview.mjs?v=2";
import { albumSearchMatch, shortReleaseKind } from "./music-suggestion-filters.mjs?v=4";
import { commandIconElement, commandIconName, installCommandIcons } from "./command-icons.mjs?v=7";
import { installSelectWheelGuard } from "./ui.mjs?v=25";
import { showEditionComparison } from "./edition-comparison.mjs?v=5";
import { initializePhysicalCollection } from "./physical-collection-ui.mjs?v=4";
import { PHYSICAL_KEY, physicalKey } from "./physical-collection.mjs?v=2";
import { RECENT_CATALOG_SEARCHES, recentCatalogSearches, rememberCatalogSearch, clearCatalogSearches, catalogSearchCorrections,
  collectionRows, collectionGenres, collectionAnomalies, statusSelectionPreview, catalogSearchFields, catalogSearchInput, catalogTransportFailure } from "./collection-qol.mjs?v=10";

import { previewTimedListeningQueue, readTimedQueue, saveTimedQueue, editTimedQueue } from "./album-next-listen.mjs?v=6";
import { describeAlbumSuggestions } from "./autopilot-listening-seed.mjs?v=1";
import {sortRows,collectionStats,importIntent,scoutIdentity,scoutSnapshot,validPersonalCover,
  PERSONAL_ART_KEY,readPersonalCovers,commitPersonalCover,previewPersonalCovers,coverEditionSearch,personalCards,readScoutPersonal} from "./album-qol-v2.mjs?v=6";
const rawAlbumStorage = window.localStorage;
const localStorage = openAlbumRecoveryStorage(rawAlbumStorage);
const albumRecoveryProfile = () => rawAlbumStorage.getItem(RECOVERY_KEY) !== null;

installCommandIcons(document);
installSelectWheelGuard(document);

const $ = (id) => document.getElementById(id);
const states = { queued: "Da ascoltare", listening: "In ascolto",
  liked: "Mi piace", neutral: "Neutro", disliked: "Non mi piace" };
const qolRead=(key,fallback)=>{try{return JSON.parse(localStorage.getItem("accord-qol:"+key))??fallback}catch{return fallback}};
const qolWrite=(key,value)=>{try{localStorage.setItem("accord-qol:"+key,JSON.stringify(value))}catch{}};
let qolReverse=!!qolRead("reverse",false),qolMulti=false;
const qolSelection=new Set();
let scoutImported=qolRead("scout-import",null),personalArt=qolRead("personal-art",{});if(!personalArt||typeof personalArt!=="object"||Array.isArray(personalArt))personalArt={};
let scoutLive=null,suiteSyncBusy=false,suitePhysicalDirty=false,suiteRefreshQueued=false,inboxBusy=false,supportActionPending=false;
let qolActionsOrigin=null,localAdded=qolRead("added-local",{});if(!localAdded||typeof localAdded!=="object"||Array.isArray(localAdded))localAdded={};
const recordLocalAdded=id=>{localAdded[id]=Date.now();qolWrite("added-local",localAdded)};
const stateIcon = (status) => commandIconElement(commandIconName(states[status]), document);
const refreshStateIcon = (label, status) => {
  const icon = label.querySelector(":scope > .command-icon");
  if (icon) icon.replaceWith(stateIcon(status));
};
const providerName = (album) => album.id.startsWith("tidal:") ? "TIDAL" : album.id.startsWith("qobuz:") ? "Qobuz" : "Spotify";
const musicServiceName = (provider) => ({ spotify: "Spotify", tidal: "TIDAL", qobuz: "Qobuz" })[provider] || "non noto";
const EDITION_LINKS_KEY = "accord-music-edition-links-v1";
const coverService=()=>preferredCatalog(localStorage);
const editionAvailability=createEditionAvailability(localStorage);
function preferredPlayback(album,preferred){
  const editions=catalogEditions(localStorage,album,preferred);
  return editions.find(edition=>!editionAvailability.has(edition.id))??null;
}
const coverProviderFromId=id=>id?.startsWith("tidal:")?"tidal":id?.startsWith("qobuz:")?"qobuz":"spotify";
function safeCoverEdition(album,provider,links){
  try{return editionLink(localStorage,album,provider,links)}
  catch{return null}
}
const DURATION_FAILURES_KEY = "accord-duration-retry-failures-v1";
const node = (tag, text = "", attributes = {}) => {
  const value = document.createElement(tag); value.textContent = text;
  Object.entries(attributes).forEach(([key, item]) => value.setAttribute(key, item));
  return value;
};
try { if(!localStorage.getItem(PREFERRED_CATALOG_KEY))localStorage.setItem(PREFERRED_CATALOG_KEY,coverService()); } catch {}
let store, sync, physicalCollection, servicesPromise, catalogAbort, durationAbort, busy = false, visibleLimit = 40, resultAlbums = [], generation = 0;
const covers = createCollectionCoverCache(indexedDB,{allowAlternate(id,sourceId){
  const album=store?.state.albums.find(item=>item.id===id);
  return !!album&&safeCoverEdition(album,coverProviderFromId(sourceId))?.id===sourceId;
}}), cards = new Map(), urls = new Map();
let resultCoverUrls = new Map();
let resultMetadata = new Map();
const comparedEditions = new Set();
let revealedAlbum = null, revealOrigin = null, quickReview = null;
const collectionFilters = (durations) => {
  const durationState = $("durationFilter").value;
  return { query: $("search").value, status: $("statusFilter").value, genre: $("genreFilter").value,
    format: $("formatFilter").value, metadata: $("metadataFilter").value, durationState,
    durations: durationState ? (durations ?? store.durations()) : undefined,
    favoritesOnly: $("favoritesFilter").checked, favoriteIds: store.state.preferences.favoriteIds || [] };
};
function revealCollectionAlbum(id, trigger = document.activeElement) {
  const album = store.state.albums.find((item) => item.id === id);
  if (!album) throw new Error("Album non più presente.");
  const card = cards.get(id)?.element || albumCard(album,
    (store.state.preferences.favoriteIds || []).includes(id), store.durations()[id], false);
  openAlbumSheet(card, album, trigger, true);
}
const catalogInputs = { artist: "catalogArtist", title: "catalogTitle", reference: "catalogReference" };
const catalogLabels = { artist: "Artista", title: "Titolo", reference: "Link/ID" };
const catalogFields = () => Object.fromEntries(Object.entries(catalogInputs).map(([key, id]) => [key, $(id).value]));

function refreshCatalogSearches() {
  const select = $("recentCatalogSearches");
  select.replaceChildren(node("option", "Scegli una ricerca, poi premi Cerca", { value: "" }));
  $("catalogCorrections").replaceChildren();
  try {
    const provider = $("catalogService").value;
    recentCatalogSearches(localStorage, provider).forEach((value) => {
      const fields = catalogSearchFields(provider, value);
      const label = typeof value === "string" ? value : Object.keys(catalogInputs)
        .filter((key) => fields[key]).map((key) => `${catalogLabels[key]}: ${fields[key]}`).join(" · ");
      select.append(node("option", label, { value: JSON.stringify(fields) }));
    });
  } catch (error) {
    const message = error.message + " Usa Svuota recenti per ripristinarle.";
    $("catalogCorrections").append(node("p", message, { role: "alert" }));
    report(message, true);
  }
}
function trustedCoverUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password
      && (host === "resources.tidal.com" || host === "static.qobuz.com"
        || host === "scdn.co" || host.endsWith(".scdn.co")
        || host === "spotifycdn.com" || host.endsWith(".spotifycdn.com"));
  } catch { return false; }
}
function report(message, error = false, state = error ? "error" : "info") {
  delete $("feedback").dataset.updateWait;
  suiteFeedback($("feedback"),message,state);
  if ($("qolActionsDialog").open) {
    const feedback = $("actionFeedback");
    feedback.hidden = false;
    suiteFeedback(feedback,message,state);
  }
  const active=[...document.querySelectorAll("dialog[open]")].at(-1);
  if(active&&active!==$("qolActionsDialog")&&active!==$("addDialog")&&!active.classList.contains("suite-update-dialog")){let status=active.querySelector("[data-suite-dialog-feedback]");if(!status){status=node("p","",{ "data-suite-dialog-feedback":"1" });active.append(status)}suiteFeedback(status,message,state)}
  if ($("addDialog").open) {
    suiteFeedback($("catalogStatus"),message,state);
  }
}
async function services() {
  if (!servicesPromise) servicesPromise = import("./collection-services.mjs?v=36")
    .then(({ createCollectionServices }) => createCollectionServices({
      storage: localStorage, session: sessionStorage, pageUrl: location.href }));
  return servicesPromise;
}
setTidalAlbumLinkResolver(localStorage, async (value) => {
  const expected = store.state, links = localStorage.getItem(EDITION_LINKS_KEY);
  const service = localStorage.getItem("accord-music-service-v1");
  const revision = localStorage.getItem("accord-music-auth-revision-v1");
  const client = await services(), settings = client.settings("tidal");
  const configuredClient = settings.clientId;
  const guard = () => {
    store.assertCurrent();
    if (store.state !== expected || localStorage.getItem(EDITION_LINKS_KEY) !== links
        || localStorage.getItem("accord-music-service-v1") !== service
        || localStorage.getItem("accord-music-auth-revision-v1") !== revision
        || client.settings("tidal").clientId !== configuredClient) {
      throw new Error("Raccolta, associazione o account cambiato: riapri il collegamento.");
    }
  };
  guard();
  if(!settings.connected||coverScanInProgress||collectionAssociationOpen)return value;
  let result;
  try {
    result = await client.resolveTidalAlbum(webMusicLink(value),{useCurrentGate:true});
  } catch (error) {
    guard();
    if (!await suiteConfirm(`Non è stato possibile verificare il collegamento TIDAL.\nAprire comunque il link originale?`)) return null;
    guard();
    return value;
  }
  guard();
  if (result.album.id !== result.original.id && !await suiteConfirm(
    `${result.original.artist} · ${result.original.name}\nL'edizione ${result.original.id.slice(6)} `
    + `non e' riproducibile in ${result.country}.\nAprire l'edizione disponibile ${result.album.id.slice(6)}? `
    + "Album, voti e associazioni restano invariati.")) return null;
  guard();
  return result.album.url;
});
// Keep presentation-only controls available while an exclusive operation owns the collection.
const browseWhileWorking = "#collectionHome, #search, #openCollectionFilters, #openCollectionTools, #collectionFilters input, #collectionFilters select, #resetCollectionFilters, #collectionFilters [data-close], #collectionTools [data-close], #qolView, [data-collection-view], #qolSort, #qolReverse, #moreAlbums, #returnToFilters";
function disable() {
  document.querySelectorAll("header button, #collectionDock button, #filters input, #filters button, #collectionFilters select, #collectionFilters input, #collectionTools button, #collectionTools select, #albumList button, #albumList select, #moreAlbums, #openQuickReview, #returnToFilters, #quickReviewDialog button, #quickReviewDialog select, #addDialog button:not([data-close]), #addDialog input, #addDialog select, #settingsDialog button:not(#cancelDurations), #settingsDialog input, #settingsDialog select")
    .forEach((element) => { element.disabled = !store || (busy && !element.matches(browseWhileWorking)); });
  physicalCollection?.setBusy(busy);
  const message = busy ? "Operazione in corso. Puoi continuare a consultare la raccolta." : "";
  if ($("collectionOperation").textContent !== message) $("collectionOperation").textContent = message;
  $("cancelCatalogSearch").hidden = !catalogAbort;
  $("cancelCatalogSearch").disabled = !catalogAbort;
  $("cancelDurations").hidden = !durationAbort;
  $("cancelDurations").disabled = !durationAbort;
}
const durationText = (milliseconds) => {
  const minutes = Math.max(1, Math.round(milliseconds / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
};
function durationFailures() {
  const saved = JSON.parse(localStorage.getItem(DURATION_FAILURES_KEY) || "{}");
  if (!saved || typeof saved !== "object" || Array.isArray(saved)
      || Object.entries(saved).some(([id, row]) => !row || row.id !== id
        || typeof row.name !== "string" || typeof row.artist !== "string"
        || !["spotify", "tidal", "qobuz"].includes(row.provider)
        || !Array.isArray(row.attemptedProviders) || typeof row.reason !== "string")) {
    throw new Error("Registro dei tentativi di durata non valido.");
  }
  return saved;
}
function saveDurationFailures(failures) {
  localStorage.setItem(DURATION_FAILURES_KEY, JSON.stringify(failures));
}
function durationFailure(album, provider, error) {
  const attemptedProviders = Array.isArray(error.durationAttempts)
    ? error.durationAttempts.filter((item) => ["spotify", "tidal", "qobuz"].includes(item)) : [provider];
  const deadlines = attemptedProviders.map((item) => Number(localStorage.getItem(`accord-${item}-cooldown-until-v1`) || 0))
    .filter((value) => Number.isFinite(value) && value > Date.now());
  const wait = Number(error.retry_after || error.retryAfter || 0);
  if (wait > 0) deadlines.push(Date.now() + wait * 1000);
  const seconds = Number(error.message.match(/attendi\s+(\d+)\s+secondi/i)?.[1] || 0);
  if (seconds > 0) deadlines.push(Date.now() + seconds * 1000);
  const record = { id: album.id, artist: album.artist, name: album.name, provider,
    attemptedProviders, reason: error.message || String(error) };
  if (deadlines.length) record.retryAt = Math.max(...deadlines);
  return record;
}
function clearDurationFailure(id) {
  const failures = durationFailures();
  if (Object.hasOwn(failures, id)) { delete failures[id]; saveDurationFailures(failures); }
}
function renderDurationFailures() {
  const container = $("durationFailures");
  container.replaceChildren();
  const saved = durationFailures(), durations = store.durations();
  const records = Object.values(saved).filter((record) =>
    store.state.albums.some((album) => album.id === record.id) && !Object.hasOwn(durations, record.id));
  container.hidden = records.length === 0;
  if (!records.length) return;
  container.append(node("h3", `Durate in sospeso · ${records.length}`));
  const retryAll = node("button", "Riprova solo i falliti",
    { type: "button", class: "secondary", "data-retry-duration": "all" });
  container.append(retryAll);
  for (const record of records) {
    const row = node("div", "", { class: "duration-failure" });
    const attempted = record.attemptedProviders.length
      ? record.attemptedProviders.map(musicServiceName).join(", ") : "nessun catalogo interrogato";
    let retry = "";
    if (record.retryAt > Date.now()) retry = ` · riprova dopo ${new Date(record.retryAt).toLocaleString("it")}`;
    row.append(node("p", `${record.artist} · ${record.name} — ${attempted}: ${record.reason}${retry}`));
    const button = node("button", "Riprova",
      { type: "button", class: "secondary", "data-retry-duration": record.id });
    row.append(button); container.append(row);
  }
}
async function updateAlbumDuration(album, client, signal, provider) {
  if (Object.hasOwn(store.durations(), album.id)) return false;
  const result = await client.albumDuration(album, { signal, withProvenance: true, provider });
  const saved = store.saveMissingDuration(album, result.duration, result.provenance);
  if (saved) clearDurationFailure(album.id);
  return saved;
}
async function runDurationRecovery(records) {
  const client = await services(), controller = new AbortController();
  const currentAlbums = new Map(store.state.albums.map((album) => [album.id, album]));
  const known = store.durations(), failures = durationFailures(), blocked = new Map();
  const targets = records.filter((record) => currentAlbums.has(record.id) && !Object.hasOwn(known, record.id));
  if (!targets.length) { $("durationStatus").textContent = "Non ci sono durate mancanti da recuperare."; return; }
  let completed = 0, index = 0;
  durationAbort = controller; disable();
  try {
    for (const record of targets) {
      if (controller.signal.aborted) break;
      const album = currentAlbums.get(record.id), provider = record.provider || client.provider;
      index += 1;
      $("durationStatus").textContent = `Durate: ${index} su ${targets.length} · ${album.name}`;
      if (blocked.has(provider)) {
        failures[album.id] = { ...durationFailure(album, provider, new Error(blocked.get(provider))),
          attemptedProviders: [] };
        saveDurationFailures(failures);
        continue;
      }
      try {
        if (await updateAlbumDuration(album, client, controller.signal, provider)) completed += 1;
      } catch (error) {
        if (controller.signal.aborted) break;
        failures[album.id] = durationFailure(album, provider, error);
        saveDurationFailures(failures);
        if (/HTTP (401|403|429)\b|attendi|limite|accesso .*non attivo/i.test(error.message)) {
          blocked.set(provider, error.message);
        }
      }
    }
  } finally {
    durationAbort = null; disable();
  }
  const remainingDurations = store.durations();
  const remaining = Object.values(durationFailures()).filter((record) =>
    currentAlbums.has(record.id) && !Object.hasOwn(remainingDurations, record.id)).length;
  const status = `${controller.signal.aborted ? "Interrotto. " : ""}${completed} durate aggiunte.`
    + (remaining ? ` ${remaining} in sospeso; puoi riprovare singolarmente o tutti i falliti.` : "");
  $("durationStatus").textContent = status;
  renderDurationFailures();
  report(status, remaining > 0);
}
function fetchAddedDuration(album) {
  recordLocalAdded(album.id);
  return (async () => {
    try {
      const client = await services();
      const saved = await updateAlbumDuration(album, client);
      if (saved) { render(); report(`Album aggiunto. Durata recuperata per ${album.name}.`); }
    } catch (error) {
      try {
        const client = await services(), failures = durationFailures();
        failures[album.id] = durationFailure(album, client.provider, error);
        saveDurationFailures(failures); renderDurationFailures();
      } catch (saveError) { report(`Durata non disponibile per ${album.name}; registro fallimenti non salvato: ${saveError.message}`, true); return; }
      report(`Album aggiunto, ma durata non disponibile per ${album.name}: ${error.message}`, true);
    }
  })();
}
async function run(action) {
  if (busy || !store || document.querySelector(".suite-update-dialog[data-update-state=working]")) return;
  busy = true; disable();
  try { await action(); }
  catch (error) { report(error.message, true); }
  finally { busy = false; render(); disable(); clearUpdateWait(); for(const p of document.querySelectorAll("[data-suite-support]"))p.refreshSupport?.(); }
}
function mutate(action) {
  if (busy || !store) { report("Raccolta occupata. Riprova tra poco.", true); return false; }
  try { action(); render(); report("Modifica salvata sul dispositivo. Sincronizza per aggiornare la raccolta condivisa."); return true; }
  catch (error) { report(error.message, true); return false; }
}
async function choice(title, content, actions, validate = () => true, signal) {
  signal?.throwIfAborted();
  const dialog = $("choiceDialog"), form = node("form", "", { method: "dialog" });
  dialog.setAttribute("aria-label", title);
  const information=actions.length===1&&actions[0][0]==="close";
  const compact=!information&&content.length>0&&content.every(el=>el?.tagName==="P")&&actions.length<=3;
  dialog.classList.toggle("suite-confirm",compact);
  dialog.classList.toggle("suite-panel",!compact);
  dialog.classList.toggle("suite-information",information);
  const footer = node("div", "", { class: "dialog-actions" });
  let panelHeading, panelBody;
  if(compact){form.append(node("h2",title),...content)}
  else{
    form.className="suite-panel-body";
    form.id="choicePanelForm";
    const heading=node("div","",{class:"dialog-heading"});
    const dismiss=node("button","",{type:"button","aria-label":"Chiudi","data-command-icon":"close"});
    dismiss.addEventListener("click",()=>dialog.close(information?"close":"cancel"));
    heading.append(node("h2",title),dismiss);
    panelHeading=heading;
    panelBody=information?node("div","",{class:"suite-panel-body"}):form;
    panelBody.append(...content);
  }
  footer.classList.toggle("suite-confirm-actions",actions.length===2);
  actions.forEach(([value, text]) => {
    const button = node("button", text, { value, type: "submit", class: value==="cancel"?"secondary":"primary-action" });
    button.addEventListener("click", (event) => { if (value !== "cancel" && !validate(value)) event.preventDefault(); });
    if(!compact)button.setAttribute("form","choicePanelForm");
    footer.append(button);
  });
  if(compact){form.append(footer);dialog.replaceChildren(form)}
  else if(information)dialog.replaceChildren(panelHeading,panelBody);
  else dialog.replaceChildren(panelHeading,panelBody,footer);
  dialog.returnValue = "cancel";
  return new Promise((resolve) => {
    const abort = () => dialog.close("cancel");
    dialog.addEventListener("close", () => {
      signal?.removeEventListener("abort", abort);
      resolve(dialog.returnValue);
    }, { once: true });
    signal?.addEventListener("abort", abort, { once: true });
    dialog.showModal();
  });
}
function comparison(album, favorite = false) {
  const card = node("article", "", { class: "comparison-card" });
  card.append(node("h3", album.name), node("p", album.artist));
  const source = resultCoverUrls.get(album.id) || urls.get(album.id);
  if (source && (trustedCoverUrl(source) || source === urls.get(album.id))) {
    card.append(node("img", "", { src: source, alt: `Copertina: ${album.name}`,
      width: "112", height: "112", class: "comparison-artwork", referrerpolicy: "no-referrer" }));
  }
  const facts = node("dl");
  const values = { Servizio: providerName(album), Anno: album.year || "-", Stato: states[album.status],
    Voto: album.rating ?? "-", Preferito: favorite ? "Si" : "No", Generi: album.genres.join(", ") || "-",
    Collezioni: album.collections.join(", ") || "-", Tag: album.tags.join(", ") || "-", Note: album.notes || "-",
    Durata: store.durations()[album.id] ? durationText(store.durations()[album.id]) : "Non disponibile", "ID catalogo": album.id };
  Object.entries(values).forEach(([label, value]) => facts.append(node("dt", label), node("dd", String(value))));
  const link = node("a", "Apri nel servizio", { href: album.url, target: "_blank", rel: "noopener noreferrer" });
  card.append(facts, link);
  return card;
}
async function confirmRemoval(ids, expected = store.state) {
  const removed = expected.albums.filter((album) => ids.includes(album.id));
  const answer = await choice("Conferma rimozione", [
    node("p", "Le copie scelte saranno rimosse. Voti e note non verranno trasferiti; la raccolta condivisa si aggiorna alla prossima sincronizzazione."),
    ...removed.map((album) => node("p", `${providerName(album)} - ${album.artist} - ${album.name} (${album.year || "-"})`)),
  ], [["cancel", "Annulla"], ["remove", "Rimuovi le copie selezionate"]]);
  if (answer === "remove") {
    store.remove(ids, expected);
    report("Copie rimosse. Sincronizza per aggiornare gli altri dispositivi.");
  }
}
async function cacheCatalogCover(albumId, sourceId = albumId) {
  const coverUrl = resultCoverUrls.get(sourceId);
  if (!coverUrl) return "";
  try { await covers.putUrl(albumId, coverUrl); }
  catch (error) { return error.message; }
  return "";
}
async function compareCandidate(candidate, found, physical = null) {
  const hasPhysical = Boolean(physical?.cd || physical?.vinyl);
  const expected = store.state, row = node("div", "", { class: "comparison-grid" });
  row.append(comparison(found.album, (expected.preferences.favoriteIds || []).includes(found.album.id)), comparison(candidate));
  const actions = [];
  if (found.confidence !== "uncertain") {
    const formats = [physical?.cd && "CD", physical?.vinyl && "Vinile"].filter(Boolean).join(" e ");
    const keepLabel = hasPhysical ? `Mantieni la copia e registra ${formats}` : "Mantieni la copia in raccolta";
    actions.push(["keep", keepLabel]);
  }
  actions.push(["cancel", "Annulla senza modifiche"]);
  if (candidate.id !== found.album.id) actions.push(["replace", "Mantieni la nuova copia"]);
  if (found.confidence === "uncertain" && candidate.id !== found.album.id) actions.push(["distinct", "Sono album diversi: aggiungi"]);
  const answer = await choice("Confronta prima di aggiungere", [
    node("p", found.confidence === "uncertain"
      ? "Titolo e artista coincidono, ma l'anno e' diverso. Controlla se si tratta di un'altra edizione."
      : "Album gia' presente. Confronta le copie prima di decidere."),
    node("p", "Motivo: " + found.reason),
    row,
  ], actions);
  if (store.state !== expected) throw new Error("Raccolta cambiata: riapri il confronto.");
  if (answer === "keep") {
    if (hasPhysical) store.addPhysical([{ artist: found.album.artist, title: found.album.name,
      cd: physical.cd, vinyl: physical.vinyl }]);
    const coverError = await cacheCatalogCover(found.album.id, candidate.id);
    report(coverError ? `${hasPhysical ? "Possesso salvato" : "Copia mantenuta"}, ma copertina non memorizzata: ${coverError}`
      : hasPhysical ? "Possesso fisico salvato sulla copia in raccolta." : "Copia mantenuta in raccolta.",
    Boolean(coverError));
  } else if (answer === "replace") {
    const confirmed = await choice("Sostituisci copia", [node("p",
      "Voti e note della vecchia copia non verranno trasferiti. La rimozione sara' sincronizzata.")],
    [["cancel", "Annulla"], ["replace", "Sostituisci"]]);
    if (confirmed === "replace") {
      store.add(candidate, { replaceId: found.album.id, physical });
      fetchAddedDuration(candidate);
      const saveError = await cacheCatalogCover(candidate.id);
      report(saveError ? `Copia sostituita, ma copertina non salvata: ${saveError}`
        : "Copia sostituita. Sincronizza per aggiornare gli altri dispositivi.", Boolean(saveError));
    } else if (hasPhysical) report("Sostituzione annullata: i formati selezionati non sono stati registrati.");
  } else if (answer === "distinct") {
    const duplicate = store.add(candidate, { distinct: true, physical });
    if (duplicate) throw new Error("Lo stesso identificativo non puo' essere aggiunto due volte.");
    fetchAddedDuration(candidate);
    const saveError = await cacheCatalogCover(candidate.id);
    report(saveError ? `Album aggiunto, ma copertina non salvata: ${saveError}`
      : "Album aggiunto come copia distinta.", Boolean(saveError));
  } else if (answer === "cancel" && hasPhysical) {
    report("Confronto annullato senza modifiche: i formati selezionati non sono stati registrati.");
  }
  renderResults();
}
function showDuplicates(index = 0) {
  const groups = store.groups(), dialog = $("duplicatesDialog");
  $("duplicateContent").replaceChildren();
  if (!groups.length) {
    $("duplicateContent").append(node("p", "Nessun possibile duplicato trovato."));
    $("duplicatePrevious").disabled = $("duplicateNext").disabled = true;
    $("removeDuplicates").disabled = true;
  } else {
    index = Math.min(Math.max(index, 0), groups.length - 1);
    const group = groups[index], expected = store.state, proposal = store.suggestMerge(group);
    $("duplicateContent").append(node("p", `Proposta ${index + 1} di ${groups.length}`),
      node("h3", `${proposal.album.artist} - ${proposal.album.name}`),
        node("p", `Ho trovato ${group.length} copie. Suggerisco di tenere quella ${providerName(proposal.album)}. Controlla i dettagli, poi conferma.`),
        node("p", "Conservo note e preferiti; voti e stati diversi vengono annotati."));
    const details = node("details"), grid = node("div", "", { class: "comparison-grid" });
    details.append(node("summary", "Confronta le copie"));
    group.forEach((album) => grid.append(comparison(album, (expected.preferences.favoriteIds || []).includes(album.id))));
    grid.append(comparison(proposal.album, proposal.favorite));
    details.append(grid); $("duplicateContent").append(details);
    $("duplicatePrevious").disabled = index === 0; $("duplicateNext").disabled = index === groups.length - 1;
    $("removeDuplicates").disabled = false;
    $("duplicatePrevious").onclick = () => showDuplicates(index - 1);
    $("duplicateNext").onclick = () => showDuplicates(index + 1);
    $("removeDuplicates").onclick = () => run(async () => {
      store.merge(group, expected);
      report("Copie unite. Sincronizza per aggiornare gli altri dispositivi.");
      showDuplicates(index);
    });
  }
  if (!dialog.open) dialog.showModal();
}
const coverImage = (source, signal, template) => new Promise(resolve => {
  if(signal?.aborted)return resolve(null);
  const image=template?template.cloneNode(false):new Image();
  image.removeAttribute("src"); image.referrerPolicy="no-referrer"; image.loading="eager";
  function finish(ok){
    clearTimeout(deadline);
    signal?.removeEventListener("abort",cancel);
    image.onload=image.onerror=null;
    if(!ok)image.removeAttribute("src");
    resolve(ok&&image.naturalWidth&&image.naturalHeight?image:null);
  }
  const cancel=()=>finish(false);
  const deadline=setTimeout(cancel,8000);
  signal?.addEventListener("abort",cancel,{once:true});
  image.onload=()=>finish(true);image.onerror=cancel;image.src=source;
});
async function showLinkedArtwork(image) {
  if(!image?.isConnected||navigator.onLine===false)return;
  const {id,hash}=image.dataset;
  const isCurrent=()=>image.isConnected&&image.dataset.hash===hash&&
    !image.parentElement.querySelector(".qol-personal-art");
  const source=await covers.getCatalogSource(id,{attachedOnly:true});
  if(!source||!isCurrent()||image.getAttribute("src")===source.image)return;
  const replacement=await coverImage(source.image,null,image);
  if(!replacement||!isCurrent())return;
  const latest=await covers.getCatalogSource(id,{attachedOnly:true});
  if(latest?.image!==source.image||latest.edition!==source.edition||!isCurrent())return;
  replacement.classList.add("loaded"); replacement.dataset.linkedCover=source.provider;
  const art=image.parentElement;
  image.replaceWith(replacement);
  const placeholder=art.querySelector("span");
  if(placeholder)placeholder.hidden=true;
  const card=art.closest(".album-card");
  card?.querySelector(".linked-cover-source")?.remove();
  const names={spotify:"Spotify",tidal:"TIDAL",qobuz:"Qobuz"}, service=names[source.provider];
  if(card&&service){
    const link=node("a","",{class:"linked-cover-source",href:source.edition,target:"_blank",rel:"noopener noreferrer","aria-label":"Copertina: apri album su "+service});
    const assets=new URL(location.pathname.endsWith("/pwa/")||location.pathname.endsWith("/pwa/index.html")?"../assets/":"./assets/",location.href);
    if(source.provider==="spotify")link.append(
      node("img","",{src:new URL("spotify-full-white.svg",assets).href,alt:"Spotify",width:"70"}));
    else if(source.provider==="tidal")link.append(
      node("img","",{src:new URL("tidal-wide-white-rgb.png",assets).href,alt:"TIDAL",width:"66"}));
    else link.textContent=service;
    art.parentElement.append(link);
  }
}
const coverObserver = new IntersectionObserver((entries) => {
  if (albumRecoveryProfile()) return;
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    coverObserver.unobserve(entry.target);
    const { id, hash } = entry.target.dataset;
    covers.get(id).then(async (data) => {
      if (!entry.target.isConnected || entry.target.dataset.hash !== hash) return;
      let source;
      if (data) source = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
      else source = await covers.getUrl(id);
      if (source && !source.startsWith("blob:") && !trustedCoverUrl(source)) return;
      if (!entry.target.isConnected || entry.target.dataset.hash !== hash) {
        if (source?.startsWith("blob:")) URL.revokeObjectURL(source);
        return;
      }
      if(!source){void showLinkedArtwork(entry.target).catch(()=>{});return;}
      if (source.startsWith("blob:")) {
        if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
        urls.set(id, source);
      }
      const image = entry.target, placeholder = image.parentElement.querySelector("span");
      image.onload = () => { image.classList.add("loaded"); placeholder.hidden = true; };
      image.onerror = () => { image.classList.remove("loaded"); };
      image.src = source;
      void showLinkedArtwork(image).catch(()=>{});
    }).catch((error) => report(error.message, true));
  }
}, { rootMargin: "200px" });
function editAlbumCover(card, artist, title, trigger) {
  if (busy || !store || document.getElementById("albumCoverDialog")) return;
  const openedStore = store, key = scoutIdentity(artist, title);
  let expected;
  try {
    const saved = readPersonalCovers(localStorage);
    expected = Object.hasOwn(saved, key) ? saved[key] : null;
  } catch (error) { report(error.message, true); return; }
  const dialog = node("dialog", "", { id: "albumCoverDialog" });
  const form = node("form", "", { id: "albumCoverForm", class: "suite-form" });
  const feedback = node("p", "", { class: "suite-catalog-feedback", hidden: "" });
  const input = node("input", "", { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: "" });
  const label = node("label", "Scegli fino a 3 immagini personali"); label.append(input);
  const previews = node("div", "", { class: "suite-form", role: "group", "aria-label": "Anteprime personali" });
  const ownedUrls = new Set(), candidateUrls = new Set();
  function previewImage(data, alt, candidate = false) {
    const bytes = Uint8Array.from(atob(data.split(",")[1]), (value) => value.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
    ownedUrls.add(url);
    if (candidate) candidateUrls.add(url);
    return node("img", "", { src: url, alt, width: "144", height: "144" });
  }
  const original = card.querySelector(".artwork img:not(.qol-personal-art)");
  const source = original?.currentSrc;
  form.append(node("p", `${artist} · ${title}`), node("h3", "Copertina del catalogo"));
  // Reuse only artwork already loaded for this card. Never copy or archive a provider image.
  if (original?.naturalWidth && (trustedCoverUrl(source) || (source?.startsWith("blob:") && [...urls.values()].includes(source)))) {
    form.append(node("img", "", { src: source, width: "144", alt: "Anteprima della copertina del catalogo", referrerpolicy: "no-referrer" }));
  } else form.append(node("p", "Nessuna anteprima del catalogo disponibile qui.", { class: "muted" }));
  form.append(node("h3", "Copertina personale"));
  if (validPersonalCover(expected)) form.append(previewImage(expected, "Copertina personale in uso"));
  else form.append(node("p", "Nessuna copertina personale impostata.", { class: "muted" }));
  const search = coverEditionSearch(artist, title);
  if (search) {
    form.append(node("a", "Cerca l’edizione su MusicBrainz", { href: search, target: "_blank", rel: "noopener noreferrer",
      class: "secondary", "aria-describedby": "albumCoverSearchNote" }),
    node("p", "Si apre il sito MusicBrainz con artista e titolo. Le immagini del catalogo non vengono importate in Accord.",
      { id: "albumCoverSearchNote", class: "muted" }));
  }
  const restore = node("button", "Ripristina copertina originale", { type: "button", class: "secondary" });
  if (validPersonalCover(expected)) form.append(restore);
  form.append(label, previews, feedback);
  const back = node("button", "Indietro", { type: "button", class: "secondary" });
  const save = node("button", "Usa la selezionata", { type: "submit", class: "primary-action", form: form.id });
  const footer = node("div", "", { class: "dialog-actions" }); footer.append(back, save);
  const parent = $("qolActionsDialog");
  let selected = null, loading = false, confirming = false, version = 0, closeParent = false, savedMessage = "";
  const updateControls = () => { input.disabled = loading || confirming; restore.disabled = loading || confirming; save.disabled = !selected || loading || confirming; };
  updateControls();
  input.addEventListener("change", async () => {
    if (loading || confirming || !input.files?.length) return;
    const files = [...input.files], current = ++version;
    input.value = ""; selected = null; previews.replaceChildren();
    for (const url of candidateUrls) { URL.revokeObjectURL(url); ownedUrls.delete(url); }
    candidateUrls.clear(); loading = true; updateControls();
    suiteFeedback(feedback, "Preparo le anteprime…");
    try {
      const { previews: ready, rejected } = await previewPersonalCovers(files);
      if (!dialog.open || version !== current) return;
      for (const [index, item] of ready.entries()) {
        const radio = node("input", "", { type: "radio", name: "cover-preview", "aria-label": `Scegli ${item.name}, anteprima ${index + 1}` });
        radio.addEventListener("change", () => { selected = item.data; updateControls(); });
        const row = node("label", ""); row.append(radio, previewImage(item.data, `Anteprima di ${item.name}`, true), node("span", item.name));
        previews.append(row);
      }
      suiteFeedback(feedback, ready.length ? `Scegli l’anteprima da usare.${rejected ? ` Immagini ignorate: ${rejected}.` : ""}`
        : "Nessuna immagine leggibile. Usa JPEG, PNG o WebP fino a 10 MB per file.", ready.length ? "info" : "error");
    } catch (error) { if (dialog.open && version === current) suiteFeedback(feedback, error.message, "error"); }
    finally { if (dialog.open && version === current) { loading = false; updateControls(); } }
  });
  async function apply(cover, confirmation, message) {
    if (confirming || loading || !dialog.open) return;
    confirming = true; updateControls();
    try {
      if (!await suiteConfirm(confirmation)) return;
      if (!dialog.open || busy || store !== openedStore || !card.isConnected) throw Error("La raccolta è cambiata. Riapri la scheda prima di continuare.");
      openedStore.assertCurrent();
      personalArt = commitPersonalCover(localStorage, key, expected, cover);
      savedMessage = message; dialog.close();
    } catch (error) { suiteFeedback(feedback, error.message, "error"); }
    finally { confirming = false; if (dialog.open) updateControls(); }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (selected) void apply(selected, "Confermi di poter utilizzare e condividere questa immagine personale?",
      "Copertina personale salvata su questo dispositivo.");
  });
  restore.addEventListener("click", () => void apply(null, "Rimuovere la copertina personale e mostrare quella del catalogo, se disponibile?",
    "Copertina personale rimossa."));
  async function dismiss(toList) {
    if (confirming || !dialog.open) return;
    if (selected) {
      confirming = true; updateControls();
      try { if (!await suiteConfirm("La copertina selezionata non verrà salvata.", {
        title: "Scartare la selezione?", accept: "Scarta", cancel: "Continua modifica" })) return; }
      finally { confirming = false; if (dialog.open) updateControls(); }
    }
    closeParent = toList; dialog.close();
  }
  back.addEventListener("click", () => void dismiss(false));
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); void dismiss(false); });
  document.body.append(dialog);
  const opened = suiteInformation("Copertina", [form], { dialog, returnFocus: trigger });
  const close = dialog.querySelector(".dialog-heading button");
  close?.addEventListener("click", (event) => { event.stopImmediatePropagation(); void dismiss(true); }, { capture: true });
  dialog.append(footer); close?.focus({ preventScroll: true });
  const cleanup = () => { version++; ownedUrls.forEach((url) => URL.revokeObjectURL(url)); dialog.remove(); };
  void opened.then(() => {
    cleanup();
    if (closeParent && parent.open) parent.close();
    if (savedMessage) { render(); report(savedMessage); }
  }).catch((error) => { cleanup(); report(error.message, true); });
}
function editAlbumMetadata(id, trigger) {
  // This child dialog is owned by the editor and removed on close.
  if (busy || !store || document.getElementById("albumMetadataDialog")) return;
  const openedStore = store;
  let snapshot;
  try { snapshot = openedStore.metadataSnapshot(id); }
  catch (error) { report(error.message, true); return; }
  const album = snapshot.album;
  const dialog = node("dialog", "", { id: "albumMetadataDialog" });
  const form = node("form", "", { id: "albumMetadataForm", class: "suite-form" });
  const feedback = node("p", "", { class: "suite-catalog-feedback", hidden: "" });
  const genresHeading = node("h3", "Generi");
  const genresList = node("div", "", { class: "dialog-actions", role: "group", "aria-label": "Generi assegnati" });
  const emptyGenres = node("p", "Nessun genere assegnato.", { class: "muted" });
  const withLabel = (label, input) => {
    const wrapper = node("label", label);
    wrapper.append(input);
    return wrapper;
  };
  let genres = [...album.genres];
  let primary = album.primary_genre || genres[0] || "";
  const genreSelect = node("select");
  const primarySelect = node("select");
  const newGenre = node("input", "", { type: "text", maxlength: "80", autocomplete: "off" });
  const addGenre = node("button", "Aggiungi genere", { type: "button", class: "secondary" });
  const knownGenres = collectionGenres(openedStore.state.albums).map(([, label]) => label);
  const key = (label) => label.toLocaleLowerCase();
  function refreshGenres() {
    emptyGenres.hidden = Boolean(genres.length);
    genresList.replaceChildren(...genres.map((genre) => {
      const remove = node("button", genre + " ×", { type: "button", class: "secondary", "aria-label": `Rimuovi genere ${genre}` });
      remove.addEventListener("click", () => {
        genres = genres.filter((value) => value !== genre);
        if (primary === genre) primary = genres[0] || "";
        refreshGenres();
        const nextControl = genresList.querySelector("button") || newGenre;
        nextControl.focus({ preventScroll: true });
      });
      return remove;
    }));
    genreSelect.replaceChildren(node("option", "Scegli un genere", { value: "" }),
      ...knownGenres.filter((label) => !genres.some((value) => key(value) === key(label)))
        .map((label) => node("option", label, { value: label })));
    primarySelect.replaceChildren(...(genres.length ? genres : [""])
      .map((label) => node("option", label || "Nessun genere", { value: label })));
    primarySelect.value = primary;
    primarySelect.disabled = !genres.length;
  }
  function appendGenre(raw) {
    const genre = raw.trim().replace(/\s+/g, " ");
    if (!genre) return false;
    if (genres.some((value) => key(value) === key(genre))) {
      suiteFeedback(feedback, "Questo genere è già assegnato all’album.", "error");
      return false;
    }
    if (genres.length >= 20 || genre.length > 80) {
      suiteFeedback(feedback, "Puoi assegnare fino a 20 generi, ciascuno di massimo 80 caratteri.", "error");
      return false;
    }
    genres.push(genre);
    if (!primary) primary = genre;
    refreshGenres();
    suiteFeedback(feedback, "Genere aggiunto alla bozza.");
    return true;
  }
  genreSelect.addEventListener("change", () => {
    if (genreSelect.value) appendGenre(genreSelect.value);
    genreSelect.value = "";
  });
  primarySelect.addEventListener("change", () => { primary = primarySelect.value; });
  addGenre.addEventListener("click", () => {
    if (appendGenre(newGenre.value)) newGenre.value = "";
    newGenre.focus({ preventScroll: true });
  });
  newGenre.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); addGenre.click(); }
  });
  const textarea = (value, rows, attributes = {}) => {
    const input = node("textarea", "", { rows: String(rows), ...attributes });
    input.value = value;
    return input;
  };
  const tags = textarea(album.tags.join("\n"), 2);
  const collections = textarea(album.collections.join("\n"), 2);
  const notes = textarea(album.notes || "", 4, { maxlength: "100000" });
  const listeningState = node("select", "", { "aria-label": "Stato di ascolto" });
  listeningState.append(...Object.entries(states).map(([value, title]) => node("option", title, { value })));
  listeningState.value = album.status;
  const listeningRating = node("select", "", { "aria-label": "Voto" });
  listeningRating.append(node("option", "Senza voto", { value: "" }));
  for (let value = 0.5; value <= 5; value += 0.5) {
    listeningRating.append(node("option", String(value).replace(".", ","), { value: String(value) }));
  }
  listeningRating.value = album.rating === null ? "" : String(album.rating);

  const entries = (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const values = () => ({ genres: [...genres], primary_genre: primary, tags: entries(tags.value),
    collections: entries(collections.value), notes: notes.value, status: listeningState.value,
    rating: listeningRating.value === "" ? null : Number(listeningRating.value) });
  const initial = JSON.stringify(values());
  const actionsDialog = $("qolActionsDialog");
  let dismissing = false, goToAlbumList = false, savedMessage = "";
  async function dismiss(toList) {
    if (dismissing) return;
    dismissing = true;
    try {
      if ((JSON.stringify(values()) !== initial || newGenre.value.trim()) && !await suiteConfirm(
        "Le modifiche non salvate andranno perse.", { title: "Scartare le modifiche?", accept: "Scarta", cancel: "Continua modifica" })) return;
      goToAlbumList = toList;
      if (dialog.open) dialog.close();
    } finally { dismissing = false; }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (dismissing) return;
    try {
      if (busy || store !== openedStore) throw new Error("Raccolta cambiata o occupata. Riapri la scheda prima di salvare.");
      if (newGenre.value.trim()) { newGenre.focus(); throw new Error("Aggiungi il nuovo genere o svuota il campo prima di salvare."); }
      const written = openedStore.updateMetadata(snapshot, values());
      savedMessage = written ? "Modifiche salvate sul dispositivo. Sincronizza per aggiornare la raccolta condivisa." : "Nessuna modifica da salvare.";
      goToAlbumList = written;
      dialog.close();
    } catch (error) { suiteFeedback(feedback, error.message, "error"); }
  });
  form.append(node("p", `${album.artist} · ${album.name}`),
    withLabel("Stato di ascolto", listeningState), withLabel("Voto", listeningRating), genresHeading, emptyGenres, genresList,
    withLabel("Aggiungi un genere esistente", genreSelect), withLabel("Nuovo genere", newGenre), addGenre,
    withLabel("Genere principale", primarySelect), withLabel("Note", notes), withLabel("Tag (uno per riga)", tags),
    withLabel("Collezioni (una per riga)", collections), feedback);
  refreshGenres();
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); void dismiss(false); });
  document.body.append(dialog);
  const opened = suiteInformation("Modifica informazioni", [form], { dialog, returnFocus: trigger });
  const close = dialog.querySelector(".dialog-heading button");
  if (close) close.addEventListener("click", (event) => { event.stopImmediatePropagation(); void dismiss(true); }, { capture: true });
  const back = node("button", "Indietro", { type: "button", class: "secondary" });
  back.addEventListener("click", () => void dismiss(false));
  const save = node("button", "Salva", { type: "submit", form: form.id, class: "primary-action" });
  const footer = node("div", "", { class: "dialog-actions" }); footer.append(back, save); dialog.append(footer);
  close?.focus({ preventScroll: true });
  void opened.then(() => {
    dialog.remove();
    if (goToAlbumList && actionsDialog.open) {
      actionsDialog.addEventListener("close", () => {
        const card = [...$("albumList").children].find((item) => item.dataset.id === id);
        if (!document.querySelector("dialog[open]")) (card?.querySelector(".album-options>summary") || $("search"))?.focus({ preventScroll: true });
      }, { once: true });
      actionsDialog.close();
    }
    if (savedMessage) report(savedMessage);
  }).catch((error) => { dialog.remove(); report(error.message, true); });
}
function editAlbumDuration(id, trigger) {
  if (busy || !store || document.getElementById("albumDurationDialog")) return;
  const openedStore = store;
  let snapshot;
  try {
    snapshot = openedStore.metadataSnapshot(id);
    if (Object.hasOwn(openedStore.durations(), id)) { report("La durata è già presente. Non è stata modificata."); return; }
  } catch (error) { report(error.message, true); return; }
  const { album } = snapshot;
  const parent = $("qolActionsDialog"), dialog = node("dialog", "", { id: "albumDurationDialog" });
  const form = node("form", "", { id: "albumDurationForm", class: "suite-form" });
  const fields = [
    ["Minuti", node("input", "", { type: "text", inputmode: "numeric", maxlength: "4", autocomplete: "off" })],
    ["Secondi", node("input", "", { type: "text", inputmode: "numeric", maxlength: "2", autocomplete: "off" })],
  ];
  const feedback = node("p", "", { class: "suite-catalog-feedback", hidden: "" });
  form.append(node("p", `${album.artist} · ${album.name}`));
  for (const [text, input] of fields) { const label = node("label", text); label.append(input); form.append(label); }
  form.append(node("p", "Inserisci la durata totale dell’album. Non verranno contattati servizi musicali.", { class: "muted" }), feedback);
  const back = node("button", "Indietro", { type: "button", class: "secondary" });
  const save = node("button", "Salva", { type: "submit", form: form.id, class: "primary-action" });
  const footer = node("div", "", { class: "dialog-actions" }); footer.append(back, save);
  let confirming = false, closeParent = false, written = false;
  async function dismiss(toList) {
    if (confirming || !dialog.open) return;
    if (fields.some(([, input]) => input.value.trim())) {
      confirming = true;
      try { if (!await suiteConfirm("La durata inserita non verrà salvata.", {
        title: "Scartare la durata?", accept: "Scarta", cancel: "Continua modifica" })) return; }
      finally { confirming = false; }
    }
    closeParent = toList; dialog.close();
  }
  back.addEventListener("click", () => void dismiss(false));
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); void dismiss(false); });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (confirming) return;
    try {
      if (busy || store !== openedStore || store.state.syncOwner !== snapshot.syncOwner || store.state.libraryOwner !== snapshot.libraryOwner) {
        throw Error("Raccolta cambiata o occupata. Riapri la scheda prima di salvare.");
      }
      if (!openedStore.saveManualDuration(album, fields[0][1].value, fields[1][1].value)) {
        throw Error("La durata è già presente. Non è stata modificata.");
      }
      written = true; closeParent = true; dialog.close();
    } catch (error) { suiteFeedback(feedback, error.message, "error"); }
  });
  document.body.append(dialog);
  const opened = suiteInformation("Inserisci durata", [form], { dialog, returnFocus: trigger });
  const close = dialog.querySelector(".dialog-heading button");
  close?.addEventListener("click", (event) => { event.stopImmediatePropagation(); void dismiss(true); }, { capture: true });
  dialog.append(footer); close?.focus({ preventScroll: true });
  void opened.then(() => {
    dialog.remove();
    if (closeParent && parent.open) {
      parent.addEventListener("close", () => {
        const card = [...$("albumList").children].find((item) => item.dataset.id === id);
        if (!document.querySelector("dialog[open]")) (card?.querySelector(".album-options>summary") || $("search"))?.focus({ preventScroll: true });
      }, { once: true });
      parent.close();
    }
    if (written) {
      try { render(); renderDurationFailures(); }
      catch { report("Durata salvata sul dispositivo. L’elenco dei tentativi non è stato aggiornato.", true); return; }
      report("Durata salvata sul dispositivo. Sincronizza per aggiornare la raccolta condivisa.");
    }
  }).catch((error) => { dialog.remove(); report(error.message, true); });
}
const serviceMarks = {
  spotify: '<circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M5.5 9c4.6-1.6 9.2-1.1 13.1 1.2M6.5 12.5c3.6-1.2 7.5-.8 10.8 1.1M7.4 15.7c2.8-.8 5.7-.5 8.3 1" stroke="var(--soft)" stroke-width="1.7" stroke-linecap="round" fill="none"/>',
  tidal: '<path fill="currentColor" d="M0 8l4-4 4 4-4 4zm8 0 4-4 4 4-4 4zm8 0 4-4 4 4-4 4zm-8 8 4-4 4 4-4 4z"/>',
  qobuz: '<circle cx="10.5" cy="10.5" r="8" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="10.5" cy="10.5" r="2" fill="currentColor"/><path d="M13.5 13.5 21 21" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>',
};
function openAlbumSheet(card, album, trigger, allowBusy = false) {
  const dialog = $("qolActionsDialog");
  if ((!allowBusy && busy) || dialog.open || qolActionsOrigin) return;
  closeAlbumOptions();
  const options = card.querySelector(".album-options"), footer = card.querySelector(".card-actions");
  const controls = [...options.children].slice(1);
  const primary = controls.filter(control => !control.classList.contains("suite-album-menu-group") && !control.classList.contains("qol-art-controls"));
  const secondary = controls.filter(control => !primary.includes(control));
  if (!secondary.some(control => control.classList.contains("qol-art-controls"))) {
    const cover = node("button", "Copertina", { type: "button", class: "secondary", "aria-haspopup": "dialog" });
    cover.addEventListener("click", () => editAlbumCover(card, album.artist, album.name, cover));
    secondary.unshift(cover);
  }
  qolActionsOrigin = { options, id: album.id, footer, card, controls, returnFocus: trigger, coverUrl: null };
  const origin = qolActionsOrigin;
  dialog.classList.add("album-full-sheet");
  $("qolActionsClose").textContent = "Indietro";
  $("qolActionsClose").setAttribute("aria-label", "Indietro");
  $("actionFeedback").hidden = true;
  $("qolActionsTitle").textContent = album.name;
  const hero = node("div", "", { class: "album-sheet-hero" });
  const image = node("img", "", { alt: `Copertina di ${album.name}`, width: "96", height: "96", hidden: "", referrerpolicy: "no-referrer" });
  const initial = node("span", album.name.slice(0, 1).toUpperCase(), { class: "album-sheet-initial", "aria-hidden": "true" });
  const art = node("div", "", { class: "album-sheet-art" }); art.append(initial, image);
  image.onload = () => { if (qolActionsOrigin === origin) { image.hidden = false; initial.hidden = true; } };
  const currentArt = [...card.querySelectorAll(".artwork img")].reverse().find(item => item.naturalWidth && item.currentSrc);
  const personal = personalArt[scoutIdentity(album.artist, album.name)];
  const setLocalCover = (bytes) => {
    if (!bytes || qolActionsOrigin !== origin) return;
    origin.coverUrl = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
    image.src = origin.coverUrl;
  };
  if (validPersonalCover(personal)) setLocalCover(Uint8Array.from(atob(personal.split(",")[1]), c => c.charCodeAt(0)));
  else if (currentArt) image.src = currentArt.currentSrc;
  else if (!albumRecoveryProfile()) void covers.get(album.id).then(setLocalCover).catch(() => {});
  const info = node("div");
  info.append(node("p", album.artist), ...(album.year ? [node("p", album.year, { class: "muted" })] : []), footer);
  hero.append(art, info);
  const more = node("details", "", { class: "filter-disclosure album-sheet-more" });
  more.append(node("summary", "Altre opzioni"), supportPanel(album.artist, album.name), ...secondary);
  $("qolActionsBody").replaceChildren(hero, ...primary, more);
  dialog.showModal();
  dialog.scrollTop = 0;
  $("qolActionsClose").focus({ preventScroll: true });
}
function albumCard(album, favorite, duration, observeArtwork = true) {
  const card = node("article", "", { class: "album-card", "data-id": album.id });
  const artwork = node("div", "", { class: "artwork" });
  artwork.append(node("span", album.name.slice(0, 1).toUpperCase(), { "aria-hidden": "true" }));
  const image = node("img", "", { alt: `Copertina di ${album.name}`, loading: "lazy", width: "240", height: "240",
    referrerpolicy: "no-referrer", "data-id": album.id, "data-hash": album.cover_sha256 || "" });
  artwork.append(image); if (observeArtwork) queueMicrotask(() => coverObserver.observe(image));
  const favoriteButton = node("button", "", { type: "button", "data-command-icon": "heart",
    class: "favorite", "aria-pressed": String(favorite), "aria-label": `Preferito: ${album.name}`,
    title: favorite ? "Rimuovi dai preferiti" : "Aggiungi ai preferiti" });
  favoriteButton.dataset.control = "favorite";
  favoriteButton.addEventListener("click", () => {
    if (mutate(() => store.favorite(album.id))) {report("Preferito salvato. Sincronizzazione automatica in corso se online.");void refreshSuite();}
  });
  const metadata = node("div", "", { class: "album-metadata muted" });
  const genre = album.primary_genre || album.genres[0];
  metadata.append(node("span", [album.year || "-", genre].filter(Boolean).join(" · ")));
  if (duration) metadata.append(node("span", durationText(duration), {
    class: "album-duration", "aria-label": `Durata: ${durationText(duration)}`,
  }));
  const artworkFrame = node("div", "", { class: "album-artwork-frame" });
  artworkFrame.append(artwork);
  card.append(artworkFrame, node("h2", album.name, {class:"suite-album-title",title:album.name}), node("p", album.artist), metadata);
  const stateLine = node("div", "", { class: "album-state-line" });
  const currentState = node("span", states[album.status], { class: "album-listening-state" });
  currentState.prepend(stateIcon(album.status));
  stateLine.append(currentState, node("span",
    album.rating === null ? "Senza voto" : `Voto ${String(album.rating).replace(".", ",")}`));
  card.append(stateLine);
  const options = node("details", "", { class: "album-options", name: "collection-album" });
  options.append(node("summary", "", { role:"button", "aria-label":"Gestisci album — "+album.name+" · "+album.artist, "aria-haspopup":"dialog", "aria-controls":"qolActionsDialog", "data-control": "options", "data-command-icon": "controls" }));
  options.addEventListener("toggle", () => {
    if (options.open && options.isConnected) closeAlbumOptions(options);
  });
  const controls = node("div", "", { class: "album-controls" });
  const statusLabel = node("label", "Ascolto"), status = node("select", "", { "data-control": "status" });
  statusLabel.prepend(stateIcon(album.status));
  Object.entries(states).forEach(([value, label]) => status.append(node("option", label, { value })));
  status.value = album.status; statusLabel.append(status);
  status.addEventListener("change", () => {
    if (!mutate(() => store.update(album.id, { status: status.value }))) {
      const saved = store.state.albums.find(item => item.id === album.id);
      status.value = saved?.status ?? "";
    }
  });
  const ratingLabel = node("label", "Voto"), rating = node("select", "", { "data-control": "rating" });
  rating.append(node("option", "Senza voto", { value: "" }));
  for (let value = 0.5; value <= 5; value += 0.5) rating.append(node("option", String(value).replace(".", ","), { value }));
  rating.value = album.rating === null ? "" : String(album.rating); ratingLabel.append(rating);
  rating.addEventListener("change", () => {
    if (!mutate(() => store.update(album.id, { rating: rating.value ? Number(rating.value) : null }))) {
      const saved = store.state.albums.find(item => item.id === album.id);
      rating.value = saved?.rating ?? "";
    }
  });
  controls.append(statusLabel, ratingLabel); options.append(controls);
  const edit = node("button", "Modifica informazioni", { type: "button", class: "secondary", "aria-haspopup": "dialog" });
  edit.addEventListener("click", () => editAlbumMetadata(album.id, edit));
  options.append(edit);
  if (!duration) {
    const addDuration = node("button", "Inserisci durata", { type: "button", class: "secondary", "aria-haspopup": "dialog" });
    addDuration.addEventListener("click", () => editAlbumDuration(album.id, addDuration));
    options.append(addDuration);
  }
  const footer = node("div", "", { class: "card-actions" }), preferred=coverService();
  const playback=preferredPlayback(album,preferred);
  const target=playback?.provider??preferred;
  const open = node(playback ? "a" : "button", playback ? "" : "Collega album", {
    ...(playback ? { rel: "noopener noreferrer", class: "album-service-link", "data-service": target } : { type: "button", class: "secondary" }),
    "aria-label": playback ? `Apri in ${musicServiceName(target)}: ${album.name}` : `Associa album ${album.name} su ${musicServiceName(target)}` });
  if (playback) configureMusicAppLink(open, playback.url, { storage: localStorage,
    query: `${album.artist} ${album.name}`, report,
    beforeOpen() {
      store.assertCurrent();
      const current = store.state.albums.find((item) => item.id === album.id);
      if (!current || current.artist !== album.artist || current.name !== album.name || coverService() !== preferred) {
        throw new Error("Album o servizio cambiato: riapri la scheda.");
      }
      const selected=preferredPlayback(current,preferred);
      if (!selected || selected.provider!==target || selected.id !== playback.id || selected.url !== playback.url) {
        throw new Error("Associazione cambiata: riapri la scheda.");
      }
    } });
  if (playback && open.hasAttribute("href")) {
    open.dataset.commandIcon = "album-provider";
    open.innerHTML = `<svg class="command-icon album-provider-mark" data-name="album-provider" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">${serviceMarks[target]}</svg>`;
  } else if (playback) {
    // Qobuz on iPhone can offer a clipboard action, not a direct app link.
    open.classList.remove("album-service-link");
    open.setAttribute("aria-label", `Copia artista e titolo per cercare in Qobuz: ${album.name}`);
  }
  if (!playback) open.addEventListener("click", () => report("Per trovare l’edizione, vai in Strumenti → Collegamenti ai cataloghi → Collega la raccolta."));
  const remove = node("button", "Rimuovi", { type: "button", "data-control": "remove", class: "secondary" });
  remove.addEventListener("click", () => run(() => confirmRemoval([album.id])));
  const management = node("div", "", { class: "dialog-actions" });
  management.className="suite-album-menu-group";management.append(node("p","RIPRODUZIONE",{class:"suite-section-label"}));
  options.append(management);
  if (/^tidal:[1-9][0-9]*$/.test(album.id)) {
    const preview = node("button", "Anteprima TIDAL · 30 s", { type: "button", class: "secondary" });
    preview.addEventListener("click", () => {
      try { openTidalPreview(document, album); }
      catch (error) { report(error.message, true); }
    });
    management.append(preview);
  }
  const openWith = node("button", "Apri con…", { type: "button", class: "secondary" });
  openWith.addEventListener("click", () => {
    try {
      openAssociatedEditionDialog({ storage: localStorage, album, provider: album.id.startsWith("tidal:")
        ? "tidal" : album.id.startsWith("qobuz:") ? "qobuz" : "spotify", report });
    } catch (error) { report(error.message, true); }
  });
  management.append(openWith);remove.textContent="Rimuovi album";remove.classList.add("suite-danger");const danger=node("div","",{class:"suite-album-menu-group"});danger.append(remove);options.append(danger);footer.append(favoriteButton, open); card.append(footer, options);
  options.querySelector("summary").addEventListener("click", event => {
    event.preventDefault();
    openAlbumSheet(card, album, event.currentTarget);
  });
  return card;
}
function closeAlbumOptions(except = null) {
  document.querySelectorAll("#albumList .album-options[open]").forEach((details) => {
    if (details !== except) details.open = false;
  });
}
function render() {
  if (!store) return;
  const genreSelect = $("genreFilter"), selectedGenre = genreSelect.value;
  const genres = collectionGenres(store.state.albums);
  const options = [["", "Tutti i generi"], ["none", "Senza genere"],
    ...genres.map(([key, label]) => [`g:${key}`, label])];
  if (selectedGenre && !options.some(([value]) => value === selectedGenre)) {
    const label = genreSelect.selectedOptions[0].textContent;
    options.push([selectedGenre, label.endsWith(" (non più presente)") ? label : `${label} (non più presente)`]);
  }
  if (JSON.stringify(options) !== JSON.stringify([...genreSelect.options].map((option) => [option.value, option.textContent]))) {
    genreSelect.replaceChildren(...options.map(([value, label]) => node("option", label, { value })));
    genreSelect.value = selectedGenre;
  }
  const favorites = new Set(store.state.preferences.favoriteIds || []);
  const durations = store.durations();
  applyAppearance(document.documentElement,readAppearance(localStorage,{...store.state.preferences,theme:qolRead("theme","copper")}));
  const { total, visible: filtered } = collectionRows(store.state.albums, store.state.physical, collectionFilters(durations));
  const sorted=sortRows(filtered,$("qolSort").value,qolReverse,durations,Object.fromEntries(store.state.albums.map((x,i)=>[x.id,i])),localAdded);filtered.splice(0,filtered.length,...sorted);
  $("albumList").dataset.view=$("qolView").value;
  if (revealedAlbum) {
    const rowIndex = filtered.findIndex((row) => row.id === revealedAlbum);
    if (rowIndex >= 0) visibleLimit = Math.max(visibleLimit, rowIndex + 1);
    else {
      const album = store.state.albums.find((item) => item.id === revealedAlbum);
      if (album) filtered.unshift(collectionRows([album], store.state.physical).visible.find((row) => row.id === album.id));
    }
  }
  $("returnToFilters").hidden = !revealedAlbum;
  const active = document.activeElement, activeId = active?.closest(".album-card")?.dataset.id, control = active?.dataset.control;
  const wanted = filtered.slice(0, visibleLimit).map(({ id, album, physical }) => {
    const signature = JSON.stringify(album
      ? [album, favorites.has(id), durations[id], localStorage.getItem(MUSIC_LINK_TARGET_KEY),
        coverService(), preferredPlayback(album,coverService())?.id, localStorage.getItem(EDITION_LINKS_KEY)]
      : [physical.artist, physical.title]);
    const old = cards.get(id);
    if (!old || old.signature !== signature) {
      const oldImage = old?.element.querySelector("img");
      if (oldImage) coverObserver.unobserve(oldImage);
      const element = album ? albumCard(album, favorites.has(id), durations[id]) : physicalCollection.physicalCard(physical, physical);
      element.dataset.id = id;
      const options = element.querySelector(".album-options");
      if (options) options.open = Boolean(old?.element.querySelector(".album-options")?.open);
      cards.set(id, { signature, element });
    }
    const { element } = cards.get(id);
    physicalCollection.decorateCard(element, album || { artist: physical.artist, name: physical.title },
      physical || { cd: false, vinyl: false });
    // A card may be rendered while its controls are temporarily hosted in the dialog.
    const badgeGroups=[...element.querySelectorAll(".physical-badges")];
    const canonicalBadges=badgeGroups.shift();
    for(const duplicate of badgeGroups)duplicate.remove();
    if(canonicalBadges){
      for(const badge of canonicalBadges.querySelectorAll(".physical-badge")){
        const owned=Boolean(physical?.[badge.dataset.format]);
        badge.hidden=!owned;badge.style.display=owned?"":"none";
      }
      canonicalBadges.hidden=!physical?.cd&&!physical?.vinyl;
      canonicalBadges.style.display=canonicalBadges.hidden?"none":"";
    }
    if (!album && !element.querySelector(".album-options")) {
      const options=node("details","",{class:"album-options",name:"collection-album"});
      const trigger=node("summary","",{role:"button","aria-label":"Gestisci album — "+physical.title+" · "+physical.artist,"aria-haspopup":"dialog","aria-controls":"qolActionsDialog","data-control":"options","data-command-icon":"controls"});
      const match=node("button","Associa a una scheda album",{type:"button",class:"secondary associate-support"});
      match.onclick=()=>{if(busy)return;$("qolActionsDialog").close();return run(async()=>{if(await chooseSupportAlbum(physical,physical))await performSync()})};
      options.append(trigger,match);element.append(options);
      trigger.addEventListener("click",event=>{
        event.preventDefault();if(busy||$("qolActionsDialog").open||qolActionsOrigin)return;
        closeAlbumOptions();qolActionsOrigin={options,id,footer:null,card:element};
        trigger.focus({preventScroll:true});$("actionFeedback").hidden=true;$("qolActionsTitle").textContent=physical.title;
        const body=$("qolActionsBody");body.replaceChildren(supportPanel(physical.artist,physical.title),...[...options.children].slice(1));
        $("qolActionsDialog").showModal();
      });
    }
    const artKey=scoutIdentity(album?.artist||physical?.artist,album?.name||physical?.title);const art=personalArt[artKey];const artBox=element.querySelector(".artwork");if(artBox){const old=artBox.querySelector(".qol-personal-art");if(validPersonalCover(art)){if(!old||old.dataset.src!==art){old?.remove();const image=node("img","",{class:"qol-personal-art loaded",alt:"Copertina personale di "+(album?.name||physical?.title)});image.dataset.src=art;const bytes=Uint8Array.from(atob(art.split(",")[1]),x=>x.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:"image/jpeg"}));image.onload=image.onerror=()=>URL.revokeObjectURL(url);image.src=url;artBox.append(image)}}else old?.remove()}
    if (!element.querySelector(".qol-art-controls") && (!qolActionsOrigin || qolActionsOrigin.id !== id)) {
      const controls = node("div", "", { class: "qol-art-controls" });
      const cover = node("button", "Copertina", { type: "button", class: "secondary", "aria-haspopup": "dialog" });
      cover.addEventListener("click", () => editAlbumCover(element, album?.artist || physical?.artist, album?.name || physical?.title, cover));
      controls.append(cover);
      (element.querySelector(".album-options") || element).append(controls);
    }
    element.querySelector(".qol-watch")?.remove();const tracked=(scoutLive?.rows||scoutImported?.rows||[]).filter(x=>x.priority!=="paused"&&scoutIdentity(x.artist,x.album)===scoutIdentity(album?.artist||physical?.artist,album?.name||physical?.title));if(tracked.length){const badge=node("p","Scout · "+[...new Set(tracked.map(x=>x.format==="Vinyl"?"Vinile":"CD"))].join(" + "),{class:"qol-watch muted",title:scoutLive?"Wishlist Scout verificata":"Ultimo backup Scout importato, non aggiornamento live"});(element.querySelector(".album-metadata")||element).append(badge)}
    element.toggleAttribute("data-selectable-album", Boolean(album));
    for (const controls of element.querySelectorAll(":scope > .card-actions, :scope > .album-options")) {
      controls.inert = Boolean(qolMulti && album);
    }
    let select=element.querySelector(".qol-select");
    if (qolMulti && album) {
      if (!select) {
        select=node("label","Seleziona",{class:"qol-select"});
        const check=node("input","",{type:"checkbox","aria-label":"Seleziona "+album.name});
        select.prepend(check);
        check.addEventListener("change",()=>setAlbumSelected(element,check.checked));
        element.prepend(select);
      }
      select.querySelector("input").checked=qolSelection.has(id);
      element.toggleAttribute("data-album-selected",qolSelection.has(id));
    } else {
      select?.remove();
      element.removeAttribute("data-album-selected");
    }
    return element;
  });
  reconcileAlbumCards($("albumList"), wanted);
  const retained = new Set(filtered.slice(0, visibleLimit).map((album) => album.id));
  for (const id of cards.keys()) if (!retained.has(id)) {
    const image = cards.get(id).element.querySelector("img");
    if (image) coverObserver.unobserve(image);
    cards.delete(id);
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
  }
  if (activeId && control) {
    const target = [...$("albumList").children].find((card) => card.dataset.id === activeId)
      ?.querySelector(`[data-control="${control}"]`);
    if (target) target.focus({ preventScroll: true });
    else if (control.startsWith("physical-")) $("search").focus({ preventScroll: true });
  }
  const chips=$("qolChips");chips.replaceChildren();
  for(const id of ["search","statusFilter","genreFilter","formatFilter","metadataFilter","durationFilter","favoritesFilter"]){const control=$(id),active=id==="favoritesFilter"?control.checked:control.value;if(!active)continue;const label=id==="favoritesFilter"?"Preferiti":id==="search"?control.value:control.selectedOptions[0]?.textContent;const chip=node("button",label+" ×",{type:"button",class:"secondary"});chip.addEventListener("click",()=>{if(id==="favoritesFilter")control.checked=false;else control.value="";control.dispatchEvent(new Event(id==="search"?"input":"change"))});chips.append(chip)}
  const activeFilters=["statusFilter","genreFilter","formatFilter","metadataFilter","durationFilter","favoritesFilter"].filter(id=>id==="favoritesFilter"?$(id).checked:!!$(id).value).length;
  $("collectionFilterCount").hidden=!activeFilters;$("collectionFilterCount").textContent=String(activeFilters);$("openCollectionFilters").setAttribute("aria-label","Filtri"+(activeFilters?" ("+activeFilters+" attivi)":""));
  if(activeFilters){const reset=node("button","Azzera",{type:"button",class:"secondary"});reset.onclick=()=>clearCollectionFilters();chips.append(reset)}
  for(const btn of document.querySelectorAll("[data-collection-view]"))btn.setAttribute("aria-pressed",String(btn.dataset.collectionView===$("qolView").value));
  drawAlbumSelectionControls();
  $("count").textContent = `${filtered.length} album${filtered.length !== total ? ` su ${total}` : ""}`;
  $("empty").hidden = filtered.length > 0;
  $("empty").textContent = total ? "Nessun album corrisponde ai filtri." : "La raccolta è vuota. Aggiungi un album oppure sincronizza la raccolta.";
  $("moreAlbums").hidden = filtered.length <= visibleLimit;
  const pending = store.pendingChanges();
  const confirmed = store.state.lastSync ? new Date(store.state.lastSync).toLocaleString("it") : "mai";
  $("lastSync").textContent = `Ultima sincronizzazione confermata: ${confirmed} · modifiche da condividere: ${pending}`;
  if (!busy) suiteSyncState($("headerSyncState"),!navigator.onLine?"offline":sync?.uncertainWrite()?"error":pending?"pending":store.state.lastSync?"ready":"local");
  const verificationRequired = Boolean(sync?.uncertainWrite());
  $("sync").textContent = verificationRequired ? "Verifica" : "Sincron.";
  $("sync").setAttribute("aria-label", verificationRequired ? "Verifica su GitHub" : "Sincronizza");
  $("sync").title = verificationRequired ? "Verifica su GitHub" : "Sincronizza";
  $("sync").setAttribute("aria-describedby", "syncSummary");
  $("syncSummary").textContent = `Ultima conferma: ${confirmed} · ${pending} modifiche locali in attesa`
    + (verificationRequired ? " · verifica in sola lettura richiesta" : "");
  if (busy) disable();
}
function renderResults() {
  comparedEditions.clear();
  $("compareCatalogEditions").hidden = true;
  $("catalogResults").replaceChildren();
  const options = { includeLive: $("catalogLive").checked, includeSingle: $("catalogSingle").checked,
    includeEp: $("catalogEp").checked };
  for (const album of resultAlbums) {
    const metadata = { ...album, ...resultMetadata.get(album.id) };
    if (!albumSearchMatch(metadata, options)) continue;
    const { kind, estimated } = shortReleaseKind(metadata);
    const release = kind ? ` - ${{ single: "Singolo", ep: "EP", short: "Singolo o EP" }[kind]}${estimated ? " (stima)" : ""}` : "";
    const row = node("article", "", { class: "catalog-result suite-catalog-card" });
    const info=node("div"); info.append(node("h3", album.name), node("p", `${album.artist} · ${album.year || "Anno non indicato"} · ${providerName(album)}${release}`, {class:"muted"}));
    const line=node("div","",{class:"catalog-line"}); line.append(info); row.append(line);
    const compareLabel = node("label", "", { class: "check" }), compare = node("input", "", {
      type: "checkbox", "aria-label": `Confronta edizione: ${album.name} (${album.year || "-"})` });
    compare.addEventListener("change", () => {
      if (compare.checked && comparedEditions.size >= 4) {
        compare.checked = false; report("Confronta al massimo quattro edizioni alla volta.", true); return;
      }
      if (compare.checked) comparedEditions.add(album.id); else comparedEditions.delete(album.id);
      $("compareCatalogEditions").hidden = comparedEditions.size < 2;
    });
    compareLabel.append(compare, document.createTextNode("Confronta edizione")); row.append(compareLabel);
    const physical = {};
    const physicalOptions = node("fieldset", "", { class: "physical-formats catalog-physical-formats" });
    physicalOptions.append(node("legend", "Possiedo anche"));
    for (const [format, labelText] of [["cd", "CD"], ["vinyl", "Vinile"]]) {
      const label = node("label", "", { class: "physical-check" });
      physical[format] = node("input", "", { type: "checkbox",
        "aria-label": `Possiedo ${labelText}: ${album.name} di ${album.artist}` });
      label.append(physical[format], document.createTextNode(` ${labelText}`));
      physicalOptions.append(label);
    }
    row.append(physicalOptions);
    const duplicate = store.duplicate(album), button = node("button", duplicate ? "Confronta edizioni" : "Aggiungi album", { type: "button", class: duplicate ? "secondary" : "primary-action" });
    button.addEventListener("click", () => run(async () => {
      const formats = { cd: physical.cd.checked, vinyl: physical.vinyl.checked };
      const hasPhysical = formats.cd || formats.vinyl;
      const addWithFormats = () => store.add(album, { physical: formats });
      const current = store.duplicate(album);
      if (current) { await compareCandidate(album, current, formats); return; }
      const remote = await sync.checkAddition(album);
      if (remote) {
        const answer = await choice("Album gia' presente", [
          comparison(remote.album), node("p",
            "Non e' stata aggiunta un'altra copia. Sincronizza per caricare quella esistente.")],
        [["cancel", "Chiudi"], ["sync", "Sincronizza"]]);
        if (answer === "sync") {
          await performSync();
          const current = store.duplicate(album);
          if (current) await compareCandidate(album, current, formats);
        }
        return;
      }
      const found = addWithFormats();
      if (found) await compareCandidate(album, found, formats);
      else {
        fetchAddedDuration(album);
        const saveError = await cacheCatalogCover(album.id);
        const formatsText = hasPhysical ? ` Possesso registrato: ${[
          formats.cd ? "CD" : "", formats.vinyl ? "Vinile" : "",
        ].filter(Boolean).join(" e ")}.` : "";
        report(saveError ? `Album aggiunto.${formatsText} Copertina non salvata: ${saveError}`
          : `Album aggiunto.${formatsText} Sincronizza per condividerlo.`, Boolean(saveError));
      }
      renderResults();
    }));
    if (duplicate) {
      const evidence = node("details");
      evidence.append(node("summary", "Perche' gia' presente?"), node("p", duplicate.reason, { class: "muted" }));
      row.append(node("p", "Già in raccolta", { class: "muted" }));
      const reveal = node("button", "Apri scheda", { type: "button", class: "primary-action", "aria-haspopup": "dialog" });
      reveal.addEventListener("click", () => {
        try { revealCollectionAlbum(duplicate.album.id, reveal); } catch (error) { report(error.message, true); }
      });
      row.append(reveal, evidence);
    }
    row.append(button); $("catalogResults").append(row);
  }
}
function reviewDirty() {
  return quickReview && (quickReview.status.value !== quickReview.album.status
    || (quickReview.rating.value ? Number(quickReview.rating.value) : null) !== quickReview.album.rating);
}
async function leaveQuickReview(offset = null) {
  if (busy || !quickReview) return;
  if (reviewDirty() && await choice("Modifiche non salvate", [node("p", "Stato e voto non salvati saranno scartati.")],
    [["cancel", "Resta qui"], ["discard", "Scarta e continua"]]) !== "discard") return;
  if (offset === null) $("quickReviewDialog").close();
  else {
    quickReview.index += offset;
    showQuickReview();
  }
}
function showQuickReview() {
  const dialog = $("quickReviewDialog"), current = store.state.albums.find((album) => album.id === quickReview.ids[quickReview.index]);
  if (!current) { report("Album non piu' presente: revisione interrotta. Le modifiche gia' salvate restano.", true); dialog.close(); return; }
  quickReview.album = current;
  const title = node("h2", "Revisione rapida"), progress = node("p",
    `${quickReview.index + 1} di ${quickReview.ids.length} · ${providerName(current)}`, { class: "muted" });
  const name = node("h3", current.name), artist = node("p", `${current.artist} · ${current.year || "-"}`);
  const controls = node("div", "", { class: "album-controls" }), statusLabel = node("label", "Ascolto");
  const status = node("select", "", { "aria-label": "Stato della revisione", id: "quickReviewStatusValue" });
  statusLabel.prepend(stateIcon(current.status));
  Object.entries(states).forEach(([value, text]) => status.append(node("option", text, { value })));
  status.value = current.status; statusLabel.append(status);
  status.addEventListener("change", () => refreshStateIcon(statusLabel, status.value));
  const ratingLabel = node("label", "Voto"), rating = node("select", "", { "aria-label": "Voto della revisione", id: "quickReviewRating" });
  rating.append(node("option", "Senza voto", { value: "" }));
  for (let value = .5; value <= 5; value += .5) rating.append(node("option", String(value).replace(".", ","), { value }));
  rating.value = current.rating === null ? "" : String(current.rating); ratingLabel.append(rating);
  quickReview.status = status; quickReview.rating = rating;
  controls.append(statusLabel, ratingLabel);
  const message = node("p", "Salva solo questo album. L'elenco iniziale resta stabile anche se cambi stato.", {
    id: "quickReviewStatus", role: "status" });
  const actions = node("div", "", { class: "dialog-actions" });
  const previous = node("button", "Precedente", { type: "button", class: "secondary" });
  previous.disabled = quickReview.index === 0;
  previous.addEventListener("click", () => { void leaveQuickReview(-1); });
  const skip = node("button", "Salta", { type: "button", class: "secondary" });
  skip.disabled = quickReview.index + 1 === quickReview.ids.length;
  skip.addEventListener("click", () => { void leaveQuickReview(1); });
  const close = node("button", "", { type: "button", class: "secondary", "aria-label":"Chiudi","data-command-icon":"close" });
  close.addEventListener("click", () => { void leaveQuickReview(); });
  const save = node("button", quickReview.index + 1 === quickReview.ids.length ? "Salva e termina" : "Salva e successivo", {
    id: "quickReviewSave", type: "button" });
  save.addEventListener("click", () => {
    if (busy) return;
    try {
      store.assertCurrent();
      const actual = store.state.albums.find((album) => album.id === current.id);
      if (JSON.stringify(actual) !== JSON.stringify(current)) throw new Error("Album cambiato: chiudi e riapri la revisione.");
      const changes = { status: status.value, rating: rating.value ? Number(rating.value) : null };
      if (reviewDirty()) store.update(current.id, changes);
      quickReview.album = store.state.albums.find((album) => album.id === current.id);
      render();
      if (quickReview.index + 1 === quickReview.ids.length) {
        dialog.close(); report("Revisione completata sul dispositivo. Sincronizza per condividere le modifiche.");
      } else {
        quickReview.index += 1; showQuickReview();
      }
    } catch (error) { message.textContent = error.message; report(error.message, true); }
  });
  actions.append(previous, skip, save);
  const heading=node("div","",{class:"dialog-heading"});heading.append(title,close);
  const body=node("div","",{class:"suite-panel-body suite-settings"});body.append(progress,name,artist,controls,message,actions);
  dialog.replaceChildren(heading,body);
  if (!dialog.open) dialog.showModal();
  status.focus({ preventScroll: true });
}
async function reviewMetadata() {
  const provenance = JSON.parse(localStorage.getItem("accord-music-completion-provenance-v1") || "{}");
  const issues = collectionAnomalies(store.state.albums, store.durations(), provenance);
  const content = node("div"), category = node("select", "", { "aria-label": "Tipo di anomalia" });
  category.append(node("option", "Tutte le anomalie", { value: "" }));
  [...new Set(issues.map(({ reason }) => reason))].sort().forEach((value) => category.append(node("option", value, { value })));
  const listing = node("div"), byId = new Map(store.state.albums.map((album) => [album.id, album]));
  function populate() {
    listing.replaceChildren();
    for (const issue of issues.filter(({ reason }) => !category.value || reason === category.value)) {
      const album = byId.get(issue.id), row = node("article", "", { class: "catalog-result" });
      row.append(node("h3", `${album.artist} - ${album.name}`), node("p", issue.reason));
      const open = node("button", "Apri album per verificare", { type: "button", class: "secondary" });
      open.addEventListener("click", () => $("choiceDialog").close(`album:${album.id}`));
      row.append(open); listing.append(row);
    }
  }
  category.addEventListener("change", populate); populate(); content.append(category, listing);
  const answer = await choice("Revisione anomalie", [node("p", `${issues.length} segnalazioni locali. Non sono tutte errori: `
    + "verifica l'edizione. Nessuna sovrascrittura automatica e nessuna richiesta ai cataloghi."), content],
  [["cancel", "Chiudi"]]);
  if (answer.startsWith("album:")) revealCollectionAlbum(answer.slice(6));
}
async function performSync() {
  if (albumRecoveryProfile()) { report("Profilo recuperato locale: sincronizzazione disattivata."); return false; }
  if (sync.uncertainWrite()) {
    const result = await sync.verifyUncertainWrite();
    render();
    const outcome = result.verified ? `GitHub conferma l'invio di ${result.file}.`
      : result.missing ? `GitHub non mostra ${result.file}: l'invio precedente non è confermato.`
        : `Su GitHub ${result.file} è diverso da quello atteso: l'invio precedente non è confermato.`;
    report(`${outcome} Nessun dato inviato. Premi Sincronizza per rileggere la raccolta e rivedere eventuali modifiche.`);
    return;
  }
  report("Lettura della raccolta condivisa...");
  const reviewedConflicts = [];
  const labels = { album: "Album", status: "Stato", rating: "Voto", genres: "Generi",
    primary_genre: "Genere principale", collections: "Collezioni", tags: "Tag", notes: "Note",
    favorite: "Preferito", pinned: "In evidenza", year: "Anno", url: "Collegamento",
    cover_sha256: "Copertina", duration_ms: "Durata" };
  const valueText = (value, fieldName, record) => {
    if (fieldName.startsWith("edition_link:")) return value ? `${value.name} (${value.id}; ${value.source.join(" / ")})` : "Rimossa";
    if (value === null || value === undefined || value === "") return record ? "Vuoto" : "Non presente";
    if (fieldName === "album" && typeof value === "object") return `${value.artist} - ${value.name}`;
    if (fieldName === "cover_sha256") return "Aggiornata";
    if (Array.isArray(value)) return value.length ? value.join(", ") : "Vuoto";
    if (typeof value === "boolean") return value ? "Si" : "No";
    if (fieldName === "status" && Object.hasOwn(states, value)) return states[value];
    if (fieldName === "rating" && typeof value === "number") return `${value} / 5`;
    if (fieldName === "duration_ms" && typeof value === "number") return durationText(value);
    if (typeof value === "object") return record?.artist && record?.name ? `${record.artist} - ${record.name}` : JSON.stringify(value);
    return String(value);
  };
  const completed = await sync.sync({
    onProgress: (message) => report(message),
    async chooseConflicts(conflicts) {
      const content = [node("p", "Scegli quale versione mantenere per ogni modifica.")], controls = [];
      conflicts.forEach((conflict) => {
        const album = conflict.local || conflict.remote || conflict.base;
        content.push(node("h3", `${album.artist} - ${album.name}`));
        conflict.fields.forEach((field) => {
          const label = node("label", field.field.startsWith("edition_link:")
            ? `Associazione ${field.field.slice("edition_link:".length)}` : labels[field.field] || field.field);
          const value = node("select");
          value.append(node("option", "Scegli...", { value: "" }),
            node("option", `Mantieni questo dispositivo: ${valueText(field.local, field.field, conflict.local)}`, { value: "local" }),
            node("option", `Usa la raccolta condivisa: ${valueText(field.remote, field.field, conflict.remote)}`, { value: "remote" }));
          label.append(value); content.push(label); controls.push({ id: conflict.id, field: field.field, value });
        });
      });
      const answer = await choice("Scegli cosa mantenere", content, [["cancel", "Annulla"], ["continue", "Continua"]],
        () => controls.every(({ value }) => value.value));
      if (answer !== "continue") return null;
      const choices = Object.create(null);
      controls.forEach(({ id, field, value }) => { choices[id] ||= Object.create(null); choices[id][field] = value.value; });
      conflicts.forEach((conflict) => reviewedConflicts.push({
        ...conflict,
        fields: conflict.fields.map((field) => ({
          ...field, selected: choices[conflict.id]?.[field.field],
        })),
      }));
      return choices;
    },
    async confirm({ local, remote, albums, durationOutgoing = [], durationIncoming = [], coversOutgoing,
      physicalOutgoing, physicalIncoming, migrating, linksOutgoing, favoritesOutgoing, favoritesIncoming, linkChangesOutgoing = [], linkChangesIncoming = [] }) {
      const linkChangeText = ({ id, provider, previous, next }) =>
        `Associazione ${id} / ${provider}: ${valueText(previous, "edition_link:", null)} → ${valueText(next, "edition_link:", null)}`;
      const changesTo = (previous) => {
        const old = new Map(previous.map((album) => [album.id, album]));
        const next = new Map(albums.map((album) => [album.id, album]));
        return [...new Set([...old.keys(), ...next.keys()])].flatMap((id) => {
          const before = old.get(id), after = next.get(id);
          const album = after || before, title = `${album.artist} - ${album.name} (${providerName(album)})`;
          if (!before) return [`Aggiungi: ${title}`];
          if (!after) return [`Rimuovi: ${title}`];
          const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])]
            .filter((field) => !["id", "updated_at"].includes(field)
              && JSON.stringify(before[field]) !== JSON.stringify(after[field])).sort();
          if (!fields.length) return [];
          return [`Modifica: ${title}`, ...fields.map((field) =>
            `  ${labels[field] || field}: ${valueText(before[field], field, before)} → ${valueText(after[field], field, after)}`)];
        });
      };
      const conflictLines = reviewedConflicts.flatMap((conflict) => {
        const album = conflict.local || conflict.remote || conflict.base;
        return [`${album.artist} - ${album.name}`, ...conflict.fields.map((field) =>
          `  ${labels[field.field] || field.field}: base ${valueText(field.base, field.field, conflict.base)} · `
            + `questo dispositivo ${valueText(field.local, field.field, conflict.local)} · `
            + `raccolta condivisa ${valueText(field.remote, field.field, conflict.remote)} · `
            + `mantenuto ${field.selected === "local" ? "questo dispositivo" : "raccolta condivisa"}`)];
      });
      const content = [node("p", migrating
        ? "La prima sincronizzazione riunisce gli archivi in library.json. Le copie precedenti restano su GitHub. Usa un desktop compatibile con library.json per sincronizzare questa raccolta."
        : "Controlla le modifiche prima di sincronizzare."),
        node("h3", "Da inviare"), node("pre", [...changesTo(remote),
          ...(coversOutgoing ? ["Aggiorna l'archivio delle copertine."] : []),
          ...(physicalOutgoing ? ["Aggiorna i supporti CD e Vinile."] : []),
          ...(favoritesOutgoing ? ["Aggiorna i preferiti condivisi."] : []),
          ...(linksOutgoing && !linkChangesOutgoing.length ? ["Ripristina l'archivio delle associazioni."] : []),
          ...linkChangesOutgoing.map(linkChangeText),
          ...durationOutgoing.map((row) => `Durata: ${row.artist} - ${row.name} (${durationText(row.duration_ms)})`)].join("\n") || "Nessuna modifica."),
        node("h3", "Da ricevere"), node("pre", [...changesTo(local),
          ...(physicalIncoming ? ["Aggiorna i supporti CD e Vinile su questo dispositivo."] : []),
          ...(favoritesIncoming ? ["Aggiorna i preferiti su questo dispositivo."] : []),
          ...linkChangesIncoming.map(linkChangeText),
          ...durationIncoming.map((row) => `Durata: ${row.artist} - ${row.name} (${durationText(row.duration_ms)})`)].join("\n") || "Nessuna modifica."),
        node("h3", "Conflitti"), node("pre", conflictLines.join("\n") || "Nessun conflitto.")];
      return await choice("Conferma sincronizzazione", content, [["cancel", "Annulla"], ["sync", "Sincronizza"]]) === "sync";
    },
  });
  report(completed ? "Sincronizzazione completata." : "Sincronizzazione annullata. Nessun invio eseguito.");
  renderResults();
  return completed;
}
async function serviceSettings() {
  const client = await services(), provider = $("settingsAccessService").value;
  document.querySelectorAll("[data-service]").forEach((field) => { field.hidden = field.dataset.service !== provider; });
  const name=musicServiceName(provider);
  let settings;
  try{settings=client.settings(provider);}
  catch(error){settings={text:error.message};}
  $("connectService").textContent = `Collega ${name}`;
  $("disconnectService").textContent = `Scollega ${name}`;
  $("serviceStatus").textContent = settings.text;
  $("clientId").value = settings.clientId || "";
  $("redirectUri").value = provider === "qobuz" ? "" : (settings.redirectUri || new URL("./", location.href).href);
  $("redirectField").hidden = provider === "qobuz"; $("clientField").hidden = provider === "qobuz";
}
let collectionAssociationOpen = false, coverScanInProgress=false;
async function checkCollectionAssociations({provider:requestedProvider,automatic=false}={}) {
  if (collectionAssociationOpen) return;
  if(coverScanInProgress)throw new Error("Prima attendi o interrompi la ricerca copertine.");
  const client=await services(),provider=requestedProvider??$("settingsService").value;
  if(automatic&&!client.settings(provider).connected){
    await choice("Collega "+musicServiceName(provider),[node("p","Prima collega il servizio nelle impostazioni di Album.")],[["close","Chiudi"]]);return;
  }
  const linksSnapshot = localStorage.getItem(EDITION_LINKS_KEY), links = JSON.parse(linksSnapshot || "{}");
  const accountSnapshot=localStorage.getItem("accord-music-auth-revision-v1");
  let choicesSnapshot = localStorage.getItem(LIBRARY_CHOICES_KEY);
  const choices = readLibraryChoices(localStorage);
  const previousProvider=client.provider;
  client.select(provider);
  const guard = () => {
    store.assertCurrent();
    if (client.provider !== provider || localStorage.getItem("accord-music-auth-revision-v1")!==accountSnapshot) throw new Error("Servizio musicale cambiato: ripeti il controllo.");
    if (localStorage.getItem(EDITION_LINKS_KEY) !== linksSnapshot
        || localStorage.getItem(LIBRARY_CHOICES_KEY) !== choicesSnapshot) {
      throw new Error("Collegamenti o scelte locali cambiati: ripeti il controllo.");
    }
  };
  collectionAssociationOpen = true;
  try {
    openAssociationDialog({
      albums: store.state.albums, links, provider, guard, automatic,

      unavailableIds: store.state.albums.filter(album => manuallyUnavailable(choices, album, provider)).map(album => album.id),
      observed: plan => {
        guard();
        const updated=recordAssociationChecks(readLibraryChoices(localStorage),provider,plan.rows);
        localStorage.setItem(LIBRARY_CHOICES_KEY,JSON.stringify(updated));
        choicesSnapshot = localStorage.getItem(LIBRARY_CHOICES_KEY);
      },
      search: async (album,{signal}={}) => {
        guard();
        const query = `${album.artist} ${album.name}`;
        if (query.length > 100) return { albums: [], complete: false };
        const options = { withCompleteness: true, signal, renewRejectedProfile:automatic };
        if (provider === "spotify") options.criteria = { artist: album.artist, title: album.name };
        const page = await client.search(query, options);
        guard();
        return page;
      },
      save: plan => {
        guard();
        const currentLinks = JSON.parse(localStorage.getItem(EDITION_LINKS_KEY) || "{}");
        const updated = associationUpdates(plan, store.state.albums, currentLinks);
        localStorage.setItem(EDITION_LINKS_KEY, JSON.stringify(updated));
        render();
        report(`${plan.rows.filter(row => row.state === "found").length} album collegati a ${musicServiceName(provider)} su questo dispositivo.`);
      },
      report,
      closed: () => {
        collectionAssociationOpen=false;
        if(automatic&&client.provider===provider&&previousProvider!==provider)client.select(previousProvider);
        if(automatic)render();
      },
    });
  } catch (error) {
    collectionAssociationOpen=false;
    if(automatic&&client.provider===provider&&previousProvider!==provider)client.select(previousProvider);
    throw error;
  }
}
const linkReviewLabels={ambiguous:"Più edizioni",incomplete:"Ricerca parziale",review:"Edizione dubbia",
  stale:"Collegamento da rivedere",missing:"Non trovato",error:"Ricerca interrotta"};
const linkReviewStates=new Set(Object.keys(linkReviewLabels));
async function reviewCollectionAssociations(){
  if(!store)return;
  const preferred=coverService();
  const client=await services();
  const list=node("div"),status=node("p","",{role:"status"}),more=node("button","Mostra altri album",{type:"button",class:"secondary"});
  const catalog=node("select","",{"aria-label":"Servizio da verificare"});
  for(const provider of [preferred,...CATALOGS.filter(item=>item!==preferred)])
    catalog.append(node("option",musicServiceName(provider),{value:provider}));
  catalog.value=preferred;
  const catalogLabel=node("label","Servizio da verificare");
  catalogLabel.append(catalog);
  let limit=30;
  const draw=()=>{
    const choices=readLibraryChoices(localStorage);
    const provider=catalog.value;
    const all=store.state.albums.flatMap(album=>{
      const state=libraryChoice(choices,album).services?.[provider]?.state;
      return coverProviderFromId(album.id)!==provider&&!safeCoverEdition(album,provider)&&linkReviewStates.has(state)
        ?[{album,provider,state}]:[];
    });
    status.textContent=all.length?all.length+" collegamenti da verificare.":"Nessun collegamento da verificare su "+musicServiceName(provider)+".";
    const rows=all.slice(0,limit).map(({album,provider,state})=>{
      const title=album.artist+" · "+album.name;
      const button=node("button","Verifica",{type:"button",class:"secondary","aria-label":"Verifica "+title+" su "+musicServiceName(provider)});
      button.addEventListener("click",()=>{
        if(!client.settings(provider).connected){
          status.textContent="Collega "+musicServiceName(provider)+" nelle impostazioni per verificare questo album.";
          return;
        }
        const previousProvider=client.provider;
        client.select(provider);
        const snapshot=localStorage.getItem(EDITION_LINKS_KEY),identity=sourceIdentity(album);
        const account=localStorage.getItem("accord-music-auth-revision-v1");
        const guard=()=>{
          store.assertCurrent();
          const current=store.state.albums.find(item=>item.id===album.id);
          if(!current||sourceIdentity(current)!==identity||client.provider!==provider
            ||localStorage.getItem(EDITION_LINKS_KEY)!==snapshot
            ||localStorage.getItem("accord-music-auth-revision-v1")!==account)
            throw new Error("Collegamento o account cambiato. Riapri la verifica.");
          return current;
        };
        const chooser=openEditionChooser({provider,sourceAlbum:album,query:album.artist+" "+album.name,searchNow:true,inspect:true,editionDetails:album=>client.releaseMetadata(album),
          search:async (query,{signal})=>{guard();const page=await client.search(query,{withCompleteness:true,manualEditionSearch:true,signal});guard();return page;},
          load:async (id,{signal})=>{guard();const found=await client.search(id,{reference:true,signal});guard();return found.find(item=>item.id===id);},
          selected:edition=>{
            try{
              store.linkEdition(guard().id,provider,edition);
              render();draw();report("Edizione confermata su "+musicServiceName(provider)+".");
            }catch(error){status.textContent=error.message;report(error.message,true);}
          },
        });
        chooser.addEventListener("close",()=>{if(client.provider===provider&&previousProvider!==provider)client.select(previousProvider);},{once:true});
      });
      const row=node("div","",{class:"duration-failure"});
      row.append(node("p",title+" · "+musicServiceName(provider)+" · "+(linkReviewLabels[state]??"Da verificare")),button);
      return row;
    });
    list.replaceChildren(...rows);more.hidden=all.length<=limit;
  };
  more.addEventListener("click",()=>{limit+=30;draw()});
  catalog.addEventListener("change",()=>{limit=30;draw()});
  draw();await choice("Collegamenti da verificare",[catalogLabel,status,list,more],[["close","Chiudi"]]);
  render();
}
function mountCollectionAssociationTools(){
  if(albumRecoveryProfile())return;
  $("qolAssociationTools").hidden=false;
  for(const [id,action] of [
    ["qolLinkCollection",async()=>{
      await checkCollectionAssociations({provider:coverService(),automatic:true});
    }],
    ["qolReviewLinks",reviewCollectionAssociations],
  ]){
    const button=$(id);button.hidden=false;
    button.addEventListener("click",()=>{
      if(coverScanInProgress||collectionAssociationOpen){report("Prima termina la ricerca in corso.",true);return;}
      $("collectionTools").close();void action().catch(error=>report(error.message,true));
    });
  }
}

try {
  store = createCollectionStore(localStorage);
  physicalCollection = initializePhysicalCollection({ store, report, render, confirmImport:suiteConfirm });
  sync = createCollectionSync({ storage: localStorage, store, covers, unified: true });
  render();
  renderDurationFailures();
} catch (error) { report(error.message, true); }
disable();
const dockObserver = new ResizeObserver(() => {
  document.documentElement.style.setProperty("--dock-height", `${Math.ceil($("collectionDock").getBoundingClientRect().height)}px`);
});
dockObserver.observe($("collectionDock"));
function clearCollectionFilters(){for(const id of ["statusFilter","genreFilter","formatFilter","metadataFilter","durationFilter"])$(id).value="";$("favoritesFilter").checked=false;revealedAlbum=null;revealOrigin=null;visibleLimit=40;closeAlbumOptions();render()}
for(const [buttonId,panelId] of [["openCollectionFilters","collectionFilters"],["openCollectionTools","collectionTools"]]){
  const button=$(buttonId),panel=$(panelId);
  let scrollBeforePanel=null;
  button.addEventListener("click",()=>{
    if(panel.open)return;
    scrollBeforePanel=window.scrollY;
    panel.showModal();
  });
  panel.addEventListener("close",()=>{
    if(panelId==="collectionTools"){
      for(const id of ["qolListeningTools","qolAssociationTools","qolCoverTools"])$(id).open=false;
    }
    if(scrollBeforePanel===null)return;
    const top=scrollBeforePanel;scrollBeforePanel=null;
    requestAnimationFrame(()=>{
      if(document.querySelector("dialog[open]"))return;
      button.focus({preventScroll:true});
      window.scrollTo({top,behavior:"auto"});
    });
  });
}
function mountLinkedCoverSearch() {
  const button=$("qolFindCovers"),feedback=$("qolCoverFeedback");
  const listButton=$("qolCoverList"),coverTools=$("qolCoverTools");
  if(!button||!feedback||!coverTools||albumRecoveryProfile()){if($("qolCoverSelected"))$("qolCoverSelected").hidden=true;return;}
  coverTools.hidden=false;
  const status=node("p","",{role:"status"});
  const progress=node("p","");
  progress.hidden=true;
  const cancel=node("button","Interrompi ricerca",{type:"button",class:"secondary","data-command-icon":"close"});
  cancel.hidden=true;
  const report=node("details","",{class:"filter-disclosure"});
  report.hidden=true;
  const reportSummary=node("summary","Dettaglio copertine");
  const groups=node("div");
  const retry=node("button","Riprova album rimasti",{type:"button",class:"secondary","data-command-icon":"retry"});
  retry.hidden=true;
  report.append(reportSummary,groups,retry);
  feedback.append(status,progress,cancel,report);
  let retryIds=[];
  let liveRun;
  cancel.addEventListener("click",()=>{
    if(!liveRun||liveRun.signal.aborted)return;
    cancel.disabled=true;
    status.textContent="Interruzione in corso.";
    liveRun.abort();
  });
  const reasons={
    unknown_link:"Collegamento all’edizione non riconosciuto",
    unmeasured:"Qualità della copertina attuale non verificata",
    duplicate:"Edizione duplicata nella raccolta",
    not_checked:"Non controllato dopo un errore del catalogo",
    deferred:"Catalogo temporaneamente in pausa",
    edition_missing:"Edizione non trovata nel catalogo",
    missing_art:"Il catalogo non ha fornito una copertina verificabile",
    wrong_edition:"La copertina è di un’altra edizione",
    untrusted_art:"Fonte della copertina non verificata",
    unsuitable_art:"Nessuna copertina più nitida verificata",
    changed:"Album modificato durante la ricerca",
    write_skipped:"Aggiornamento non salvato",
    interrupted:"Non controllato: ricerca interrotta"
  };
  function renderCoverReport(rows,outcomes){
    const labels=["Aggiornate","Già a posto o mantenute","Ancora da verificare"];
    const buckets=[[],[],[]];
    retryIds=[];
    for(const row of rows){
      const {status:outcome,service,reason}=outcomes.get(row.id)??{status:"interrupted"};
      const name=[row.artist,row.title].filter(Boolean).join(" · ")||"Album senza titolo";
      if(outcome==="updated"){buckets[0].push(name+(service?" ("+service+")":""));continue;}
      const kept={personal:"Copertina personale",adequate:"Già nitida",previous:"Aggiornata in una ricerca precedente"};
      if(Object.hasOwn(kept,outcome)){buckets[1].push(name+": "+kept[outcome]);continue;}
      const failure={access:"Accesso non riuscito",session_missing:"Collega Spotify nelle impostazioni",session_mismatch:"Ricollega Spotify nelle impostazioni",renewal_rejected:"Spotify ha rifiutato il rinnovo: ricollegalo nelle impostazioni",renewal_unavailable:"Spotify non ha completato il rinnovo: riprova più tardi",refused:"Accesso al catalogo rifiutato",edition_refused:"Il catalogo non ha consentito il controllo di questa edizione",timeout:"Il catalogo non ha risposto in tempo",temporarily_unavailable:"Errore temporaneo su questa edizione"};
      const why=outcome==="provider_failed"?(failure[reason]??"Errore durante il controllo: causa non identificata"):
        outcome==="not_checked"&&failure[reason]?"Catalogo in pausa: "+failure[reason]:(reasons[outcome]??"Esito non verificato");
      retryIds.push(row.id);
      buckets[2].push(name+": "+why+(service?" ("+service+")":""));
    }
    groups.replaceChildren(...buckets.map((entries,index)=>{
      const section=node("details");
      section.append(node("summary",labels[index]+": "+entries.length));
      if(entries.length){const list=node("ul");list.append(...entries.map(entry=>node("li",entry)));section.append(list);}
      return section;
    }));
    report.hidden=false;
    retry.hidden=!retryIds.length;
    reportSummary.textContent=labels[2]+": "+buckets[2].length+" · Dettaglio copertine";
    return buckets.map(entries=>entries.length);
  }
  function rowFor(album, personalCovers=readPersonalCovers(localStorage),provider=coverService(),links) {
    if(!album)return null;
    const artKey=scoutIdentity(album.artist,album.name);
    const privateArt=validPersonalCover(personalCovers[artKey]);
    const editions=catalogEditions(localStorage,album,provider,links).map(item=>({link:item.url,editionId:item.id}));
    return {id:album.id,artist:album.artist,title:album.name,...editions[0],editions,
      revisionBase:JSON.stringify([album,privateArt]),revision:JSON.stringify([album,privateArt,provider,editions,localStorage.getItem("accord-music-auth-revision-v1")]),cover:privateArt?{kind:"personal"}:null};
  }
  const current=id=>rowFor(store?.state.albums.find(album=>album.id===id));
  async function findCoverEditions(rows,provider,preferred,signal,onProgress,onError){
    const client=await services();
    const pauseKey=provider==="spotify"?"accord-spotify-rate-limit-until-v1":`accord-${provider}-cooldown-until-v1`;
    try{if(!client.settings(provider).connected||Number(localStorage.getItem(pauseKey))>Date.now())return new Set();}
    catch{onError();return new Set();}
    const beforeLinks=localStorage.getItem(EDITION_LINKS_KEY);
    const beforeChoices=localStorage.getItem(LIBRARY_CHOICES_KEY);
    const beforeAccount=localStorage.getItem("accord-music-auth-revision-v1");
    const links=JSON.parse(beforeLinks||"{}"), choices=readLibraryChoices(localStorage);
    const albums=store.state.albums,byId=new Map(albums.map(album=>[album.id,album]));
    const targets=rows.filter(row=>{
      const album=byId.get(row.id);
      if(!album||!album.year||linkedCoverPrecheck(row)||coverProviderFromId(album.id)===provider||safeCoverEdition(album,provider,links))return false;
      const state=libraryChoice(choices,album).services?.[provider]?.state;
      return !state||state==="error";
    }).map(row=>row.id);
    if(!targets.length)return new Set();
    const previous=client.provider;
    client.select(provider);
    const guard=()=>{
      signal.throwIfAborted();store.assertCurrent();
      if(coverService()!==preferred||client.provider!==provider||store.state.albums!==albums
        ||localStorage.getItem(EDITION_LINKS_KEY)!==beforeLinks
        ||localStorage.getItem(LIBRARY_CHOICES_KEY)!==beforeChoices
        ||localStorage.getItem("accord-music-auth-revision-v1")!==beforeAccount)
        throw new Error("Raccolta o servizio cambiato.");
    };
    try{
      const plan=await prepareAssociations(albums,links,provider,async album=>{
        const query=album.artist+" "+album.name;
        if(query.length>100)return {albums:[],complete:false};
        return client.search(query,{withCompleteness:true,signal,renewRejectedProfile:true,
          ...(provider==="spotify"?{criteria:{artist:album.artist,title:album.name}}:{})});
      },guard,(_message,done,total)=>onProgress(done,total),targets,[],{strict:true});
      guard();
      if(plan.rows.some(row=>row.state==="error"))onError();
      const nextLinks=associationUpdates(plan,albums,links);
      if(JSON.stringify(nextLinks)!==JSON.stringify(links))localStorage.setItem(EDITION_LINKS_KEY,JSON.stringify(nextLinks));
      localStorage.setItem(LIBRARY_CHOICES_KEY,JSON.stringify(recordAssociationChecks(choices,provider,plan.rows)));
      return new Set(plan.rows.filter(row=>row.state==="found").map(row=>row.album.id));
    }finally{
      if(client.provider===provider&&previous!==provider)client.select(previous);
    }
  }
  const measure=async(source,{signal})=>{
    const checked=await coverImage(source,signal);
    return checked?{width:checked.naturalWidth,height:checked.naturalHeight}:null;
  };
  let coverReadScope=null;
  const pausedUntil=row=>{
      const key=[
        ["https://open.spotify.com/","accord-spotify-rate-limit-until-v1"],
        ["https://tidal.com/","accord-tidal-cooldown-until-v1"],
        ["https://play.qobuz.com/","accord-qobuz-cooldown-until-v1"],
      ].find(([prefix])=>row.link?.startsWith(prefix))?.[1];
      return key?Number(localStorage.getItem(key)):0;
  };
  const batch=createLinkedCoverBatch({cache:covers,measure,current,pausedUntil,
    read:async(edition,options)=>(await services()).linkedCatalogCover(edition,{...options,coverReadScope}),
  });
  const prepareRow=async(row,signal,loaded)=>{
    // Read neither local nor remote images for rows already ruled out.
    if(linkedCoverPrecheck(row))return row.cover;
    const linked=await abortable(covers.getCatalogSource(row.id),signal);
    const knownUrl=linked?.image ?? await abortable(covers.getUrl(row.id),signal);
    if(knownUrl&&trustedCoverUrl(knownUrl)){
      const shown=loaded.get(row.id);
      if(shown?.src===knownUrl&&shown.naturalWidth&&shown.naturalHeight)
        return {kind:"catalog",width:shown.naturalWidth,height:shown.naturalHeight};
      const size=await measure(knownUrl,{signal});
      if(size)return {kind:"catalog",...size};
    }
    const old=await abortable(covers.get(row.id),signal);
    if(old){
      const url=URL.createObjectURL(new Blob([old],{type:"image/jpeg"}));
      try{
        const size=await measure(url,{signal});
        if(size)return {kind:"catalog",...size};
      } finally {URL.revokeObjectURL(url);}
    }
    return knownUrl||old?{kind:"unmeasured"}:null;
  };
  const selectedButton=$("qolCoverSelected");
  const scan=async(ids=null)=>{
    if(!store||busy||liveRun||button.disabled||collectionAssociationOpen)return;
    const requested=ids===null?null:new Set(ids);
    if(requested&&!requested.size)return;
    if(navigator.onLine===false){status.textContent="Nessuna connessione. Le copertine attuali restano.";return;}
    const controller=new AbortController();liveRun=controller;coverScanInProgress=true;
    coverReadScope={targeted:requested!==null};
    selectedButton.disabled=true;listButton.disabled=true;
    status.textContent="Controllo le copertine attuali.";button.disabled=true;
    feedback.hidden=false;progress.hidden=false;
    cancel.hidden=false;cancel.disabled=false;
    groups.replaceChildren();report.open=false;report.hidden=true;retry.hidden=true;retryIds=[];
    const personalCovers=readPersonalCovers(localStorage);
    let links={};
    try{links=JSON.parse(localStorage.getItem(EDITION_LINKS_KEY)||"{}");}catch{}
    const provider=coverService();
    const rows=store.state.albums.filter(album=>!requested||requested.has(album.id)).map(album=>rowFor(album,personalCovers,provider,links));
    const loaded=new Map([...document.querySelectorAll(".album-card .artwork img[data-id]")]
      .map(image=>[image.dataset.id,image]));
    const outcomes=new Map();
    progress.textContent="0 di "+rows.length+" album verificati";
    try{
      await prepareCoverRows(rows,{signal:controller.signal,prepare:(row,signal)=>prepareRow(row,signal,loaded),
        onProgress:count=>{progress.textContent=count+" di "+rows.length+" album verificati";}});
      const circuit={unavailable:new Set(),temporaryFailures:new Map()};
      const byId=new Map(rows.map(row=>[row.id,row]));
      const initialSelections=rows.map(row=>row.id);
      const refreshRows=ids=>{
        controller.signal.throwIfAborted();store.assertCurrent();
        if(coverService()!==provider)throw new Error("Servizio preferito cambiato.");
        const liveAlbums=new Map(store.state.albums.map(album=>[album.id,album]));
        const currentLinks=JSON.parse(localStorage.getItem(EDITION_LINKS_KEY)||"{}");
        const currentPersonal=readPersonalCovers(localStorage);
        return ids.flatMap(id=>{
          const album=liveAlbums.get(id);
          if(!album)return [];
          const row=rowFor(album,currentPersonal,provider,currentLinks),previous=byId.get(id);
          // A changed album with no current measurement must not overwrite an existing image.
          if(!row.cover)row.cover=previous&&previous.revisionBase===row.revisionBase?previous.cover:{kind:"unmeasured"};
          byId.set(id,row);
          return [row];
        });
      };
      const stoppedDiscovery=new Set();
      const discover=(visits,source)=>{
        if(stoppedDiscovery.has(source)||circuit.unavailable.has(musicServiceName(source)))return new Set();
        return findCoverEditions(visits,source,provider,controller.signal,()=>{
          progress.textContent=outcomes.size+" di "+rows.length+" album elaborati";
        },()=>stoppedDiscovery.add(source));
      };
      const runCovers=async (batchRows,passCircuit=circuit,recovering=false)=>batch.run(batchRows,{signal:controller.signal,circuit:passCircuit,
        onEditionFound:id=>editionAvailability.found(id),onEditionMissing:id=>editionAvailability.notFound(id),onResult:(row,result)=>{
        outcomes.set(row.id,recovering?result:keepCoverOutcome(outcomes.get(row.id),result));
        progress.textContent=outcomes.size+" di "+rows.length+" album elaborati";
      },onChange:change=>{
        const art=document.querySelector('.album-card[data-id="'+CSS.escape(change.albumId)+'"] .artwork img[data-id]');
        void showLinkedArtwork(art).catch(()=>{});
      }});
      // Finish small groups before moving on, so an interrupted long collection
      // scan keeps useful covers, successful links and progress already earned.
      const canTryAnother=new Set(["edition_missing","missing_art","unsuitable_art","untrusted_art",
        "wrong_edition","provider_failed","not_checked","deferred","provider_unavailable","unknown_link"]);
      status.textContent="Ricerca nei cataloghi.";
      progress.textContent="0 di "+rows.length+" album elaborati";
      // Process the rows with a known preferred edition first.
      const needsPreferred=id=>{
        const row=byId.get(id);
        return !linkedCoverPrecheck(row)&&coverProviderFromId(row.editionId??row.id)!==provider;
      };
      initialSelections.sort((a,b)=>Number(needsPreferred(a))-Number(needsPreferred(b)));
      for(let offset=0;offset<initialSelections.length;offset+=12){
        const ids=initialSelections.slice(offset,offset+12);
        await discover(refreshRows(ids),provider);
        const first=refreshRows(ids);
        await runCovers(first);
        for(const source of CATALOGS.filter(item=>item!==provider)){
          const unresolved=first.filter(row=>canTryAnother.has(outcomes.get(row.id)?.status));
          if(!unresolved.length)break;
          const found=await discover(unresolved,source);
          if(!found.size)continue;
          const newEditions=refreshRows([...found]).map(row=>{
            const edge=row.editions.find(item=>coverProviderFromId(item.editionId)===source);
            return edge?{...row,...edge,attempts:[edge]}:null;
          }).filter(Boolean);
          await runCovers(newEditions);
        }
      }
      const recover=coverRecoveryRows(refreshRows(initialSelections.filter(id=>{
        const result=outcomes.get(id);
        return result?.status==="provider_failed"||result?.status==="not_checked";
      })),outcomes,{stopReasons:circuit.stopReasons,pausedUntil});
      if(recover.length){
        status.textContent="Riprovo le copertine rimaste per un errore temporaneo.";
        await runCovers(recover,{unavailable:new Set(),temporaryFailures:new Map()},true);
      }
      render();
      const [updated,kept,unresolved]=renderCoverReport(rows,outcomes);
      status.textContent="Copertine aggiornate: "+updated+". Già a posto o mantenute: "+kept+"."
        +(unresolved?" Da verificare: "+unresolved+".":"");
    }catch{
      status.textContent="Ricerca interrotta. Le copertine già salvate restano.";
      if(rows.length)renderCoverReport(rows,outcomes);
    }
    finally{if(liveRun===controller){
      editionAvailability.flush();
      if(controller.signal.aborted)render();
      coverReadScope=null;liveRun=null;coverScanInProgress=false;
      button.disabled=false;selectedButton.disabled=false;listButton.disabled=false;cancel.hidden=true;progress.hidden=true;clearUpdateWait();
    }}
  };
  button.addEventListener("click",()=>void scan());
  retry.addEventListener("click",()=>void scan([...retryIds]));
  const readyToScan=()=>Boolean(store&&!busy&&!liveRun&&!collectionAssociationOpen&&!$("choiceDialog").open);
  const onlineForCovers=()=>{
    if(navigator.onLine!==false)return true;
    suiteFeedback($("feedback"),"Nessuna connessione. Le copertine attuali restano.","error");return false;
  };
  selectedButton.addEventListener("click",()=>{
    if(!qolMulti||!qolSelection.size||!readyToScan()||!onlineForCovers())return;
    const ids=[...qolSelection];
    setAlbumSelectionMode(false);
    if(!$("collectionTools").open)$("collectionTools").showModal();
    void scan(ids);
  });
  listButton.addEventListener("click",async()=>{
    if(!readyToScan()||!onlineForCovers())return;
    let ids=[];
    const label=node("label","Elenco album");
    const input=node("textarea","",{rows:"6",maxlength:"25000",placeholder:"Artista · Titolo",autocomplete:"off",autocapitalize:"off"});
    const counts=node("p","",{role:"status",class:"muted"});
    label.append(input);
    const review=()=>{
      const result=matchCoverTargetList(input.value,store.state.albums);
      ids=result.ids;
      counts.textContent=result.tooLong?"L’elenco può contenere fino a 100 righe.":
        ids.length+" album riconosciuti"+(result.unmatched?" · "+result.unmatched+" non trovati":"")+
        (result.ambiguous?" · "+result.ambiguous+" da scegliere a mano":"")+".";
      return ids.length>0;
    };
    input.addEventListener("input",review);
    const action=await choice("Cerca copertine da un elenco",[
      node("p","Incolla un album per riga: Artista · Titolo. Cerco solo le corrispondenze esatte."),
      label,counts
    ],[["cancel","Annulla"],["scan","Cerca"]],review);
    input.value="";
    if(action!=="scan"){listButton.focus();return;}
    if(!ids.length||!readyToScan())return;
    if(!$("collectionTools").open)$("collectionTools").showModal();
    void scan(ids);
  });
  window.addEventListener("pagehide",()=>liveRun?.abort());
}
mountLinkedCoverSearch();
mountCollectionAssociationTools();

$("resetCollectionFilters").addEventListener("click",clearCollectionFilters);
for(const btn of document.querySelectorAll("[data-collection-view]"))btn.addEventListener("click",()=>{$("qolView").value=btn.dataset.collectionView;$("qolView").dispatchEvent(new Event("change"));});
for(const id of ["qolStats","qolPick","qolQueue","openQuickReview"])$(id).addEventListener("click",()=>{if($("collectionTools").open)$("collectionTools").close()},true);

const qolFields=["search","statusFilter","genreFilter","formatFilter","metadataFilter","durationFilter","favoritesFilter","qolSort","qolView"];
function qolApplyView(view){for(const id of qolFields){if(id==="metadataFilter"||id==="durationFilter")$(id).value="";if(!(id in view))continue;const el=$(id);if(el.type==="checkbox")el.checked=!!view[id];else if(el.tagName!=="SELECT"||[...el.options].some(o=>o.value===view[id]))el.value=view[id]}qolReverse=!!view.reverse;$("qolReverse").setAttribute("aria-pressed",String(qolReverse));visibleLimit=40;revealedAlbum=null;revealOrigin=null;render()}
function qolCurrent(){return Object.fromEntries([...qolFields.map(id=>[id,$(id).type==="checkbox"?$(id).checked:$(id).value]),["reverse",qolReverse]])}
function qolSaved(){const data=qolRead("views",[]);return Array.isArray(data)?data.filter(x=>x&&typeof x.name==="string"&&x.view).slice(0,30):[]}
function qolRefreshSaved(){ $("qolSaved").replaceChildren(node("option","Scegli una vista",{value:""}),...qolSaved().map((x,i)=>node("option",x.name,{value:String(i)})))}
for(const id of ["qolSort","qolView"]){const el=$(id);const saved=qolRead(id,el.value);if([...el.options].some(o=>o.value===saved))el.value=saved;el.addEventListener("change",()=>{qolWrite(id,el.value);visibleLimit=40;render()})}
$("qolReverse").setAttribute("aria-pressed",String(qolReverse));$("qolReverse").addEventListener("click",()=>{qolReverse=!qolReverse;qolWrite("reverse",qolReverse);$("qolReverse").setAttribute("aria-pressed",String(qolReverse));visibleLimit=40;render()});
qolRefreshSaved();
$("qolSave").addEventListener("click",async()=>{const label=node("label","Nome della vista"),input=node("input","",{type:"text",maxlength:"80",autocomplete:"off"});label.append(input);const view=qolCurrent();if(await choice("Salva vista",[label],[["cancel","Annulla"],["save","Salva"]],()=>Boolean(input.value.trim()))!=="save")return;const name=input.value.trim().slice(0,80);const views=qolSaved().filter(x=>x.name!==name);views.push({name,view});qolWrite("views",views.slice(-30));qolRefreshSaved();report("Vista salvata.")});
$("qolLoad").addEventListener("click",()=>{const value=$("qolSaved").value;if(value!==""){const v=qolSaved()[Number(value)];if(v)qolApplyView(v.view)}});
$("qolDelete").addEventListener("click",async()=>{const value=$("qolSaved").value;if(value!==""&&await suiteConfirm("Eliminare questa vista salvata?")){qolWrite("views",qolSaved().filter((_,i)=>i!==Number(value)));qolRefreshSaved()}});
const legacyAppearance={...store?.state.preferences,theme:qolRead("theme","copper")};
const mountSuiteAppearance=()=>mountAppearance($("suiteAppearance"),{storage:localStorage,legacy:legacyAppearance,onChange:p=>qolWrite("theme",p.theme)});
mountSuiteAppearance();
function setSelectionOptionsOpen(open) {
  $("qolSelectionOptions").hidden=!open;
  $("qolSelectionActions").setAttribute("aria-expanded",String(open));
}
function drawAlbumSelectionControls() {
  const count=qolSelection.size, status=$("qolSelected");
  const label=count===1?"1 selezionato":count+" selezionati";
  if(status.textContent!==label)status.textContent=label;
  $("qolSelectionActions").hidden=!qolMulti||!count;
  if(!qolMulti||!count)setSelectionOptionsOpen(false);
}
$("qolSelectionActions").addEventListener("click",()=>{
  if(qolMulti&&qolSelection.size)setSelectionOptionsOpen($("qolSelectionOptions").hidden);
});
function setAlbumSelected(card, selected) {
  const id=card.dataset.id;
  if (selected) qolSelection.add(id);
  else if (qolSelection.delete(id) && !qolSelection.size) {
    // When the last checkbox disappears, keep keyboard focus in the collection.
    const restoreFocus=card.contains(document.activeElement);
    setAlbumSelectionMode(false);
    if (restoreFocus) $("qolMulti").focus({preventScroll:true});
    return;
  }
  card.toggleAttribute("data-album-selected",selected);
  const check=card.querySelector(".qol-select input");
  if (check) check.checked=selected;
  drawAlbumSelectionControls();
}
function setAlbumSelectionMode(enabled, first=null) {
  qolMulti=enabled;
  setSelectionOptionsOpen(false);
  qolSelection.clear();
  if (first) qolSelection.add(first.dataset.id);
  $("qolMulti").setAttribute("aria-pressed",String(enabled));
  $("qolBulk").hidden=!enabled;
  render();
}
$("qolMulti").addEventListener("click",()=>setAlbumSelectionMode(!qolMulti));
$("qolClear").addEventListener("click",()=>{
  setAlbumSelectionMode(false);
  if (!document.querySelector("dialog[open]")) $("qolMulti").focus({preventScroll:true});
});
const collectionCards=$("albumList");
const cardControl="button, a, input, select, textarea, label, summary, [contenteditable]";
let albumHold=null, ignoredCardClick=null;
function cancelAlbumHold() {
  if (albumHold) ignoredCardClick=albumHold.card;
  albumHold=null;
}
collectionCards.addEventListener("pointerdown",event=>{
  ignoredCardClick=null;
  albumHold=null;
  const card=event.target.closest("[data-selectable-album]");
  if (qolMulti||busy||!card||event.button!==0||!event.isPrimary||event.target.closest(cardControl)) return;
  albumHold={card,id:event.pointerId,x:event.clientX,y:event.clientY,start:event.timeStamp};
});
window.addEventListener("pointermove",event=>{
  if (albumHold?.id===event.pointerId && Math.hypot(event.clientX-albumHold.x,event.clientY-albumHold.y)>10) cancelAlbumHold();
},{passive:true});
window.addEventListener("pointercancel",event=>{
  if (albumHold?.id===event.pointerId) cancelAlbumHold();
},{passive:true});
window.addEventListener("scroll",cancelAlbumHold,{capture:true,passive:true});
window.addEventListener("pointerup",event=>{
  const hold=albumHold;
  if (hold?.id!==event.pointerId) return;
  albumHold=null;
  if (busy||qolMulti||event.timeStamp-hold.start<500||
      Math.hypot(event.clientX-hold.x,event.clientY-hold.y)>10||
      document.elementFromPoint(event.clientX,event.clientY)?.closest("[data-selectable-album]")!==hold.card) return;
  ignoredCardClick=hold.card;
  const artwork=hold.card.querySelector(".artwork");
  const top=artwork?.getBoundingClientRect().top;
  setAlbumSelectionMode(true,hold.card);
  // Opening the bulk controls above the list must not throw the tapped cover off-screen.
  if (artwork?.isConnected && Number.isFinite(top)) {
    const shift=artwork.getBoundingClientRect().top-top;
    if (Math.abs(shift)>1) window.scrollBy({top:shift,behavior:"instant"});
  }
});
collectionCards.addEventListener("contextmenu",event=>{
  if (event.pointerType==="touch" && event.target.closest("[data-selectable-album]") && !event.target.closest(cardControl)) event.preventDefault();
});
collectionCards.addEventListener("click",event=>{
  const card=event.target.closest(".album-card");
  if (!card) return;
  if (event.detail>0 && ignoredCardClick===card) {
    ignoredCardClick=null;
    event.preventDefault();event.stopPropagation();return;
  }
  if (qolMulti && card.hasAttribute("data-selectable-album")) {
    if (event.target.closest(".qol-select")) return;
    event.preventDefault();event.stopPropagation();
    setAlbumSelected(card,!qolSelection.has(card.dataset.id));
  } else if (!event.target.closest(cardControl)) card.querySelector(".album-options > summary")?.click();
},true);
$("collection").addEventListener("keydown",event=>{
  if (event.key==="Escape" && qolMulti && !document.querySelector("dialog[open]") && event.target!==$("search")) {
    event.preventDefault();$("qolClear").click();
  }
});
function bulkStatusDetails(ids, status) {
  const { visible } = collectionRows(store.state.albums, store.state.physical, collectionFilters());
  const preview = statusSelectionPreview(store.state.albums, ids, visible.map(row => row.id), status);
  const parts = [node("p", `Cambierebbero: ${preview.changed} · Invariati: ${preview.unchanged}`)];
  if (preview.outsideFilters) parts.push(node("p", `Selezionati fuori dai filtri attivi: ${preview.outsideFilters}.`));
  if (preview.missing) parts.push(node("p", `Album non più presenti: ${preview.missing}.`));
  if (preview.items.length) {
    const list = node("ul");
    for (const item of preview.items) list.append(node("li", `${item.artist} · ${item.title}: ${states[item.from]} → ${states[item.to]}${item.outside ? " (fuori dai filtri)" : ""}`));
    parts.push(list);
  }
  const omitted = preview.changed + preview.unchanged - preview.items.length;
  if (omitted) parts.push(node("p", `Altri album selezionati non elencati: ${omitted}.`));
  return { preview, parts };
}
$("qolBulkPreview").addEventListener("click", async () => {
  if (busy || !store || $("choiceDialog").open) return;
  if (!qolSelection.size) { report("Seleziona almeno un album."); return; }
  try {
    const { parts } = bulkStatusDetails(qolSelection, $("qolBulkState").value);
    parts.push(node("p", "Nessuna modifica viene salvata dall’anteprima."));
    await suiteInformation("Anteprima cambio stato", parts, { dialog: $("choiceDialog"), returnFocus: $("qolBulkPreview") });
  } catch (error) { report(error.message, true); }
});
$("qolApply").addEventListener("click", async () => {
  if (busy || !store || $("choiceDialog").open) return;
  if (!qolSelection.size) { report("Seleziona almeno un album."); return; }
  const openedStore = store;
  try {
    const draft = openedStore.bulkStatusSnapshot([...qolSelection], $("qolBulkState").value);
    const { preview, parts } = bulkStatusDetails(draft.rows.map(row => row.id), draft.status);
    if (!preview.changed) { report("Gli album selezionati hanno già questo stato. Nessuna modifica."); return; }
    parts.push(node("p", `Nuovo stato: ${states[draft.status]}. Verranno modificati solo gli album indicati come diversi.`));
    const answer = await choice("Conferma cambio stato", parts, [["cancel", "Annulla"], ["apply", "Conferma modifica"]]);
    if (answer !== "apply") return;
    if (busy || store !== openedStore) throw new Error("La raccolta è cambiata. Riapri la conferma.");
    const changed = openedStore.applyBulkStatus(draft);
    $("qolClear").click();
    if (changed) {
      const result = changed === 1 ? "Stato di 1 album aggiornato" : `Stato di ${changed} album aggiornato`;
      report(result + " sul dispositivo. Sincronizza per aggiornare la raccolta condivisa.");
    }
  } catch (error) { report(error.message, true); }
});
$("qolStats").addEventListener("click",()=>run(async()=>{
 const {visible}=collectionRows(store.state.albums,store.state.physical),s=collectionStats(visible,store.durations());
 const stats=node("div","",{class:"suite-statistics"});
 const formatCount=n=>n.toLocaleString("it-IT");
 const overview=node("div","",{class:"suite-stat-grid"});
 for(const [label,count] of [["Album",s.total],["Da ascoltare",s.queued],["CD",s.cd],[s.vinyl===1?"Vinile":"Vinili",s.vinyl]]){
   const metric=node("div","",{class:"suite-stat-metric"});metric.append(node("span",label),node("strong",formatCount(count)));overview.append(metric);
 }
 stats.append(overview,node("p",s.knownDuration?"Durata nota per "+formatCount(s.knownDuration)+" album: "+durationText(s.totalDuration):"Durata non disponibile",{class:"muted suite-stat-duration"}));
 if(!s.total)stats.append(node("p","Nessun album nella selezione.",{class:"muted"}));
 for(const [title,values] of [["Generi",s.genres],["Artisti",s.artists],["Decenni",s.decades],["Voti",s.ratings]]){
   const group=node("div","",{class:"suite-stat-group"});group.append(node("h3",title));
   const list=node("dl","",{class:"suite-stat-list"});
   for(const [name,count] of values){const row=node("div","",{class:"suite-stat-row"});row.append(node("dt",name),node("dd",formatCount(count)));list.append(row)}
   if(values.length)group.append(list);else group.append(node("p","Nessun dato.",{class:"muted"}));stats.append(group);
 }
 if(scoutImported){
   const group=node("div","",{class:"suite-stat-group"}),grid=node("div","",{class:"suite-stat-grid"});
   group.append(node("h3","Scout · ultimo backup importato"));
   for(const [label,value] of [["Supporti in wishlist",formatCount(scoutImported.rows.length)],["Acquisti Scout",formatCount(scoutImported.purchases)],["Spesa totale",scoutImported.spend.toLocaleString("it-IT",{style:"currency",currency:"EUR"})],["Prezzi noti",formatCount(scoutImported.known)]]){
     const metric=node("div","",{class:"suite-stat-metric"});metric.append(node("span",label),node("strong",value));grid.append(metric);
   }
   group.append(grid);stats.append(group);
 }
 await suiteInformation("Statistiche raccolta",[stats],{dialog:$("choiceDialog"),returnFocus:$("qolStats")});
}));
function scoutStatus(){ $("qolScoutStatus").textContent=scoutImported?"Copia locale aggiornata il "+new Date(scoutImported.imported_at).toLocaleString("it-IT")+". Dati non in tempo reale.":"Nessuna copia locale dei dati Scout."}scoutStatus();$("qolScoutFile").addEventListener("change",async()=>{try{const f=$("qolScoutFile").files[0];if(!f||f.size>5000000)throw Error("File non valido.");scoutImported=scoutSnapshot(JSON.parse(await f.text()));qolWrite("scout-import",scoutImported);scoutStatus();render()}catch(e){report(e.message,true)}finally{$("qolScoutFile").value=""}});$("qolScoutClear").addEventListener("click",()=>{scoutImported=null;qolWrite("scout-import",null);scoutStatus();render()});
$("qolScoutRead").addEventListener("click",()=>run(async()=>{if(albumRecoveryProfile())throw Error("Profilo recuperato locale: collegamento a Scout disattivato.");scoutImported=await readScoutPersonal(localStorage.getItem("accord-album-token"));qolWrite("scout-import",scoutImported);scoutStatus();report("Dati Scout aggiornati in sola lettura.")}));
$("qolArtExport").addEventListener("click",async()=>{if(!store||!await suiteConfirm("Esportare le schede degli album per Scout? Saranno incluse solo le copertine personali autorizzate, non gli accessi o le copertine dei servizi musicali."))return;const {visible}=collectionRows(store.state.albums,store.state.physical);const content=JSON.stringify(personalCards(visible,personalArt));const url=URL.createObjectURL(new Blob([content],{type:"application/json"})),link=node("a","",{href:url,download:"accord-schede-personali.json"});document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)});
$("qolActionsClose").addEventListener("click", () => $("qolActionsDialog").close());
$("qolActionsDialog").addEventListener("close", () => {
  const origin = qolActionsOrigin, dialog = $("qolActionsDialog"), body = $("qolActionsBody");
  qolActionsOrigin = null;
  if (origin?.coverUrl) URL.revokeObjectURL(origin.coverUrl);
  const active = document.activeElement;
  const restoreFocus = !active || active === document.body || active === document.documentElement
    || origin?.options.contains(active) || dialog.contains(active);
  if (origin?.options.isConnected) {
    for (const child of [...origin.options.children].slice(1)) child.remove();
    if (origin.footer && origin.card.isConnected) origin.card.insertBefore(origin.footer, origin.options);
    if (origin.controls) origin.options.append(...origin.controls);
    else {
      body.querySelector(".suite-supports")?.remove();
      origin.options.append(...body.children);
    }
  }
  body.replaceChildren();
  dialog.classList.remove("album-full-sheet");
  $("qolActionsClose").textContent = "";
  $("qolActionsClose").setAttribute("aria-label", "Chiudi");
  render();
  if (origin?.returnFocus?.isConnected && (restoreFocus || $("addDialog").open)) origin.returnFocus.focus({ preventScroll: true });
  else if (restoreFocus && !document.querySelector("dialog[open]")) {
    [...$("albumList").children].find(card => card.dataset.id === origin?.id)?.querySelector(".album-options>summary")?.focus({ preventScroll: true });
  }
});
$("qolGenreApply").addEventListener("click", async () => {
  if (busy || !store || $("choiceDialog").open) return;
  const openedStore = store;
  try {
    const draft = openedStore.bulkGenreSnapshot([...qolSelection], $("qolGenre").value);
    const changed = draft.rows.filter(row => !row.existing).length;
    if (!changed) { report("Il genere è già presente negli album selezionati. Nessuna modifica."); return; }
    const { visible } = collectionRows(store.state.albums, store.state.physical, collectionFilters());
    const matching = new Set(visible.map(row => row.id));
    const outside = draft.rows.filter(row => !matching.has(row.id)).length;
    const parts = [node("p", `Genere da aggiungere: ${draft.genre}. Cambierebbero: ${changed} · Invariati: ${draft.rows.length - changed}.`)];
    if (outside) parts.push(node("p", `Selezionati fuori dai filtri attivi: ${outside}.`));
    parts.push(node("p", "Il genere principale già assegnato non cambia. Se manca, il nuovo genere diventa il principale."));
    const list = node("ul");
    for (const row of draft.rows.slice(0, 50)) {
      list.append(node("li", `${row.artist} · ${row.name}: ${row.existing ? "genere già presente" : "genere da aggiungere"}${matching.has(row.id) ? "" : " (fuori dai filtri)"}`));
    }
    parts.push(list);
    if (draft.rows.length > 50) parts.push(node("p", `Altri album selezionati non elencati: ${draft.rows.length - 50}.`));
    if (await choice("Conferma aggiunta genere", parts, [["cancel", "Annulla"], ["apply", "Conferma aggiunta"]]) !== "apply") return;
    if (busy || store !== openedStore) throw new Error("La raccolta è cambiata. Riapri la conferma.");
    const saved = openedStore.applyBulkGenre(draft);
    $("qolClear").click();
    if (saved) report(`Genere aggiunto a ${saved} album sul dispositivo. Sincronizza per aggiornare la raccolta condivisa.`);
  } catch (error) { report(error.message, true); }
});
for(const [id,format] of [["qolCD","cd"],["qolVinyl","vinyl"]])$(id).addEventListener("click",async()=>{if(!qolSelection.size||busy)return;if(await suiteConfirm("Segnare "+qolSelection.size+" supporti come posseduti?")){if(mutate(()=>store.addPhysicalMany([...qolSelection],format)))$("qolClear").click()}});
$("qolPick").addEventListener("click", () => run(async () => {
  const title = "Cosa ascolto oggi?";
  const timeLabel = node("label", "Minuti disponibili (0 = nessun limite)");
  const minutesInput = node("input", "", { type:"number", min:"0", max:"1440", step:"1", value:"0", inputmode:"numeric", required:"" });
  timeLabel.append(minutesInput);
  const ratingLabel = node("label", "Voto minimo"), ratingInput = node("select");
  for (const value of [0,3,3.5,4,4.5,5]) {
    ratingInput.append(node("option", value ? String(value).replace(".", ",") : "Qualsiasi", { value:String(value) }));
  }
  ratingLabel.append(ratingInput);
  const scopeLabel = node("label"), scopeInput = node("input", "", {type:"checkbox"});
  scopeLabel.append(scopeInput, document.createTextNode("Limita ai filtri attivi della raccolta"));
  if (await choice(title, [
    node("p", "Parto da tutta la lista Da ascoltare. Uso voti, preferiti, artisti e generi che hai già indicato. Non invento una cronologia e non cerco online."),
    timeLabel, ratingLabel, scopeLabel
  ], [["cancel","Annulla"],["pick","Suggerisci"]], action => action!=="pick" || minutesInput.reportValidity()) !== "pick") return;
  const minutes = Number(minutesInput.value), minRating = Number(ratingInput.value);
  const albums=store.state.albums, favoriteIds=store.state.preferences.favoriteIds||[];
  const candidateIds=scopeInput.checked
    ? new Set(collectionRows(albums,store.state.physical,collectionFilters()).visible.map(row=>row.album?.id).filter(Boolean))
    : null;
  const result=describeAlbumSuggestions(albums,{favoriteIds,durations:store.durations(),minutes:minutes||null,minRating,candidateIds,limit:8});
  const timeNotes=[
   result.missingDuration ? "Senza durata nota: "+result.missingDuration+"." : "",
   result.overTime ? "Oltre il tempo disponibile: "+result.overTime+"." : ""
  ].filter(Boolean).join(" ");
  if(!result.items.length){
   const parts=[node("p",scopeInput.checked?"Nessun album in Da ascoltare corrisponde ai filtri attivi e ai limiti scelti.":"Nessun album in Da ascoltare corrisponde ai limiti scelti.")];
   if(timeNotes)parts.push(node("p",timeNotes+" Puoi riprovare con 0 minuti."));
   await choice(title,parts,[["cancel","Chiudi"]]);return;
  }
  const labelReason=reason=>{
   switch(reason.code){
    case "favorite":return "È uno dei tuoi preferiti.";
    case "artist":return "Nella tua raccolta hai già apprezzato un album di questo artista.";
    case "genres":return "Generi in comune con album che apprezzi: "+reason.labels.join(", ")+".";
    case "ownRating":return "Hai dato a questo album "+String(reason.value).replace(".",",")+" su 5.";
    default:return "È nella lista Da ascoltare; non ho trovato un’affinità verificabile.";
   }
  };
  for (const [index,{album,duration,reasons}] of result.items.entries()) {
    const why=node("ul");
    for(const reason of reasons)why.append(node("li",labelReason(reason)));
    const parts=[node("p","Suggerimento "+(index+1)+" di "+result.items.length),node("p",album.artist+" — "+album.name),
      node("p",duration?"Durata: "+durationText(duration):"Durata non disponibile."),why];
    if(timeNotes)parts.push(node("p",timeNotes));
    const actions=[["cancel","Chiudi"],["show","Mostra album"]];
    if(index+1<result.items.length)actions.push(["next","Altro suggerimento"]);
    const selected=await choice(title,parts,actions);
    if(selected==="show"){revealCollectionAlbum(album.id);return;}
    if(selected!=="next")return;
  }
}));

$("qolQueue").addEventListener("click", async () => {
  await run(async () => {
    const title = "Coda per tempo disponibile";
    const saved = readTimedQueue(localStorage);
    const lock = navigator.locks?.request
      ? (name, action) => navigator.locks.request(name, action) : null;
    const label = node("label", "Minuti disponibili");
    const input = node("input", "", { type:"number", min:"1", max:"1440", step:"1", value:"90", inputmode:"numeric", required:"" });
    label.append(input);
    const actions = [["cancel","Annulla"],["preview","Mostra anteprima"]];
    if (saved.ids.length) actions.push(["saved","Apri coda salvata"]);
    const selected = await choice(title, [node("p", "Anteprima da Da ascoltare con i filtri attivi. Gli album senza durata non entrano nella coda."), label],
      actions, action => action !== "preview" || input.reportValidity());
    if (selected === "saved") {
      const current = readTimedQueue(localStorage);
      const albumsById = new Map(store.state.albums.map(album => [album.id, album]));
      const list = node("ol"), durations = store.durations();
      const names = id => {
        const album = albumsById.get(id);
        return album ? album.artist + " — " + album.name : "Album non più presente nella raccolta";
      };
      const entryText = id => names(id) + (albumsById.has(id)
        ? durations[id] ? " · " + durationText(durations[id]) : " · durata non disponibile" : "");
      for (const id of current.ids) list.append(node("li", entryText(id)));
      const body = [node("p", "Coda su questo profilo del browser. Non sincronizzata e non inclusa nel backup musicale.")];
      body.push(current.ids.length ? list : node("p", "Non c’è una coda salvata."));
      const commands = [["cancel","Torna alla raccolta"]];
      if (lock && current.ids.length) commands.push(["edit","Modifica coda"],["clear","Svuota coda"]);
      const savedAction = await choice("Coda salvata", body, commands);
      if (savedAction === "clear" &&
          await suiteConfirm("Svuotare solo la coda salvata su questo profilo? La raccolta rimane invariata.")) {
        await saveTimedQueue(localStorage, [], current.snapshot, lock);
        report("Coda locale svuotata.");
      } else if (savedAction === "edit" && lock) {
        let draft = [...current.ids];
        const rows = node("ol"), status = node("p", "", { role:"status", "aria-live":"polite" });
        const modified = () => draft.length !== current.ids.length || draft.some((id, i) => id !== current.ids[i]);
        const refreshSave = () => {
          const save = $("choiceDialog").querySelector('button[value="save-edit"]');
          if (save) save.disabled = !modified();
        };
        function repaint(focusIndex = -1, focusAction = "") {
          rows.replaceChildren();
          const focusables = [];
          for (const [index, id] of draft.entries()) {
            const item = node("li", "", { tabindex:"-1" }), controls = node("div", "", { class:"dialog-actions" });
            item.append(node("p", entryText(id)), controls);
            const buttons = {};
            for (const [action, label, disabled] of [
              ["up", "Sposta su", index === 0], ["down", "Sposta giù", index === draft.length - 1],
              ["remove", "Togli dalla coda", draft.length === 1]
            ]) {
              const button = node("button", label, { type:"button", class:"secondary",
                "aria-label": label + " — " + names(id) + ", posizione " + (index + 1) });
              button.disabled = disabled;
              button.addEventListener("click", () => {
                draft = editTimedQueue(draft, index, action);
                const to = action === "remove" ? Math.min(index, draft.length - 1) : index + (action === "up" ? -1 : 1);
                repaint(to, action);
                status.textContent = action === "remove"
                  ? "Tolto dalla coda: " + names(id) + "."
                  : names(id) + ": posizione " + (to + 1) + " di " + draft.length + ".";
              });
              buttons[action] = button; controls.append(button);
            }
            focusables.push({ item, buttons }); rows.append(item);
          }
          refreshSave();
          const next = focusables[focusIndex];
          if (next) {
            const same = next.buttons[focusAction], other = Object.values(next.buttons).find(button => !button.disabled);
            (same && !same.disabled ? same : other || next.item).focus();
          }
        }
        repaint();
        const decision = choice("Modifica coda salvata", [
          node("p", "Cambia l’ordine o togli album solo da questa coda. La raccolta non cambia. Per togliere l’ultimo album usa «Svuota coda»."),
          rows, status
        ], [["cancel","Annulla"],["save-edit","Salva modifiche"]], modified);
        refreshSave();
        if (await decision === "save-edit" && modified()) {
          await saveTimedQueue(localStorage, draft, current.snapshot, lock);
          report("Coda locale aggiornata, senza modificare la raccolta.");
        }
      }
      return;
    }
    if (selected !== "preview") return;
    const { visible } = collectionRows(store.state.albums, store.state.physical, collectionFilters());
    const minutes = Number(input.value);
    const plan = previewTimedListeningQueue(visible, store.durations(), minutes);
    const body = [node("p", plan.entries.length
      ? "Totale: " + durationText(plan.durationMs) + " su " + minutes + " min disponibili."
      : "Nessun album con durata nota rientra nel tempo e nei filtri scelti.")];
    if (plan.entries.length) {
      body.push(node("p", "Parto dai tuoi album Da ascoltare, con i filtri attivi. Scelgo prima quelli con voto più alto; a parità, vado in ordine alfabetico."));
      const remaining = !plan.remainingMs ? "Nessun tempo rimasto."
        : plan.remainingMs < 60_000 ? "Tempo rimasto: meno di 1 min."
        : "Tempo rimasto: circa " + durationText(plan.remainingMs) + ".";
      body.push(node("p", remaining));
    }
    if (plan.overBudget) body.push(node("p", plan.overBudget === 1
      ? "1 album non rientrava nel tempo rimasto." : plan.overBudget + " album non rientravano nel tempo rimasto."));
    if (plan.missing) body.push(node("p", "Album esclusi perché senza durata: " + plan.missing + "."));
    if (plan.duplicates) body.push(node("p", "Edizioni simili escluse: " + plan.duplicates + "."));
    if (plan.entries.length) {
      const list = node("ol");
      for (const { album, duration } of plan.entries) {
        list.append(node("li", album.artist + " — " + album.name + " · " + durationText(duration)));
      }
      body.push(list, node("p", lock
        ? "Se la salvi, la coda resta su questo profilo e non avvia la riproduzione."
        : "Il salvataggio sicuro non è disponibile in questo browser. L’anteprima non avvia la riproduzione."));
    }
    const commands = [["cancel","Torna alla raccolta"]];
    if (lock && plan.entries.length) commands.push(["save", saved.ids.length ? "Sostituisci coda locale" : "Salva coda su questo dispositivo"]);
    if (await choice(title, body, commands) === "save") {
      await saveTimedQueue(localStorage, plan.entries.map(({ album }) => album.id), saved.snapshot, lock);
      report("Coda salvata su questo profilo, senza modificare la raccolta.");
    }
  });
  if (!document.querySelector("dialog[open]")) $("openCollectionTools").focus({ preventScroll:true });
});

// Restore the current view and scroll only within this browser session.
let resume=null;try{resume=JSON.parse(sessionStorage.getItem("accord-qol:resume")||"null")}catch{}
if(resume&&resume.view&&!new URL(location.href).searchParams.has("code")&&!location.hash){qolApplyView(resume.view);visibleLimit=Math.max(40,Math.min(20000,Number(resume.limit)||40));render();requestAnimationFrame(()=>window.scrollTo({top:Math.max(0,Number(resume.scroll)||0),behavior:"auto"}))}else render();
function rememberView(){try{sessionStorage.setItem("accord-qol:resume",JSON.stringify({view:qolCurrent(),limit:visibleLimit,scroll:scrollY}))}catch{}}
window.addEventListener("pagehide",rememberView);document.addEventListener("visibilitychange",()=>{if(document.hidden)rememberView()});
$("collectionHome").addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: "auto" });
  $("collectionTitle").focus({ preventScroll: true });
});
$("search").addEventListener("input", () => {
  revealedAlbum = null; revealOrigin = null; visibleLimit = 40; closeAlbumOptions(); render();
});
["statusFilter", "genreFilter", "formatFilter", "metadataFilter", "durationFilter", "favoritesFilter"].forEach((id) => $(id).addEventListener("change", () => {
  revealedAlbum = null; revealOrigin = null; visibleLimit = 40; closeAlbumOptions(); render();
}));
$("moreAlbums").addEventListener("click", () => { visibleLimit += 40; render(); });
$("openQuickReview").addEventListener("click", () => {
  if (busy || !store) return;
  const { visible } = collectionRows(store.state.albums, store.state.physical, collectionFilters());
  const ids = visible.filter(({ album }) => album).map(({ id }) => id);
  if (!ids.length) { report("Nessun album nei filtri correnti da rivedere."); return; }
  quickReview = { ids, index: 0, scroll: scrollY };
  showQuickReview();
});
$("quickReviewDialog").addEventListener("cancel", (event) => {
  event.preventDefault(); void leaveQuickReview();
});
$("quickReviewDialog").addEventListener("close", () => {
  const scroll = quickReview?.scroll || 0;
  quickReview = null;
  requestAnimationFrame(() => { $("openCollectionTools").focus({ preventScroll: true }); window.scrollTo({ top: scroll }); });
});
$("reviewMetadata").addEventListener("click", () => run(reviewMetadata));
$("returnToFilters").addEventListener("click", () => {
  const origin = revealOrigin;
  revealedAlbum = null; revealOrigin = null; visibleLimit = origin?.limit || 40; render();
  requestAnimationFrame(() => window.scrollTo({ top: origin?.scroll || 0, behavior: "auto" }));
});
$("sync").addEventListener("click", () => run(performSync));
$("cancelDurations").addEventListener("click", () => durationAbort?.abort());
$("updateDurations").addEventListener("click", () => run(async () => {
  const client = await services(), known = store.durations();
  const missing = store.state.albums.filter((album) => !Object.hasOwn(known, album.id))
    .map((album) => ({ id: album.id, provider: client.provider }));
  if (!missing.length) {
    $("durationStatus").textContent = "Non ci sono durate mancanti. I fallimenti precedenti non vengono riprovati automaticamente.";
    return;
  }
  await runDurationRecovery(missing);
}));
$("durationFailures").addEventListener("click", (event) => {
  const button = event.target.closest("[data-retry-duration]");
  if (!button) return;
  try {
    const saved = durationFailures();
    const records = button.dataset.retryDuration === "all" ? Object.values(saved)
      : [saved[button.dataset.retryDuration]].filter(Boolean);
    if (records.length) void run(() => runDurationRecovery(records));
  } catch (error) { report(error.message, true); }
});
$("duplicates").addEventListener("click", () => {
  try { $("settingsDialog").close(); showDuplicates(); } catch (error) { report(error.message, true); }
});
$("addDialog").addEventListener("close",()=>{const active=document.activeElement;if(!document.querySelector("dialog[open]")&&!revealedAlbum&&(!active||active===document.body||active===$("openAdd")||$("addDialog").contains(active)))$("openAdd").focus({preventScroll:true})});
$("openAdd").addEventListener("click", async () => {
  await run(async () => {
  const client = await services(), provider=coverService();
  if(client.provider!==provider){client.select(provider);generation+=1;resultAlbums=[];renderResults();}
  $("catalogService").value = provider;
  $("catalogOverride").open = false;
  refreshCatalogSearches();
  suiteFeedback($("catalogStatus"),"Inserisci artista o titolo per cercare su "+musicServiceName(provider)+".","info");
  physicalCollection.showCatalog();
  $("addDialog").showModal();
  $("catalogBody").scrollTop = 0;
  });
  if ($("addDialog").open && !busy) $("catalogArtist").focus();
});
$("catalogService").addEventListener("change", () => run(async () => {
  (await services()).select($("catalogService").value); generation += 1; resultAlbums = []; renderResults();
  refreshCatalogSearches();
}));
$("recentCatalogSearches").addEventListener("change", () => {
  const value = $("recentCatalogSearches").value;
  if (!value) return;
  const fields = JSON.parse(value);
  for (const [key, id] of Object.entries(catalogInputs)) $(id).value = fields[key];
  $("catalogCorrections").replaceChildren();
});
$("clearCatalogSearches").addEventListener("click", async () => {
  try { clearCatalogSearches(localStorage, $("catalogService").value); refreshCatalogSearches(); }
  catch (error) {
    report(error.message, true);
    if (await choice("Ripristina ricerche recenti", [node("p", "Impossibile aggiornare le ricerche recenti. Eliminare soltanto "
      + "le ricerche recenti di tutti i cataloghi? Raccolta e account restano invariati.")],
    [["cancel", "Annulla"], ["clear", "Elimina cronologia ricerche"]]) === "clear") {
      try { localStorage.removeItem(RECENT_CATALOG_SEARCHES); refreshCatalogSearches(); }
      catch (failure) { report(failure.message, true); }
    }
  }
});
$("suggestCatalogCorrections").addEventListener("click", () => {
  try {
    const provider = $("catalogService").value, output = $("catalogCorrections");
    const recent = recentCatalogSearches(localStorage, provider).map((value) => catalogSearchFields(provider, value));
    output.replaceChildren();
    for (const [key, albumField] of [["artist", "artist"], ["title", "name"]]) {
      const input = $(catalogInputs[key]);
      const candidates = [...store.state.albums.map((album) => album[albumField]), ...recent.map((row) => row[key])];
      for (const proposal of catalogSearchCorrections(input.value, candidates)) {
        const use = node("button", `${catalogLabels[key]}: ${proposal}`, { type: "button", class: "secondary" });
        use.addEventListener("click", () => { input.value = proposal; output.replaceChildren(); });
        output.append(use);
      }
    }
    if (!output.childElementCount) output.append(node("p", "Nessuna correzione locale affidabile."));
  } catch (error) { report(error.message, true); }
});
$("compareCatalogEditions").addEventListener("click", () => {
  try {
    const selected = resultAlbums.filter((album) => comparedEditions.has(album.id)).map((album) => ({
      ...album, ...resultMetadata.get(album.id), cover_url: resultCoverUrls.get(album.id),
      ...(store.durations()[album.id] ? { duration_ms: store.durations()[album.id] } : {}) }));
    showEditionComparison(selected, $("catalogService").value);
  } catch (error) { report(error.message, true); }
});
async function chooseTidalSearchArtists(artists, { complete }, controller) {
  const fieldset = node("fieldset"), count = node("p", "0 artisti selezionati", { "aria-live": "polite" });
  fieldset.append(node("legend", "Artisti TIDAL corrispondenti"));
  const options = artists.map(({ id, name, photoUrl }) => {
    const checkbox = node("input", "", { type: "checkbox" });
    const label = node("label", "", { class: "tidal-artist-option" });
    const photo = node("span", "", { class: "tidal-artist-photo", title: "Foto non disponibile", "aria-hidden": "true" });
    if (photoUrl) {
      const image = node("img", "", { alt: "", width: "44", height: "44", loading: "lazy",
        decoding: "async", referrerpolicy: "no-referrer" });
      image.addEventListener("load", () => photo.removeAttribute("title"), { once: true });
      image.addEventListener("error", () => image.remove(), { once: true });
      image.src = photoUrl;
      photo.append(image);
    }
    label.append(checkbox, photo, node("span", name));
    const row = node("div"); row.append(label); fieldset.append(row);
    return { id, checkbox };
  });
  const selected = () => options.filter(({ checkbox }) => checkbox.checked).map(({ id }) => id);
  const canConfirm = () => selected().length > 0 && selected().length <= 5;
  fieldset.addEventListener("change", () => {
    const size = selected().length;
    count.textContent = `${size} artisti selezionati${size > 5 ? " · Riduci la selezione a 5." : ""}`;
    $("choiceDialog").querySelector('button[value="search"]').disabled = !canConfirm();
  });
  const answer = choice("Scegli gli artisti TIDAL", [
    node("p", "Seleziona fino a 5 artisti. Leggeremo solo le discografie selezionate."),
    ...(!complete ? [node("p", "Elenco parziale: il catalogo ha altre pagine non lette.")] : []),
    fieldset, count,
  ], [["cancel", "Annulla"], ["search", "Cerca album"]], canConfirm, controller.signal);
  const confirm = $("choiceDialog").querySelector('button[value="search"]');
  if (confirm) confirm.disabled = true;
  if (await answer !== "search") controller.abort();
  controller.signal.throwIfAborted();
  return selected();
}
$("catalogForm").addEventListener("submit", (event) => {
  event.preventDefault();
  run(async () => {
    const client = await services(), current = ++generation;
    if (!$("addDialog").open) return;
    const { criteria, query, reference } = catalogSearchInput(client.provider, catalogFields());
    rememberCatalogSearch(localStorage, client.provider, criteria);
    refreshCatalogSearches();
    const controller = new AbortController();
    catalogAbort = controller; resultAlbums = []; renderResults(); disable();
    report("Ricerca in corso… Puoi annullarla.",false,"working");
    try {
      const albums = await client.search(query, { signal: controller.signal, reference, criteria,
        chooseArtists: (artists, info) => chooseTidalSearchArtists(artists, info, controller) });
      if (current !== generation) throw new Error("Ricerca cambiata: risultati scartati.");
      resultAlbums = albums.map(validateAlbum);
      resultCoverUrls = new Map(resultAlbums.map((album) => [album.id, client.coverUrl(album)]).filter(([, url]) => url));
      resultMetadata = new Map(resultAlbums.map((album) => [album.id, client.releaseMetadata(album)]));
      renderResults();
      report(resultAlbums.length ? `${resultAlbums.length} ${resultAlbums.length===1?"risultato":"risultati"} prima dei filtri Live, Singoli ed EP.`
        : "Nessuna corrispondenza. Modifica i criteri o incolla il link dell’album.");
    } catch (error) {
      if (error.name === "AbortError" && controller.signal.aborted) report("Ricerca annullata. Puoi riprovare.");
      else if (error.name === "TimeoutError") throw new Error("Il catalogo non ha risposto. Riprova o incolla il link dell'album.");
      else if (error.name === "AbortError") throw new Error("Connessione al catalogo interrotta. Nessun album aggiunto: riprova la ricerca.");
      else if (/TIDAL HTTP (401|403)\b/.test(error.message)) throw new Error("Accesso TIDAL non valido. Verifica le impostazioni e ricollega il servizio.");
      else { const message = catalogTransportFailure(error); if (message) throw new Error(message); throw error; }
    } finally { catalogAbort = null; }
  });
});
for (const id of ["catalogLive", "catalogSingle", "catalogEp"]) $(id).addEventListener("change", renderResults);
$("cancelCatalogSearch").addEventListener("click", () => catalogAbort?.abort());
$("addDialog").addEventListener("close", () => catalogAbort?.abort());
$("addDialog").addEventListener("cancel", () => catalogAbort?.abort());
$("openSettings").addEventListener("click", () => run(async () => {
  await services();
  $("owner").value = localStorage.getItem("accord-album-owner") || "";
  $("githubToken").value = "";
  $("githubToken").placeholder = localStorage.getItem("accord-album-token") ? "Già salvato; lascia vuoto per mantenerlo" : "Codice di accesso GitHub";
  $("settingsService").value = coverService();
  $("settingsAccessService").value = coverService();
  $("linkTarget").value = localStorage.getItem(MUSIC_LINK_TARGET_KEY) === "web" ? "web" : "app";
  await serviceSettings();
  const settingsDialog = $("settingsDialog");
  for (const row of settingsDialog.querySelectorAll(".album-settings-row details[open], .album-settings-row[open]")) row.open = false;
  settingsDialog.showModal();
}).then(() => {
  const dialog = $("settingsDialog");
  if (!dialog.open) return;
  dialog.querySelector(".dialog-heading button").focus({preventScroll:true});
  dialog.querySelector(".suite-panel-body").scrollTop = 0;
}));
let musicBackupUrl, musicBackupPreview, musicBackupRequest = 0, musicBackupApplying = false;
const musicBackupMessage = value => { $("musicBackupStatus").textContent = value; };
$("musicBackupExport").addEventListener("click", async () => {
  if (!store || busy) return;
  const link = $("musicBackupDownload");
  link.hidden = true;
  if (musicBackupUrl) { URL.revokeObjectURL(musicBackupUrl); musicBackupUrl = undefined; }
  try {
    const text = await exportAlbumMusic(store, localStorage);
    musicBackupUrl = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    link.href = musicBackupUrl; link.hidden = false;
    musicBackupMessage("Copia pronta. Tocca Scarica backup musicale e salva il file separatamente.");
  } catch (error) { musicBackupMessage(error.message); }
});
$("musicBackupInput").addEventListener("change", async () => {
  if (musicBackupApplying) return;
  const input = $("musicBackupInput"), file = input.files?.[0], generation = ++musicBackupRequest;
  input.value = ""; musicBackupPreview = null;
  const list = $("musicBackupCounts"); list.replaceChildren(); list.hidden = true;
  $("musicBackupRestore").disabled = true;
  if (!file) return;
  try {
    if (file.size > MAX_BACKUP_BYTES) throw Error("File troppo grande per la verifica locale.");
    const expected = recoveryDestination(rawAlbumStorage);
    const data = await inspectAlbumMusic(await file.text());
    if (generation !== musicBackupRequest) return;
    list.append(...backupCounts(data).map(([label, count]) => node("li", `${label}: ${count}`)));
    list.hidden = false;
    musicBackupPreview = { data, expected };
    $("musicBackupRestore").disabled = !expected.clean || !navigator.locks?.request;
    musicBackupMessage(!expected.clean ? "File verificato. Ripristino bloccato: questo profilo non è vuoto."
      : navigator.locks?.request ? "File verificato. Finora nessun dato è stato modificato."
        : "File verificato. Il browser non offre il blocco necessario al ripristino sicuro.");
  } catch (error) { if (generation === musicBackupRequest) musicBackupMessage(error.message); }
});
$("musicBackupRestore").addEventListener("click", async () => {
  if (musicBackupApplying || busy || !musicBackupPreview) return;
  const preview = musicBackupPreview;
  musicBackupApplying = true;
  const button = $("musicBackupRestore"), input = $("musicBackupInput");
  button.disabled = true; input.disabled = true;
  try {
    if (!await suiteConfirm("Ripristinare la copia in questo profilo vuoto, senza sincronizzare?")) return;
    await restoreAlbumMusic(rawAlbumStorage, preview.data, preview.expected, navigator.locks);
    location.reload();
  } catch (error) { musicBackupMessage(error.message); musicBackupPreview = null; }
  finally { musicBackupApplying = false; input.disabled = false; button.disabled = !musicBackupPreview; }
});
if (albumRecoveryProfile()) {
  $("musicBackupRestore").disabled = true;
  musicBackupMessage("Copia recuperata in questo profilo locale. Sincronizzazione disattivata.");
}
window.addEventListener("storage", event => {
  if (event.key === RECOVERY_KEY && event.oldValue === null && event.newValue !== null) location.reload();
});
window.addEventListener("pagehide", () => { if (musicBackupUrl) URL.revokeObjectURL(musicBackupUrl); });

let credentialBackupUrl;
function clearCredentialPassword() {
  $("credentialPassword").value = ""; $("credentialConfirm").value = "";
}
$("credentialExport")?.addEventListener("click", () => run(async () => {
  const password=$("credentialPassword").value;
  try {
    if(password!==$("credentialConfirm").value) throw Error("Le password non coincidono.");
    const encrypted=await exportCredentials(localStorage,sessionStorage,password);
    if(credentialBackupUrl) URL.revokeObjectURL(credentialBackupUrl);
    credentialBackupUrl=URL.createObjectURL(new Blob([encrypted],{type:"application/json"}));
    const link=$("credentialDownload"); link.href=credentialBackupUrl; link.hidden=false;
    $("credentialStatus").textContent="Backup pronto. Tocca Scarica backup cifrato e salvalo nell'app File. Conserva la password separatamente.";
  } catch(error) { $("credentialStatus").textContent=error.message; }
  finally { clearCredentialPassword(); }
}));
$("credentialRestore")?.addEventListener("click", () => run(async () => {
  const password=$("credentialPassword").value, file=$("credentialFile").files[0];
  try {
    if(!file || file.size>524288) throw Error("Seleziona un file di backup valido.");
    const values=await decryptCredentials(await file.text(),password);
    if(!await suiteConfirm("Ripristinare le credenziali dal backup? Gli accessi dei servizi inclusi saranno sostituiti. La raccolta non viene modificata.")) return;
    const count=restoreCredentials(localStorage,sessionStorage,values);
    $("credentialStatus").textContent="Ripristinate "+count+" voci. Riavvia l'app e verifica gli accessi.";
    location.reload();
  } catch(error) { $("credentialStatus").textContent=error.message; }
  finally { clearCredentialPassword(); $("credentialFile").value=""; }
}));
$("settingsDialog")?.addEventListener("close", () => {
  const active=document.activeElement;if(!document.querySelector("dialog[open]")&&(!active||active===document.body||active===$("openSettings")||$("settingsDialog").contains(active)))$("openSettings").focus({preventScroll:true});
  clearCredentialPassword();
  if(credentialBackupUrl) { URL.revokeObjectURL(credentialBackupUrl); credentialBackupUrl=undefined; }
  $("credentialDownload").removeAttribute("href"); $("credentialDownload").hidden=true;
});
$("settingsAccessService").addEventListener("change", () => run(serviceSettings));
$("settingsService").addEventListener("change", () => run(async()=>{
  if(coverScanInProgress||collectionAssociationOpen){
    $("settingsService").value=coverService();
    report("Termina o interrompi la ricerca prima di cambiare servizio.",true);return;
  }
  const provider=$("settingsService").value;
  localStorage.setItem(PREFERRED_CATALOG_KEY,provider);
  $("settingsAccessService").value=provider;
  await serviceSettings();render();
}));
$("copyRedirectUri").addEventListener("click", async () => {
  const field = $("redirectUri");
  try { await navigator.clipboard.writeText(field.value); $("redirectStatus").textContent = "Indirizzo di ritorno copiato."; }
  catch { field.focus(); field.select(); $("redirectStatus").textContent = "Copia manualmente l’indirizzo selezionato."; }
});
$("initialLibraryPreview").addEventListener("click", async () => {
  await run(async () => {
  if (albumRecoveryProfile()) throw new Error("La copia recuperata resta separata dall’archivio online.");
  const parts = await sync.previewInitialLibrary();
  const list = node("ul");
  for (const [label, value] of [
    ["Album", parts.albums], ["Con note", parts.notes], ["Preferiti", parts.favorites],
    ["CD", parts.cds], ["Vinili", parts.vinyl], ["Durate", parts.durations],
    ["Associazioni di edizione", parts.editions], ["Riferimenti a copertine personali", parts.coverReferences],
  ]) list.append(node("li", `${label}: ${value}`));
  const answer = await choice("Raccolta online: anteprima", [
    node("p", "Contenuto dell’archivio privato online. I dati rimasti solo sulla vecchia installazione potrebbero non essere inclusi."),
    list, node("p", "Scarica una copia solo su questo dispositivo. Nessun dato verrà inviato a GitHub."),
  ], [["cancel", "Annulla"], ["download", "Scarica su questo dispositivo"]]);
  if (answer !== "download") return;
  report("Scaricamento della raccolta privata…");
  await sync.downloadInitialLibrary(parts,{lock:navigator.locks,canCommit:()=>!document.hidden});
  report("Raccolta scaricata su questo dispositivo. Nessun dato inviato a GitHub.");
  });
  if ($("settingsDialog").open && !$("choiceDialog").open) $("initialLibraryPreview").focus({preventScroll:true});
});
$("githubForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const saved = mutate(() => {
    const owner = $("owner").value.trim(), token = $("githubToken").value.trim();
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner)) throw new Error("Account GitHub non valido.");
    if (!token && !localStorage.getItem("accord-album-token")) throw new Error("Inserisci il token di accesso.");
    if (token && /[\r\n]/.test(token)) throw new Error("Token GitHub non valido.");
    localStorage.setItem("accord-album-owner", owner);
    if (token) localStorage.setItem("accord-album-token", token);
    localStorage.setItem("accord-album-autosync", "0");
    $("githubToken").value = "";
  });
  if (saved) report("Collegamento salvato. Sincronizza per completarlo.");
});
$("connectService").addEventListener("click", () => run(async () => {
  const client = await services(), provider = $("settingsAccessService").value;
  const url = await client.connect(provider, { clientId: $("clientId").value, appId: $("qobuzAppId").value, token: $("qobuzToken").value });
  $("qobuzAppId").value = ""; $("qobuzToken").value = "";
  if (url) location.assign(url);
  else { await serviceSettings(); report("Qobuz collegato."); }
}));
$("disconnectService").addEventListener("click", () => run(async () => {
  const client = await services(); client.disconnect($("settingsAccessService").value);
  await serviceSettings(); report("Servizio scollegato.");
}));
$("linkTarget").addEventListener("change", () => {
  try { localStorage.setItem(MUSIC_LINK_TARGET_KEY, $("linkTarget").value); render(); }
  catch (error) { report(error.message, true); }
});
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => $(button.dataset.close).close()));
window.addEventListener("storage", (event) => {
  if (event.key === PERSONAL_ART_KEY) {
    try { personalArt = readPersonalCovers(localStorage); render(); }
    catch (error) { report(error.message, true); }
  }
  if ([MUSIC_LINK_TARGET_KEY, PREFERRED_CATALOG_KEY, EDITION_LINKS_KEY,
    "accord-listening-album-durations-v1", "accord-listening-queue-v1"].includes(event.key)) render();
  if(event.key==="accord-suite:desired-outbox"||event.key===null){
    for(const panel of document.querySelectorAll("[data-suite-support]"))panel.refreshSupport?.();
    suiteRefreshQueued=true;
  }
  if (event.key === null || event.key === "accord-album-pwa-v1" || event.key === PHYSICAL_KEY) {
    report("Raccolta modificata in un'altra scheda. Ricarica prima di continuare.", true);
  }
});
function supportPanel(artist,title){
 const panel=node("section","",{class:"suite-supports"});panel.dataset.suiteSupport="1";
 let lastDraw="";
 function draw(){
  let intents=[];try{intents=localWishIntents()}catch{}
  const signature=JSON.stringify([busy,supportActionPending,store.state.physical,scoutLive,intents]);
  if(signature===lastDraw)return;
  lastDraw=signature;
  panel.replaceChildren(node("p","SUPPORTI FISICI",{class:"suite-section-label"}));
  const same=x=>wishText(x.artist)===wishText(artist)&&wishText(x.album||x.title)===wishText(title);
  const albumKey=physicalKey(artist,title);
  const physical=store.state.physical.find(x=>physicalKey(x.artist,x.title)===albumKey)||{};
  let local=[];try{local=localWishIntents()}catch{}
  for(const [format,key,name] of [["CD","cd","CD"],["Vinyl","vinyl","Vinile"]]){
   const row=node("div","",{class:"suite-support-row"}),choices=node("div","",{class:"suite-view-picker",role:"group","aria-label":name});
   const conflict=local.some(x=>x.conflict&&same(x)&&x.format===format)||(scoutLive?.albumHeads||[]).some(x=>same(x)&&x.format===format&&x.rejected)||(scoutLive?.scoutHeads||[]).some(x=>same(x)&&x.format===format&&x.rejected&&(scoutLive?.albumHeads||[]).some(h=>h.id===x.rejected&&h.wanted));
   const pending=[...(scoutLive?.pending||[]),...local].filter(x=>!x.conflict&&same(x)&&x.format===format).at(-1);
   const observation=wishObservation(artist,title,format,scoutLive);
   const wanted=pending?pending.wanted:!!scoutLive?.rows.some(x=>same(x)&&x.format===format);
   const owned=!!physical[key],current=owned?"owned":wanted?"wanted":"none";
   row.append(node("label",name));
   for(const [value,label] of [["none","Nessuno"],["wanted","Desiderato"],["owned","Posseduto"]]){
    const button=node("button",label,{type:"button",class:"secondary","aria-pressed":String(current===value)});
    button.disabled=busy||supportActionPending||(!scoutLive&&value!=="owned"&&value!=="wanted"&&!owned&&!wanted);
    button.onclick=async()=>{
     if(albumRecoveryProfile()){report("Profilo recuperato locale: le operazioni verso Scout sono disattivate.",true);return;}
     if(busy||supportActionPending){report("Sincronizzazione in corso. Riprova tra poco.",true);return;}
     if(value===current&&!(owned&&wanted&&value==="owned")&&!conflict)return;
     supportActionPending=true;button.disabled=true;
     try{
      if(owned&&value!=="owned"&&!await suiteConfirm("Rimuovere "+name+" dai supporti posseduti?"))return;
      store.assertCurrent();
      const validate=()=>store.assertCurrent();
      if(value==="wanted"){await queueWishIntent(artist,title,format,true,validate,observation);if(owned){store.setPhysicalFormat(artist,title,key,false);suitePhysicalDirty=true}}
      else if(value==="owned"){if(!owned){store.setPhysicalFormat(artist,title,key,true);suitePhysicalDirty=true}if(wanted&&await suiteConfirm("Interrompere anche la ricerca in Scout per "+name+"?"))await queueWishIntent(artist,title,format,false,validate,observation)}
      else {if(wanted||conflict)await queueWishIntent(artist,title,format,false,validate,observation);if(owned){store.setPhysicalFormat(artist,title,key,false);suitePhysicalDirty=true}}
      report(name+" · "+label+". Modifica salvata sul dispositivo.");
     }catch(e){report(e.message,true)}
     finally{supportActionPending=false;if(suitePhysicalDirty)try{localStorage.setItem("accord-suite:physical-pending","1")}catch(e){report("Modifica locale salvata; sincronizzazione da verificare.",true)}lastDraw="";draw();clearUpdateWait();void refreshSuite()}
    };choices.append(button)
   }
   row.append(choices,node("p",conflict?"Modifica in conflitto. Riprova dopo aver verificato lo stato.":pending?"Sincronizzazione Scout in attesa":owned?(wanted?"Posseduto · anche monitorato":"Presente nella raccolta fisica"):wanted?"Monitorato da Scout":scoutLive?"Non monitorato":"Stato Scout non verificato",{class:"muted"}));panel.append(row)
  }
 }
 draw();panel.refreshSupport=draw;return panel;
}
function backgroundSyncAllowed(){
 // No automatic synchronization before a new installation has its own collection.
 const freshProfile = !store?.state.libraryOwner && !store?.state.albums.length && !store?.state.physical.length;
 return !freshProfile&&!albumRecoveryProfile()&&!supportActionPending&&!document.hidden&&navigator.onLine&&!document.querySelector("dialog[open]");
}
async function safePhysicalSync(scoutRows=[],onScoutConfirmed=()=>{},favoriteOnly=false,automatic=false){
 if(albumRecoveryProfile()||!sync||busy||sync.uncertainWrite()||(automatic&&!backgroundSyncAllowed()))return false;
 let completed=false;await run(async()=>{completed=await sync.sync({scoutRows,onScoutConfirmed,canCommit:automatic?backgroundSyncAllowed:()=>true,chooseConflicts:async()=>null,confirm:async p=>(!favoriteOnly||(!p.physicalOutgoing&&!p.physicalIncoming))&&!p.migrating&&!p.coversOutgoing&&!p.linksOutgoing&&!(p.linkChangesIncoming||[]).length&&!(p.durationOutgoing||[]).length&&!(p.durationIncoming||[]).length&&JSON.stringify(p.local)===JSON.stringify(p.albums)&&JSON.stringify(p.remote)===JSON.stringify(p.albums),onProgress:()=>{}});});
 return !!completed;
}
let lastFavoriteCheck=0;
async function refreshSuite(){
 if(albumRecoveryProfile())return;
 if(suiteSyncBusy||busy||!backgroundSyncAllowed()){suiteRefreshQueued=true;return;}
 if(!store)return;
 suiteRefreshQueued=false;
 suiteSyncBusy=true;
 const canStart=()=>!busy&&backgroundSyncAllowed();
 try{
  try{
   if(!await flushWishIntents(canStart)){suiteRefreshQueued=true;return;}
   if(!canStart()){suiteRefreshQueued=true;return;}
   const next=await readScoutWishlist();
   if(!canStart()){suiteRefreshQueued=true;return;}
   const changed=!scoutLive||JSON.stringify([next.rows,next.pending,next.albumHeads,next.scoutHeads])!==JSON.stringify([scoutLive.rows,scoutLive.pending,scoutLive.albumHeads,scoutLive.scoutHeads]);scoutLive=next;
   for(const p of document.querySelectorAll("[data-suite-support]"))p.refreshSupport?.();
   if(changed)render();
  }catch(e){
   // A definite 401 on this shared token won't be fixed by retrying the other repo.
   // Local intents remain queued until a confirmed mailbox write.
   if(e?.name==="AccordGitHubUnauthorized")throw e;
  }
  if(!canStart()){suiteRefreshQueued=true;return;}
  if(suitePhysicalDirty||localStorage.getItem("accord-suite:physical-pending")==="1"){
   if(await safePhysicalSync([],()=>{},false,true)){suitePhysicalDirty=false;localStorage.removeItem("accord-suite:physical-pending")}
   else if(!canStart()){suiteRefreshQueued=true;return;}
  }
  if(sync&&canStart()&&localStorage.getItem("accord-album-token")&&(store.state.favoriteIntents?.length||store.state.favoriteMergeIntents?.length||Date.now()-lastFavoriteCheck>=60000)){
   const needed=await sync.favoriteSyncNeeded();
   if(!canStart()){suiteRefreshQueued=true;return;}
   lastFavoriteCheck=Date.now();
   if(needed){suiteSyncState($("headerSyncState"),"working");const ok=await safePhysicalSync([],()=>{},true,true);if(!ok){if(!canStart()){lastFavoriteCheck=0;suiteRefreshQueued=true;}suiteSyncState($("headerSyncState"),"pending");report("Preferiti salvati sul dispositivo. La condivisione è in attesa; se necessario usa Sincronizza.");}}
  }
 }catch(e){
  suiteSyncState($("headerSyncState"),"error");
  const prefix=e?.name==="AccordGitHubUnauthorized"?e.message:"Sincronizzazione non disponibile.";
  report(prefix+" Le modifiche locali restano salvate.",true);
 }
 finally{suiteSyncBusy=false;clearUpdateWait();if(canStart()){for(const p of document.querySelectorAll("[data-suite-support]"))p.refreshSupport?.();if(suiteRefreshQueued)setTimeout(()=>void refreshSuite(),500)}}
}
async function chooseSupportAlbum(support, previous = null) {
  const {artist, title} = support;
  const normalize = value => value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const query = node("input", "", {type:"search", value:artist+" "+title, "aria-label":"Cerca artista o titolo"});
  const discogs = new URL("https://www.discogs.com/search/");
  discogs.searchParams.set("q",artist+" "+title);
  discogs.searchParams.set("type","release");
  if (support.cd !== support.vinyl) discogs.searchParams.set("format_exact",support.cd?"CD":"Vinyl");
  const reference = node("a","Verifica l’edizione su Discogs",{href:discogs.href,target:"_blank",rel:"noopener noreferrer"});
  const list = node("select","",{"aria-label":"Scheda da associare"});
  let candidates = [], catalog = false;
  function show(rows) {
    candidates = rows;
    list.replaceChildren(node("option",rows.length?"Scegli una scheda":"Nessuna corrispondenza",{value:""}));
    rows.forEach(album => list.append(node("option",album.artist+" — "+album.name+" · "+(album.year||"")+" "+providerName(album),{value:album.id})));
    if(rows.length===1)list.value=rows[0].id;
  }
  function local() {
    catalog=false;
    const terms=normalize(query.value).split(" ").filter(Boolean);
    show(terms.length?store.state.albums.filter(a=>terms.every(t=>normalize(a.artist+" "+a.name).includes(t))).slice(0,100):[]);
  }
  query.oninput=local; local();
  let notice="";
  for (;;) {
    const answer=await choice("Associa il supporto a un album",[
      node("p",artist+" — "+title+" · "+[support.cd&&"CD",support.vinyl&&"Vinile"].filter(Boolean).join(" e ")),
      reference,query,node("p",notice || (catalog?"Risultati del catalogo streaming":"Schede presenti nella raccolta")),list],
      [["cancel","Più tardi"],["search","Cerca nel catalogo streaming"],["preview","Vedi scheda"]]);
    if(answer==="cancel") return false;
    if(answer==="search") {
      try {
        const client=await services();
        const rows=(await client.search(query.value.trim())).map(validateAlbum);
        for(const album of rows){const url=client.coverUrl(album);if(url)resultCoverUrls.set(album.id,url)}
        catalog=true;show(rows);notice="";
      }catch(e){notice=e.message}
      continue;
    }
    const selected=candidates.find(a=>a.id===list.value);
    if(!selected){notice="Scegli una scheda o modifica la ricerca.";continue}
    const found=store.duplicate(selected);
    const album=found?.album || selected;
    if (!resultCoverUrls.has(album.id) && !urls.has(album.id)) {
      try {
        const data=await covers.get(album.id);
        if(data) urls.set(album.id,URL.createObjectURL(new Blob([data],{type:"image/jpeg"})));
        else {
          const url=await covers.getUrl(album.id);
          if(url && trustedCoverUrl(url)) resultCoverUrls.set(album.id,url);
        }
      } catch { /* La scheda resta consultabile se la copertina locale è indisponibile. */ }
    }
    const confirm=await choice("Conferma la scheda album",[comparison(album),node("p",found?
      "Il supporto sarà associato a questa scheda della raccolta.":"Questa scheda verrà aggiunta alla raccolta con il supporto scelto.")],
      [["cancel","Indietro"],["use","Conferma associazione"]]);
    if(confirm!=="use")continue;
    if(!found){
      const remote=await sync.checkAddition(album);
      if(remote)throw Error("Scheda già presente nella raccolta condivisa. Sincronizza Album e riprendi l’associazione.");
      if(store.add(album))throw Error("Raccolta cambiata. Ripeti la scelta.");
    }
    store.associateSupport(album.id,support,previous);
    if(!found){await cacheCatalogCover(album.id);await fetchAddedDuration(album)}
    render();
    return album;
  }
}
const inbox = $("transferInbox");
const pendingNotice = $("pendingTransfersNotice");
pendingNotice.addEventListener("click",()=>{if(!$("collectionTools").open)$("collectionTools").showModal();inbox.open=true;inbox.querySelector("summary")?.focus();});
$("collectionTools").addEventListener("close",()=>{inbox.open=false;if(pendingNotice.hidden)inbox.hidden=true;});
inbox.setAttribute("aria-busy","false");
async function refreshInbox(manual = false) {
  const dialogs = [...document.querySelectorAll("dialog[open]")];
  if (inboxBusy || busy || document.hidden || !navigator.onLine || dialogs.some(d=>d!==$("collectionTools")) || (dialogs.length && !manual)) return;
  if (albumRecoveryProfile() || !localStorage.getItem("accord-album-token")) {
    inbox.hidden=true;inbox.open=false;pendingNotice.hidden=true;return;
  }
  inboxBusy = true;
  inbox.setAttribute("aria-busy","true");
  const previousRetry=inbox.querySelector(".suite-transfer-refresh");if(previousRetry)previousRetry.disabled=true;
  try {
    let rows = await pendingTransfers();
    // Recheck after the asynchronous read: a modal may have opened meanwhile.
    const openDialogs=[...document.querySelectorAll("dialog[open]")];
    if(busy||document.hidden||!navigator.onLine||openDialogs.some(d=>d!==$("collectionTools")))return;
    const automaticDeferred=openDialogs.length>0;
    let autoFailed=false;
    const automatic=rows.filter(row=>row.automatic||row.cancelled===true);
    if(automatic.length&&!automaticDeferred){
      try{
        let confirmed=[];
        if(!await safePhysicalSync(automatic,result=>confirmed=result,false,true))autoFailed=true;
        else if(confirmed.length){
          await acknowledgeTransfers(confirmed);
          const ids=new Set(confirmed.map(row=>row.id));
          rows=rows.filter(row=>!ids.has(row.id));
        }
      }catch(e){autoFailed=true;report("Operazione Scout in attesa di sincronizzazione: "+e.message,true)}
    }
    pendingNotice.hidden = rows.length === 0;
    pendingNotice.textContent = rows.length + (rows.length === 1 ? " acquisto Scout da verificare" : " acquisti Scout da verificare");
    inbox.hidden = rows.length === 0 && !inbox.open;
    inbox.replaceChildren(node("summary","Acquisti da Scout ("+rows.length+")"));
    if (!rows.length) inbox.append(node("p","Nessun trasferimento in attesa.",{class:"empty-state"}));
    for(const row of rows){
      if(automaticDeferred&&(row.automatic||row.cancelled===true)){
        inbox.append(node("p","Sincronizzazione in attesa: "+row.artist+" — "+row.album+" · "+(row.format==="CD"?"CD":"Vinile"),{class:"muted"}));continue;
      }
      if(row.cancelled===true){
        const key=row.format==="CD"?"CD":"Vinile";
        const label=row.artist+" — "+row.album+" · "+key;
        if(autoFailed){inbox.append(node("p","Annullamento in attesa di sincronizzazione: "+label));continue;}
        const button=node("button","Verifica annullamento: "+label,{type:"button"});
        button.onclick=async()=>{
          if(busy||inboxBusy)return;
          inboxBusy=true;
          try{
            const answer=await choice("Verifica il possesso",[node("p",label),node("p","Non è possibile stabilire se possedevi già questo supporto prima dell’acquisto Scout. Nessuna rimozione automatica.")],[["cancel","Più tardi"],["keep","Mantieni possesso"],["remove","Rimuovi solo "+key]]);
            if(answer!=="keep"&&answer!=="remove")return;
            let confirmed=[];
            if(await safePhysicalSync([{...row,decision:answer}],result=>confirmed=result)&&confirmed.length){
              await acknowledgeTransfers(confirmed);report(answer==="remove"?"Possesso aggiornato.":"Possesso mantenuto.");
            }else report("Annullamento non completato: verifica le corrispondenze e sincronizza.",true);
          }catch(e){report(e.message,true)}finally{inboxBusy=false;void refreshInbox()}
        };inbox.append(button);continue;
      }
      const button=node("button",row.artist+" — "+row.album+" · "+(row.format==="CD"?"CD":"Vinile")+" · Scegli scheda",{type:"button"});
      button.onclick=async()=>{
        if(inboxBusy||busy)return;
        inboxBusy=true;
        try {
          await run(async()=>{
            const support={artist:row.artist,title:row.album,cd:row.format==="CD",vinyl:row.format==="Vinyl"};
            const album=await chooseSupportAlbum(support);
            if(!album)return;
            const synced=await performSync();
            const canonical=store.state.physical.find(p=>physicalKey(p.artist,p.title)===physicalKey(album.artist,album.name));
            if(synced && store.state.albums.some(a=>a.id===album.id) && canonical?.[support.cd?"cd":"vinyl"]) await acknowledgeTransfers([row]);
          });
        }finally{inboxBusy=false;void refreshInbox()}
      };
      inbox.append(button);
    }
  } catch(e) {
    const auth=e?.name==="AccordGitHubUnauthorized";
    const status=node("p");suiteFeedback(status,auth?"Aggiorna l’accesso GitHub in Impostazioni → Sincronizzazione.":"Impossibile aggiornare i trasferimenti. Riprova.","error");
    const details=node("details","",{class:"filter-disclosure suite-transfer-details"});details.append(node("summary","Dettagli tecnici"),node("p",e.message));
    inbox.hidden=false;
    pendingNotice.hidden=false;pendingNotice.textContent=auth?"Acquisti Scout: verifica accesso GitHub":"Acquisti Scout: verifica sincronizzazione";
    inbox.replaceChildren(node("summary","Acquisti da Scout"),status,...(auth?[]:[details]));
  }
  finally {
    const retry = node("button","Aggiorna elenco",{type:"button",class:"secondary suite-transfer-refresh"}); retry.onclick=()=>void refreshInbox(true);
    inbox.querySelector(".suite-transfer-refresh")?.remove();inbox.append(retry); inboxBusy = false;inbox.setAttribute("aria-busy","false");clearUpdateWait();
  }
}
const AUTO_RECEIVE_KEY="accord-album-auto-receive-v1";
let lastAutoReceive=0;
$("albumAutoReceive").checked=localStorage.getItem(AUTO_RECEIVE_KEY)==="1";
async function maybeReceiveLibrary() {
  const withAccess=()=>!!localStorage.getItem("accord-album-token");
  const allowed=()=>backgroundSyncAllowed()&&withAccess()&&localStorage.getItem(AUTO_RECEIVE_KEY)==="1";
  if(!sync||busy||suiteSyncBusy||inboxBusy||!allowed()||Date.now()-lastAutoReceive<120000)return;
  lastAutoReceive=Date.now();
  await run(async()=>{
    const result=await sync.refreshLibraryReceiveOnly({lock:navigator.locks,canCommit:allowed});
    $("albumAutoReceiveStatus").textContent=result.status==="received"?"Raccolta aggiornata su questo dispositivo. Nessun dato inviato."
      :result.status==="review"?"Aggiornamento in pausa: controlla le modifiche con Sincronizza."
      :result.status==="paused"?"Aggiornamento automatico non disponibile in questo momento."
      :"La raccolta è già aggiornata.";
  });
}
$("albumAutoReceive").addEventListener("change",()=>{
  try {
    localStorage.setItem(AUTO_RECEIVE_KEY,$("albumAutoReceive").checked?"1":"0");
    $("albumAutoReceiveStatus").textContent=$("albumAutoReceive").checked
      ?"Gli aggiornamenti saranno ricevuti alla prossima apertura o quando torni online."
      :"Ricezione automatica disattivata.";
    lastAutoReceive=0;
  }catch(e){report(e.message,true);}
});
const resumeAutoReceive=()=>{if(!document.hidden)void maybeReceiveLibrary()};
document.addEventListener("visibilitychange",resumeAutoReceive);
window.addEventListener("focus",resumeAutoReceive);
window.addEventListener("online",resumeAutoReceive);
window.addEventListener("pageshow",resumeAutoReceive);
void refreshInbox();void refreshSuite();
const resumeSuite=()=>{if(!document.hidden&&navigator.onLine){void refreshInbox();void refreshSuite()}};
const resumeFavorites=()=>{lastFavoriteCheck=0;resumeSuite()};
document.addEventListener("visibilitychange",resumeFavorites);
// The initial document already started its refresh. A restored document needs a fresh read.
window.addEventListener("pageshow",event=>{if(event.persisted)resumeFavorites()});
window.addEventListener("focus",resumeFavorites);window.addEventListener("online",resumeFavorites);
document.addEventListener("close",()=>{clearUpdateWait();setTimeout(resumeSuite,0)},true);
setInterval(resumeSuite,20000);
function receiveScout(){if(busy||!store)return;const intent=importIntent(location.hash);if(!intent)return;window.history.replaceState(null,"",location.pathname+location.search);void run(async()=>{if(await chooseSupportAlbum(intent))await performSync()})}
window.addEventListener("hashchange",receiveScout);
if(!new URL(location.href).searchParams.has("code"))receiveScout();
const callback = new URL(location.href);
if (callback.searchParams.has("code") || callback.searchParams.has("error")) {
  run(async () => {
    try { await (await services()).finish(location.href); report("Servizio musicale collegato."); }
    finally { history.replaceState(null, "", `${location.pathname}${location.hash}`); }
  });
}
function updateBlocked(){
 return busy || suiteSyncBusy || inboxBusy || supportActionPending || coverScanInProgress || Boolean(document.querySelector("dialog[open]:not(.suite-update-dialog)"));
}
function clearUpdateWait(){
 const feedback=$("feedback");
 if(feedback.dataset.updateWait==="true" && !updateBlocked()){
  delete feedback.dataset.updateWait;
  suiteFeedback(feedback,"");
 }
}
installSuiteUpdate({button:$("update"),script:"./sw.js",activation:"accord-activate-update",busy:updateBlocked,validate:()=>store.assertCurrent(),feedback:(message,state)=>{
 report(message,state==="error");
 suiteFeedback($("feedback"),message,state);
 if(state==="info" && updateBlocked())$("feedback").dataset.updateWait="true";
}});
