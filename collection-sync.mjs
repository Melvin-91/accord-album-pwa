import { FAVORITES_KEY, favoriteDocument, readFavoriteDocument, reconcileFavorites, favoritePending } from "./favorites-sync.mjs?v=1";
import { albumGitHubAuthError, SCOUT_ORIGIN_KEY, physicalTouchKeys, readScoutOrigins, sealScoutOrigins, reconcileScoutTransfers } from "./transfer-queue.mjs?v=6";
import { createSyncDocument, threeWayMerge, decodeCoverArchive, encodeCoverArchive,
  findCollectionAlbum, archiveAlbumNoteVersions } from "./core.mjs?v=54";
import { validateDurationDocument, validateDurationEntries, durationDocument, mergeDurations } from "./duration-sync.mjs?v=1";
import { readPhysicalDocument, mergePhysicalRecords, physicalKey } from "./physical-collection.mjs?v=2";
import { createUnifiedLibrary, readUnifiedLibrary, readMusicDocument, LIBRARY_FILE,
  LEGACY_LIBRARY_FILES } from "./unified-library.mjs?v=1";
import { validateEditionLinks, readEditionLinksDocument, editionLinksDocument,
  localEditionLinks, mergeEditionLinks } from "./edition-links-sync.mjs?v=1";

const API = "https://api.github.com";
const UNCERTAIN_WRITE_KEY = "accord-album-sync-uncertain-v1";
const LEGACY_PHYSICAL_WRITE_KEY = "accord-physical-sync-pending-v1";
const LIBRARY_WRITE_KEY = "accord-library-sync-pending-v1";
class UncertainGitHubWrite extends Error {}

export function githubCollectionSettings(storage) {
  const owner = (storage.getItem("accord-album-owner") || "").trim();
  const token = (storage.getItem("accord-album-token") || "").trim();
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) || !token || /[\r\n]/.test(token)) {
    throw new Error("Configura proprietario e token GitHub nelle impostazioni.");
  }
  return { owner, token };
}
function base64(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(value);
}
const equalAlbums = (left, right) => JSON.stringify([...left].sort((a, b) => a.id.localeCompare(b.id)))
  === JSON.stringify([...right].sort((a, b) => a.id.localeCompare(b.id)));
const equalPhysical = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function editionLinkChanges(before, after) {
  const changes = [];
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = Object.hasOwn(before, id) ? before[id] : {};
    const current = Object.hasOwn(after, id) ? after[id] : {};
    for (const provider of new Set([...Object.keys(old), ...Object.keys(current)])) {
      const previous = old[provider] ?? null, next = current[provider] ?? null;
      if (JSON.stringify(previous) !== JSON.stringify(next)) changes.push({ id, provider, previous, next });
    }
  }
  return changes;
}
const hasOtherOwner = (saved, owner) => Boolean(saved) && (typeof saved !== "string" || saved.toLowerCase() !== owner);
const hash = async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
  .map((byte) => byte.toString(16).padStart(2, "0")).join("");
async function gitBlobSha(bytes) {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const blob = new Uint8Array(header.length + bytes.length);
  blob.set(header); blob.set(bytes, header.length);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-1", blob))]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readPendingLibraryWrite(text) {
  if (text === null) return null;
  let marker;
  try { marker = JSON.parse(text); } catch { /* handled below */ }
  if (!marker || typeof marker.owner !== "string" || !marker.owner || typeof marker.branch !== "string"
      || !marker.branch || !/^[0-9a-f]{40}$/.test(marker.blobSha || "")
      || (marker.confirmed !== undefined && typeof marker.confirmed !== "boolean")) {
    throw new Error("Registro dell’ultimo invio del catalogo condiviso non valido. Nessun invio eseguito.");
  }
  return marker;
}

export function createCollectionSync({ storage, store, covers, unified = false, fetch: request = globalThis.fetch }) {
  const uncertainWrite = () => {
    const saved = storage.getItem(UNCERTAIN_WRITE_KEY);
    if (saved === null) return null;
    const marker = JSON.parse(saved);
    if (!marker || typeof marker !== "object" || Array.isArray(marker)
        || !["albums.json", "covers.bin", "durations.json", LIBRARY_FILE].includes(marker.file)
        || typeof marker.owner !== "string" || typeof marker.branch !== "string"
        || !/^[a-f0-9]{40}$/.test(marker.blobSha)) {
      throw new Error("Registro dell'invio GitHub incerto non valido. Nessun invio eseguito.");
    }
    return marker;
  };
  const initialPlans = new WeakMap();
  function client(assertExtra = () => {}, progress = () => {}, readOnly = false) {
    const settings = githubCollectionSettings(storage);
    if (unified) settings.owner = settings.owner.toLowerCase();
    const root = `${API}/repos/${encodeURIComponent(settings.owner)}/accord-music-data`;
    function assertCurrent() {
      store.assertCurrent();
      assertExtra();
      const current = githubCollectionSettings(storage);
      const currentOwner = unified ? current.owner.toLowerCase() : current.owner;
      if (currentOwner !== settings.owner || current.token !== settings.token) throw new Error("Collegamento GitHub cambiato: operazione interrotta.");
    }
    async function send(url, { method = "GET", body, missing = false, raw = false, label } = {}) {
      assertCurrent();
      if (readOnly && method !== "GET") throw new Error("Anteprima disponibile solo in lettura.");
      const writing = method === "PUT", timeout = writing || raw ? 120_000 : 30_000;
      let response;
      function transferFailure(error) {
        const interrupted = error?.name === "TimeoutError" || error?.name === "AbortError";
        const detail = interrupted ? `Trasferimento interrotto o tempo limite raggiunto (${timeout / 1000} s).`
          : "Connessione interrotta o bloccata dal browser.";
        if (writing) return new UncertainGitHubWrite(`Esito dell'invio GitHub incerto. ${detail}`);
        return new Error(`Lettura GitHub di ${label} non completata. ${detail} Riprova Sincronizza.`);
      }
      try {
        response = await request(url, { method, body, headers: {
          Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
          Authorization: `Bearer ${settings.token}`, ...(writing ? { "Content-Type": "application/json" } : {}) },
          signal: AbortSignal.timeout(timeout),
          cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
      } catch (error) {
        throw transferFailure(error);
      }
      function assertAfterResponse() {
        try { assertCurrent(); } catch (error) {
          if (writing) {
            const Failure = unified ? UncertainGitHubWrite : Error;
            throw new Failure(`${error.message} Invio GitHub forse completato; rileggi con Sincronizza.`);
          }
          throw error;
        }
      }
      assertAfterResponse();
      if (response.status === 401) throw albumGitHubAuthError();
      if (missing && response.status === 404) return null;
      if (!response.ok) {
        if (response.headers.get("Retry-After") || response.headers.get("X-RateLimit-Remaining") === "0") {
          const Failure = unified && writing && response.status >= 500 ? UncertainGitHubWrite : Error;
          throw new Failure(`GitHub HTTP ${response.status}. Il server richiede un'attesa: riprova Sincronizza piu' tardi.`
            + (writing && response.status >= 500 ? " Esito dell'invio incerto; nessun invio ripetuto." : ""));
        }
        if (response.status >= 500 && writing) {
          throw new UncertainGitHubWrite(`GitHub HTTP ${response.status}. Esito dell'invio incerto.`);
        }
        throw new Error(`GitHub HTTP ${response.status}. `
          + (response.status === 409 ? "Il file e' cambiato: aggiorna l'anteprima."
            : "Verifica repository privato e permesso Contents del token."));
      }
      let result;
      try {
        result = raw ? new Uint8Array(await response.arrayBuffer()) : await response.json();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw transferFailure(error);
        if (writing) throw new UncertainGitHubWrite("Risposta dell'invio GitHub non leggibile.");
        throw new Error(`Risposta GitHub non valida per ${label}.`);
      }
      assertAfterResponse();
      if (!raw && (!result || typeof result !== "object" || Array.isArray(result))) {
        if (writing) throw new UncertainGitHubWrite("Risposta dell'invio GitHub non leggibile.");
        throw new Error(`Risposta GitHub non valida per ${label}.`);
      }
      return result;
    }
    function readFile(file, branch, options) {
      if (options?.raw) progress(`Download GitHub: ${file}. Attesa massima: 120 s.`);
      return send(`${root}/contents/${file}?ref=${encodeURIComponent(branch)}`, { label: file, ...options });
    }
    function fileSha(metadata, file) {
      if (metadata === null) return null;
      if (metadata.type !== "file" || typeof metadata.sha !== "string" || !metadata.sha
          || (unified && !/^[a-f0-9]{40}$/.test(metadata.sha))) throw new Error(`${file} non leggibile.`);
      return metadata.sha;
    }
    async function readJson(file, branch, metadata) {
      const sha = fileSha(metadata, file);
      let bytes;
      if (metadata.encoding === "none") {
        bytes = await readFile(file, branch, { raw: true });
        const currentSha = unified ? await gitBlobSha(bytes) : (await readFile(file, branch)).sha;
        if (currentSha !== sha) throw new Error(`${file} e' cambiato durante la lettura. Riprova Sincronizza.`);
      } else {
        if (typeof metadata.content !== "string" || !metadata.content || (unified && metadata.encoding !== "base64")) {
          throw new Error(`${file} non leggibile.`);
        }
        bytes = Uint8Array.from(atob(metadata.content.replace(/\s/g, "")), (char) => char.charCodeAt(0));
        if (unified && await gitBlobSha(bytes) !== sha) throw new Error(`${file} non corrisponde alla revisione GitHub.`);
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    }
    async function verifyLegacy(branch, expected) {
      const files = Object.entries(LEGACY_LIBRARY_FILES);
      const revisions = await Promise.all(files.map(async ([key, file]) => {
        const metadata = await readFile(file, branch, { missing: true });
        return { file, matches: fileSha(metadata, file) === expected[key] };
      }));
      const changed = revisions.filter(({ matches }) => !matches).map(({ file }) => file);
      if (changed.length) {
        throw new Error(`Gli archivi precedenti sono cambiati: ${changed.join(", ")}. `
          + "Sospendi la sincronizzazione dai dispositivi con la versione precedente e riconcilia gli archivi prima di continuare.");
      }
    }
    async function read(withCovers = false, requireLibrary = false, checkLegacy = true) {
      const repository = await send(root, { label: "accord-music-data" });
      if (repository.private !== true || typeof repository.default_branch !== "string" || !repository.default_branch) {
        throw new Error("accord-music-data deve essere un repository privato con un branch predefinito.");
      }
      const branch = repository.default_branch;
      const remote = { albums: [], deletedAlbums: [], sha: null, branch, deletionSync: false, deletionHistory: false,
        covers: new Map(), coversSha: null, archive: new Uint8Array(), durations: [], durationsSha: null,
        librarySha: null, physical: [], migration: null, extensions: {} };
      const libraryMetadata = unified ? await readFile(LIBRARY_FILE, branch, { missing: true }) : null;
      if (libraryMetadata) {
        const rawLibrary = await readJson(LIBRARY_FILE, branch, libraryMetadata);
        const library = readUnifiedLibrary(rawLibrary);
        remote.scoutOrigins = await readScoutOrigins(rawLibrary);
        const sha = libraryMetadata.sha;
        Object.assign(remote, library, { librarySha: sha, sha, durationsSha: sha });
        if (withCovers && checkLegacy) await verifyLegacy(branch, remote.migration);
      } else {
        if (unified && (store.state.libraryOwner || requireLibrary)) {
          throw new Error("library.json e' assente su GitHub. Ripristinalo prima di sincronizzare di nuovo.");
        }
        const metadata = await readFile("albums.json", branch, { missing: true });
        if (metadata) {
          const music = readMusicDocument(await readJson("albums.json", branch, metadata));
          Object.assign(remote, music, { sha: metadata.sha });
        }
        if (withCovers) {
          const durationsMetadata = await readFile("durations.json", branch, { missing: true });
          if (durationsMetadata) {
            remote.durations = validateDurationDocument(await readJson("durations.json", branch, durationsMetadata));
            remote.durationsSha = durationsMetadata.sha;
          }
          if (unified) {
            const physicalMetadata = await readFile("physical-library.json", branch, { missing: true });
            if (physicalMetadata) {
              remote.physical = readPhysicalDocument(await readJson("physical-library.json", branch, physicalMetadata));
            }
            remote.migration = { albums_sha: remote.sha, durations_sha: remote.durationsSha,
              physical_sha: physicalMetadata?.sha || null };
          }
        }
      }
      if (withCovers) {
        const coverMetadata = await readFile("covers.bin", branch, { missing: true });
        if (coverMetadata) {
          remote.coversSha = fileSha(coverMetadata, "covers.bin");
          remote.archive = await readFile("covers.bin", branch, { raw: true });
          if (unified && await gitBlobSha(remote.archive) !== remote.coversSha) {
            throw new Error("covers.bin e' cambiato durante la lettura. Riprova Sincronizza.");
          }
          remote.covers = await decodeCoverArchive(remote.archive);
        }
      }
      return remote;
    }
    async function write(file, bytes, sha, branch, blobSha) {
      const payload = { message: `Sync Accord ${file}`, content: base64(bytes), branch, ...(sha ? { sha } : {}) };
      progress(`Invio GitHub: ${file} (${(bytes.length / 1024 / 1024).toFixed(2)} MiB). Attesa massima: 120 s.`);
      const marker = { owner: connectionOwner, branch, file, blobSha: blobSha ?? await gitBlobSha(bytes),
        createdAt: new Date().toISOString() };
      assertCurrent();
      if (uncertainWrite()) throw new Error("Un altro invio GitHub richiede una verifica. Nessun nuovo invio eseguito.");
      storage.setItem(UNCERTAIN_WRITE_KEY, JSON.stringify(marker));
      try {
        const result = await send(`${root}/contents/${file}`, { method: "PUT", body: JSON.stringify(payload) });
        if (typeof result?.content?.sha !== "string" || !result.content.sha
            || typeof result?.commit?.sha !== "string" || !result.commit.sha
            || (unified && result.content.sha !== marker.blobSha)) {
          throw new UncertainGitHubWrite("Conferma dell'invio GitHub incompleta.");
        }
        storage.removeItem(UNCERTAIN_WRITE_KEY);
      } catch (error) {
        if (!(error instanceof UncertainGitHubWrite)) {
          storage.removeItem(UNCERTAIN_WRITE_KEY);
          throw new Error(`${file}: ${error.message}`);
        }
        const detail = `${file} (${(bytes.length / 1024 / 1024).toFixed(2)} MiB): ${error.message}`;
        let verified = false;
        try {
          progress(`Verifica in sola lettura di ${file}: nessun reinvio.`);
          const metadata = await send(`${root}/contents/${file}?ref=${encodeURIComponent(branch)}`, { label: file, missing: true });
          if (metadata) {
            verified = metadata.type === "file" && metadata.sha === await gitBlobSha(bytes);
          }
          assertCurrent();
        } catch (verificationError) {
          throw new Error(`${detail} Verifica in sola lettura non riuscita: ${verificationError.message} `
            + "Nessun invio ripetuto. Usa Verifica su GitHub; non cancellare i dati locali.");
        }
        if (!verified) throw new Error(`${detail} Il contenuto remoto non conferma l'invio. `
          + "Nessun invio ripetuto. Usa Verifica su GitHub; non cancellare i dati locali.");
        storage.removeItem(UNCERTAIN_WRITE_KEY);
      }
    }
    async function verify(marker) {
      const url = `${root}/contents/${marker.file}?ref=${encodeURIComponent(marker.branch)}`;
      return send(url, { label: marker.file, missing: true });
    }
    async function libraryRevision(){
      const repo=await send(root,{label:"accord-music-data"});
      if(repo.private!==true||typeof repo.default_branch!=="string"||!repo.default_branch)throw Error("Archivio preferiti non privato o non disponibile.");
      const file=await readFile(LIBRARY_FILE,repo.default_branch,{missing:true});
      return file?fileSha(file,LIBRARY_FILE):null;
    }
    const connectionOwner = settings.owner;
    return { read, write, verify, verifyLegacy, assertCurrent, settings, libraryRevision };
  }
  async function verifyAndCacheCovers(remote, connection, canCommit) {
    const verified = [];
    for (const album of remote.albums) {
      if (!album.cover_sha256) continue;
      const bytes = remote.covers.get(album.id)?.data;
      if (!bytes || await hash(bytes) !== album.cover_sha256) {
        throw new Error("Una copertina personale nell’archivio non è verificabile. Nessun album scaricato.");
      }
      verified.push([album.id, bytes]);
    }
    connection.assertCurrent();
    if (!canCommit()) throw Error("Scaricamento interrotto. Nessun dato musicale locale modificato.");
    if (verified.length) {
      if (!covers.putMany) throw Error("Archivio copertine non disponibile.");
      await covers.putMany(verified);
    }
  }
  function applyReceived(remote, owner, before, duration, links) {
    const ids = new Set(remote.albums.map(album => album.id));
    const favoriteBase = Object.hasOwn(remote.extensions,FAVORITES_KEY)
      ? readFavoriteDocument(remote.extensions[FAVORITES_KEY]) : [];
    const editionLinks = Object.hasOwn(remote.extensions,"edition_links")
      ? readEditionLinksDocument(remote.extensions.edition_links) : {};
    store.commitSync({
      ...before, albums: remote.albums, base: remote.albums, physical: remote.physical,
      physicalBase: remote.physical, physicalOwner: owner, libraryOwner: owner,
      physicalSha: remote.migration.physical_sha, pendingRemovals: [], deletedAlbums: remote.deletedAlbums,
      restoredAlbumIds: [], syncOwner: owner, lastSync: new Date().toISOString(),
      durationBase: { owner, albums: remote.durations },
      preferences: { ...before.preferences, favoriteIds: favoriteBase.filter(r=>r.wanted&&ids.has(r.id)).map(r=>r.id) },
      favoriteBase, favoriteIntents: [], favoriteMergeIntents: [], favoriteLibrarySha: remote.librarySha,
      editionLinksBase: { owner, links: editionLinks },
    }, duration, remote.durations.filter(d=>ids.has(d.id)), links, localEditionLinks(editionLinks));
  }
  return {
    uncertainWrite,
    async favoriteSyncNeeded(){
      if(!unified||uncertainWrite())return false;
      if(favoritePending(store.state))return true;
      return await client().libraryRevision()!==store.state.favoriteLibrarySha;
    },
    async verifyUncertainWrite() {
      const saved = storage.getItem(UNCERTAIN_WRITE_KEY);
      const marker = uncertainWrite();
      if (!marker) return { pending: false, verified: false };
      const connection = client();
      if (unified ? hasOtherOwner(marker.owner, connection.settings.owner) : marker.owner !== connection.settings.owner) {
        throw new Error("L'invio incerto appartiene a un altro account GitHub. Ripristina quel collegamento prima di verificare.");
      }
      const metadata = await connection.verify(marker);
      if (metadata !== null && (metadata.type !== "file" || !/^[a-f0-9]{40}$/.test(metadata.sha || ""))) {
        throw new Error(`Verifica di ${marker.file} non conclusa: metadati GitHub non validi.`);
      }
      if (storage.getItem(UNCERTAIN_WRITE_KEY) !== saved) {
        throw new Error("Lo stato dell'invio e' cambiato durante la verifica. Nessun dato inviato.");
      }
      const verified = metadata?.sha === marker.blobSha;
      if (unified && verified && marker.file === LIBRARY_FILE) {
        const pending = readPendingLibraryWrite(storage.getItem(LIBRARY_WRITE_KEY));
        if (!pending || pending.owner !== marker.owner || pending.branch !== marker.branch || pending.blobSha !== marker.blobSha) {
          throw new Error("Il registro dell’ultimo invio del catalogo è cambiato. Riapri Verifica su GitHub.");
        }
        storage.setItem(LIBRARY_WRITE_KEY, JSON.stringify({ ...pending, confirmed: true }));
      }
      storage.removeItem(UNCERTAIN_WRITE_KEY);
      return { pending: true, verified, missing: metadata === null, file: marker.file };
    },
    async checkAddition(album) {
      if (!storage.getItem("accord-album-owner") && !storage.getItem("accord-album-token")) return null;
      const connection = client(), remote = await connection.read();
      return findCollectionAlbum(remote.albums, album, store.links());
    },
    async previewInitialLibrary({ onProgress = () => {} } = {}) {
      if (!unified) throw new Error("Serve un archivio condiviso nel formato attuale.");
      const before = store.state;
      const duration = store.durationSnapshot(), links = store.linksSnapshot();
      const assertEmpty = () => {
        if (store.state !== before || before.albums.length || before.base.length
            || before.physical.length || before.physicalBase.length || before.deletedAlbums.length
            || before.pendingRemovals.length || before.libraryOwner || before.lastSync
            || Object.keys(duration.values).length || Object.keys(links.values).length
            || (before.preferences.favoriteIds || []).length || (before.favoriteIntents || []).length
            || (before.favoriteMergeIntents || []).length || uncertainWrite()
            || storage.getItem(LEGACY_PHYSICAL_WRITE_KEY) !== null || storage.getItem(LIBRARY_WRITE_KEY) !== null) {
          throw new Error("L’anteprima iniziale è disponibile solo per un Album nuovo e vuoto.");
        }
        store.assertDurationSnapshot(duration);
        store.assertLinksSnapshot(links);
      };
      assertEmpty();
      const connection = client(assertEmpty, onProgress, true);
      // The preview deliberately does not fetch cover images or legacy files.
      const remote = await connection.read(false, true);
      connection.assertCurrent();
      const activeIds = new Set(remote.albums.map(album => album.id));
      const favorites = Object.hasOwn(remote.extensions, FAVORITES_KEY)
        ? readFavoriteDocument(remote.extensions[FAVORITES_KEY]).filter(r => r.wanted === true && activeIds.has(r.id)).length : 0;
      const editions = Object.hasOwn(remote.extensions, "edition_links")
        ? readEditionLinksDocument(remote.extensions.edition_links) : {};
      const summary = Object.freeze({
        albums: remote.albums.length,
        notes: remote.albums.filter(a => typeof a.notes === "string" && Boolean(a.notes.trim())).length,
        favorites,
        cds: remote.physical.filter(a => a.cd).length,
        vinyl: remote.physical.filter(a => a.vinyl).length,
        durations: remote.durations.filter(d => activeIds.has(d.id)).length,
        editions: Object.entries(editions).filter(([id]) => activeIds.has(id))
          .reduce((n, [, rows]) => n + Object.keys(rows).length, 0),
        coverReferences: remote.albums.filter(a => a.cover_sha256).length,
      });
      initialPlans.set(summary, { connection, before, duration, links, revision: remote.librarySha, branch: remote.branch });
      return summary;
    },
    async downloadInitialLibrary(preview, { lock, canCommit = () => true } = {}) {
      const plan = initialPlans.get(preview);
      if (!plan) throw new Error("Apri una nuova anteprima prima di scaricare.");
      if (!lock?.request) throw new Error("Questo browser non offre il blocco necessario al primo caricamento.");
      initialPlans.delete(preview);
      const { connection, before, duration, links, revision, branch } = plan;
      return lock.request("accord-album-private-download-v1", async () => {
        connection.assertCurrent();
        const remote = await connection.read(true, true, false);
        if (remote.librarySha !== revision || remote.branch !== branch) throw Error("L’archivio è cambiato dopo l’anteprima. Aprila di nuovo.");
        if (!remote.albums.length && !remote.physical.some(row => row.cd || row.vinyl)) throw Error("L’archivio online risulta vuoto. Nessun dato salvato.");
        const save = () => {
          connection.assertCurrent();
          if (!canCommit()) throw Error("Scaricamento interrotto. Nessun dato musicale locale modificato.");
          applyReceived(remote, connection.settings.owner, before, duration, links);
        };
        await verifyAndCacheCovers(remote, connection, canCommit);
        save();
        return preview;
      });
    },
    async refreshLibraryReceiveOnly({ lock, canCommit = () => true } = {}) {
      if (!unified || !lock?.request || !canCommit()) return { status:"paused" };
      return lock.request("accord-album-private-download-v1", async () => {
        const before = store.state, duration = store.durationSnapshot(), links = store.linksSnapshot();
        const account = githubCollectionSettings(storage).owner.toLowerCase();
        const pending = () => store.pendingChanges() || favoritePending(store.state) || uncertainWrite()
          || store.state.favoriteMergeIntents?.length
          || storage.getItem(LEGACY_PHYSICAL_WRITE_KEY) !== null || storage.getItem(LIBRARY_WRITE_KEY) !== null;
        if (!before.libraryOwner || before.libraryOwner.toLowerCase() !== account || !before.favoriteLibrarySha || pending()) {
          return { status:"review" };
        }
        const assertStable = () => {
          if (store.state !== before || pending() || !canCommit()) throw Error("La raccolta è cambiata. Aggiornamento automatico sospeso.");
          store.assertDurationSnapshot(duration); store.assertLinksSnapshot(links);
        };
        const connection = client(assertStable, () => {}, true);
        const remote = await connection.read(false, true, false);
        if (remote.librarySha === before.favoriteLibrarySha) return { status:"unchanged" };
        const ids = new Set(remote.albums.map(a=>a.id));
        const physical = new Map(remote.physical.map(row=>[physicalKey(row.artist,row.title),row]));
        const remoteDurationIds = new Set(remote.durations.map(row=>row.id));
        const receivedFavorites = Object.hasOwn(remote.extensions,FAVORITES_KEY)
          ? new Set(readFavoriteDocument(remote.extensions[FAVORITES_KEY]).filter(r=>r.wanted).map(r=>r.id)) : new Set();
        const receivedLinks = Object.hasOwn(remote.extensions,"edition_links")
          ? readEditionLinksDocument(remote.extensions.edition_links) : {};
        if (before.albums.some(a=>!ids.has(a.id))
            || before.physical.some(row=>{
              const next=physical.get(physicalKey(row.artist,row.title));
              return (row.cd&&!next?.cd)||(row.vinyl&&!next?.vinyl);
            })
            || Object.keys(duration.values).some(id=>!remoteDurationIds.has(id))
            || (before.preferences.favoriteIds||[]).some(id=>!receivedFavorites.has(id))
            || Object.entries(links.values).some(([id, entries])=>Object.keys(entries).some(provider=>!receivedLinks[id]?.[provider]))) {
          return { status:"review" };
        }
        const complete = await connection.read(true, true, false);
        if (complete.librarySha !== remote.librarySha || complete.branch !== remote.branch) return { status:"review" };
        await verifyAndCacheCovers(complete, connection, canCommit);
        connection.assertCurrent();
        applyReceived(complete, account, before, duration, links);
        return { status:"received" };
      });
    },
    async sync({ chooseConflicts, confirm, onProgress = () => {}, scoutRows = [], onScoutConfirmed = () => {}, canCommit = () => true }) {
      if(!unified&&scoutRows.length)throw Error("Sincronizzazione Scout richiede il catalogo unificato.");
      if (uncertainWrite()) throw new Error("Usa Verifica su GitHub prima di sincronizzare.");
      const durationSnapshot = store.durationSnapshot(), before = store.state;
      const linkSnapshot = unified ? store.linksSnapshot() : null;
      const physicalPendingText = unified ? storage.getItem(LEGACY_PHYSICAL_WRITE_KEY) : null;
      const previousLibraryWrite = unified ? storage.getItem(LIBRARY_WRITE_KEY) : null;
      const pendingLibrary = readPendingLibraryWrite(previousLibraryWrite);
      let expectedLibraryWrite = previousLibraryWrite;
      const connection = client(() => {
        store.assertDurationSnapshot(durationSnapshot);
        if (linkSnapshot) store.assertLinksSnapshot(linkSnapshot);
        if (store.state !== before) throw new Error("Raccolta cambiata durante la sincronizzazione. Riapri Sincronizza.");
        if (unified && (storage.getItem(LEGACY_PHYSICAL_WRITE_KEY) !== physicalPendingText
            || storage.getItem(LIBRARY_WRITE_KEY) !== expectedLibraryWrite)) {
          throw new Error("Sta cambiando lo stato dell’ultimo invio. Riapri Sincronizza.");
        }
      }, onProgress);
      const owner = connection.settings.owner;
      if (unified && [before.libraryOwner, before.syncOwner, before.physicalOwner, before.durationBase?.owner,
        before.editionLinksBase?.owner, pendingLibrary?.owner]
        .some((previous) => hasOtherOwner(previous, owner))) {
        throw new Error("Il catalogo locale è associato a un altro proprietario GitHub. Ripristina il collegamento precedente.");
      }
      const remote = await connection.read(true, pendingLibrary?.confirmed === true);
      connection.assertCurrent();
      const savedLinksBase = before.editionLinksBase;
      if (unified && savedLinksBase !== undefined && (!savedLinksBase || typeof savedLinksBase !== "object"
          || Array.isArray(savedLinksBase) || typeof savedLinksBase.owner !== "string" || !savedLinksBase.owner
          || !Object.hasOwn(savedLinksBase, "links"))) {
        throw new Error("Base delle associazioni non valida. Nessun dato modificato.");
      }
      const linkBase = unified && savedLinksBase ? validateEditionLinks(savedLinksBase.links) : {};
      const remoteHasLinks = unified && Object.hasOwn(remote.extensions, "edition_links");
      const remoteLinks = remoteHasLinks ? readEditionLinksDocument(remote.extensions.edition_links) : linkBase;
      let linksMerge = unified ? mergeEditionLinks(linkBase, linkSnapshot.values, remoteLinks) : null;
      if (linksMerge?.conflicts.length) {
        const choices = await chooseConflicts(linksMerge.conflicts);
        if (!choices) return false;
        linksMerge = mergeEditionLinks(linkBase, linkSnapshot.values, remoteLinks, choices);
        if (linksMerge.conflicts.length) throw new Error("Completa tutte le scelte prima di sincronizzare.");
      }
      const linksOutgoing = unified && (JSON.stringify(linksMerge.links) !== JSON.stringify(remoteLinks)
        || !remoteHasLinks && Object.keys(linksMerge.links).length > 0);
      const linksIncoming = unified && JSON.stringify(linksMerge.links) !== JSON.stringify(linkSnapshot.values);
      const linkChangesOutgoing = unified ? editionLinkChanges(remoteLinks, linksMerge.links) : [];
      const linkChangesIncoming = unified ? editionLinkChanges(linkSnapshot.values, linksMerge.links) : [];
      if (pendingLibrary && pendingLibrary.branch !== remote.branch) {
        throw new Error("Il branch predefinito è cambiato dopo l’ultimo invio. Ripristinalo prima di sincronizzare.");
      }
      const migrating = unified && !remote.librarySha;
      if (migrating && (before.physicalSha || before.physicalBase?.length) && !remote.migration.physical_sha) {
        throw new Error("physical-library.json è assente su GitHub. Ripristinalo prima di migrare.");
      }
      if (physicalPendingText !== null) {
        const pending = JSON.parse(physicalPendingText);
        if (!pending || typeof pending.owner !== "string" || !pending.owner || hasOtherOwner(pending.owner, owner)
            || pending.branch !== remote.branch || !/^[0-9a-f]{40}$/.test(pending.blobSha || "")
            || pending.blobSha !== remote.migration.physical_sha) {
          throw new Error("Non è possibile confermare l’ultimo invio dei supporti. Verificalo con Sincronizza supporti nella versione precedente di Accord prima di migrare.");
        }
      }
      const localPhysical = unified ? before.physical : [];
      let physical = unified ? mergePhysicalRecords(before.physicalBase, localPhysical, remote.physical) : [];
      const durationState = before.durationBase ?? { owner, albums: [] };
      if (!durationState || typeof durationState !== "object" || Array.isArray(durationState)
          || typeof durationState.owner !== "string") throw new Error("Base durate locale non valida.");
      const durationOwnerMatches = unified ? !hasOtherOwner(durationState.owner, owner) : durationState.owner === owner;
      const durationBase = durationOwnerMatches ? validateDurationEntries(durationState.albums) : [];
      if (durationBase.length && !remote.durationsSha) throw new Error("L'archivio durate non e' piu' presente su GitHub. Ripristinalo prima di sincronizzare.");
      if (!unified && before.syncOwner && before.syncOwner !== owner && (before.pendingRemovals.length || before.deletedAlbums.length)) {
        throw new Error("Le rimozioni pendenti appartengono al precedente collegamento GitHub. Ripristina quel proprietario e sincronizza prima di cambiarlo.");
      }
      if ((before.base.length || before.deletedAlbums.length) && !remote.sha) throw new Error("albums.json non e' piu' presente. Ripristinalo su GitHub prima di sincronizzare: nessuna cancellazione automatica.");
      const base = new Map((unified || !before.syncOwner || before.syncOwner === owner ? before.base : []).map((album) => [album.id, album]));
      before.pendingRemovals.forEach((album) => { if (!base.has(album.id)) base.set(album.id, album); });
      const remoteIds = new Set(remote.albums.map((album) => album.id));
      // A history-aware peer can deliberately restore an ID already absent from our base.
      const deleted = new Map([...before.deletedAlbums.filter((album) =>
        !remote.deletionHistory || !remoteIds.has(album.id) || base.has(album.id)), ...remote.deletedAlbums].map((album) => [album.id, album]));
      for (const album of deleted.values()) if (!base.has(album.id)) base.set(album.id, album);
      for (const id of before.restoredAlbumIds || []) base.delete(id);
      const links = store.links();
      const removedIds = new Set(before.pendingRemovals.map((album) => album.id));
      const distinctPairs = new Set((before.distinctAlbumPairs || []).map((pair) => JSON.stringify(pair)));
      for (const album of before.albums) {
        if (base.has(album.id) || remoteIds.has(album.id)) continue;
        const found = findCollectionAlbum(remote.albums, album, links);
        const pair = found && [album, found.album].map((record) => JSON.stringify([record.id, record.artist, record.name, record.year])).sort();
        const distinct = pair && distinctPairs.has(JSON.stringify(pair));
        if (found && !distinct && !removedIds.has(found.album.id)) {
          throw new Error(`${album.artist} - ${album.name} e' gia' nella raccolta condivisa con un altro ID. `
            + "Confronta le copie prima di sincronizzare: nessun duplicato inviato.");
        }
      }
      const options = { propagateDeletions: true };
      let merged = threeWayMerge([...base.values()], before.albums, remote.albums, {}, options);
      if (merged.conflicts.length) {
        archiveAlbumNoteVersions(storage, merged.conflicts, remote.sha);
        const choices = await chooseConflicts(merged.conflicts);
        if (!choices) return false;
        merged = threeWayMerge([...base.values()], before.albums, remote.albums, choices, options);
        if (merged.conflicts.length) throw new Error("Completa tutte le scelte prima di sincronizzare.");
      }
      const originalOrigins=remote.scoutOrigins?.records||[];
      const scout=unified?reconcileScoutTransfers({physical,albums:merged.albums,origins:originalOrigins,trusted:remote.scoutOrigins?.trusted!==false,touched:[...(before.scoutPhysicalTouched||[]),...physicalTouchKeys(before.physicalBase,localPhysical)],rows:scoutRows}):{physical,records:[],confirmed:[]};
      physical=scout.physical;
      const originOutgoing=unified&&JSON.stringify(scout.records)!==JSON.stringify(originalOrigins);
      const physicalOutgoing=unified&&!equalPhysical(physical,remote.physical);
      const physicalIncoming=unified&&!equalPhysical(physical,localPhysical);
      const localIds = new Set(before.albums.map((row) => row.id));
      const durationLocal = [...before.albums];
      for (const row of merged.albums) {
        if (localIds.has(row.id) || !Object.hasOwn(durationSnapshot.values, row.id)) continue;
        const previous = base.get(row.id) || before.deletedAlbums.find((album) => album.id === row.id);
        if (!previous || ["id", "url"].some((key) => previous[key] !== row[key])) {
          throw new Error("Durata locale senza album corrispondente: verifica la raccolta prima di sincronizzare.");
        }
        durationLocal.push(row);
      }
      let durationMerge = mergeDurations(merged.albums, durationLocal, durationSnapshot.values, remote.durations, durationBase);
      if (durationMerge.conflicts.length) {
        const choices = await chooseConflicts(durationMerge.conflicts);
        if (!choices) return false;
        durationMerge = mergeDurations(merged.albums, durationLocal, durationSnapshot.values, remote.durations, durationBase, choices);
        if (durationMerge.conflicts.length) throw new Error("Completa tutte le scelte prima di sincronizzare.");
      }
      const outgoing = !equalAlbums(remote.albums, merged.albums), incoming = !equalAlbums(before.albums, merged.albums);
      const retained = new Set(merged.albums.map((album) => album.id));
      const remoteDurations = new Map(remote.durations.map((row) => [row.id, row]));
      const durationOutgoing = durationMerge.entries.filter((row) => JSON.stringify(remoteDurations.get(row.id)) !== JSON.stringify(row));
      const durationIncoming = durationMerge.entries.filter((row) => retained.has(row.id)
        && durationSnapshot.values[row.id] !== row.duration_ms);
      for (const album of base.values()) if (!retained.has(album.id) && !deleted.has(album.id)) deleted.set(album.id, album);
      for (const id of retained) deleted.delete(id);
      const deletedAlbums = [...deleted.values()].sort((a, b) => a.id.localeCompare(b.id));
      const favoriteRemote=unified&&Object.hasOwn(remote.extensions,FAVORITES_KEY)?readFavoriteDocument(remote.extensions[FAVORITES_KEY]):[];
      const favorites=unified?reconcileFavorites({localIds:before.preferences.favoriteIds,base:before.favoriteBase,localIntents:before.favoriteIntents,mergeIntents:before.favoriteMergeIntents,remoteRecords:favoriteRemote,activeIds:merged.albums.map(a=>a.id),previousActiveIds:before.base.map(a=>a.id),deletedIds:deletedAlbums.map(a=>a.id)}):null;
      const favoritesOutgoing=unified&&JSON.stringify(favorites.records)!==JSON.stringify(favoriteRemote);
      const favoritesIncoming=unified&&JSON.stringify(favorites.ids)!==JSON.stringify([...(before.preferences.favoriteIds||[])].sort((a,b)=>a.localeCompare(b)));
      const deletionsChanged = !equalAlbums(remote.deletedAlbums, deletedAlbums);
      const selected = new Map();
      for (const album of merged.albums) {
        if (!album.cover_sha256) continue;
        const local = await covers.get(album.id);
        const data = local && await hash(local) === album.cover_sha256 ? local : remote.covers.get(album.id)?.data;
        if (!data || await hash(data) !== album.cover_sha256) throw new Error(`Copertina non verificabile per ${album.name}. Sincronizza prima dal desktop; nessun invio eseguito.`);
        selected.set(album.id, data);
      }
      const archive = await encodeCoverArchive(selected);
      await decodeCoverArchive(archive);
      const coversOutgoing = Boolean((selected.size || remote.archive.length) && (archive.length !== remote.archive.length
        || archive.some((byte, index) => byte !== remote.archive[index])));
      const musicOutgoing = outgoing || deletionsChanged || !remote.deletionSync || !remote.deletionHistory;
      const libraryOutgoing = unified && (migrating || musicOutgoing || durationOutgoing.length || physicalOutgoing || linksOutgoing || originOutgoing || favoritesOutgoing);
      if ((musicOutgoing || incoming || durationOutgoing.length || durationIncoming.length || coversOutgoing
          || migrating || physicalOutgoing || physicalIncoming || linksOutgoing || linksIncoming || originOutgoing || favoritesOutgoing || favoritesIncoming)
          && !await confirm({ local: before.albums, remote: remote.albums, albums: merged.albums,
            durationOutgoing, durationIncoming, coversOutgoing,
            ...(unified ? { physicalOutgoing, physicalIncoming, migrating, linksOutgoing, linksIncoming,
              linkChangesOutgoing, linkChangesIncoming, favoritesOutgoing, favoritesIncoming } : {}) })) return false;
      connection.assertCurrent();
      const libraryDocument = libraryOutgoing ? createUnifiedLibrary({
        albums: merged.albums, deletedAlbums, physical, durations: durationMerge.entries,
        migration: remote.migration, extensions: linksOutgoing
          ? { ...remote.extensions, edition_links: editionLinksDocument(linksMerge.links) } : remote.extensions,
      }) : null;
      if(libraryDocument&&favoritesOutgoing)libraryDocument.extensions={...libraryDocument.extensions,[FAVORITES_KEY]:favoriteDocument(favorites.records)};
      if(libraryDocument&&(scout.records.length||Object.hasOwn(remote.extensions,SCOUT_ORIGIN_KEY))) await sealScoutOrigins(libraryDocument,scout.records);
      const libraryBytes=libraryDocument?new TextEncoder().encode(JSON.stringify(libraryDocument)+"\n"):null;
      const favoriteLibrarySha=unified?(libraryBytes?await gitBlobSha(libraryBytes):remote.librarySha):null;
      if (libraryBytes?.length > 100 * 1024 * 1024) throw new Error("library.json supera il limite GitHub di 100 MiB.");
      if (unified) await connection.verifyLegacy(remote.branch, remote.migration);
      if (!canCommit()) return false;
      for (const [id, data] of selected) await covers.put(id, data);
      let coversWritten = false, albumsWritten = false, durationsWritten = false, libraryWritten = false;
      try {
        connection.assertCurrent();
        // Last interruptible boundary. Once a transaction starts, preserve the
        // existing uncertain-write recovery and complete verified receipts.
        if (!canCommit()) return false;
        if (coversOutgoing) {
          await connection.write("covers.bin", archive, remote.coversSha, remote.branch);
          coversWritten = true;
        }
        if (unified) {
          if (libraryBytes) {
            const blobSha = favoriteLibrarySha;
            connection.assertCurrent();
            expectedLibraryWrite = JSON.stringify({ owner, branch: remote.branch, blobSha });
            storage.setItem(LIBRARY_WRITE_KEY, expectedLibraryWrite);
            try {
              await connection.write(LIBRARY_FILE, libraryBytes, remote.librarySha, remote.branch, blobSha);
            } catch (error) {
              if (!uncertainWrite() && storage.getItem(LIBRARY_WRITE_KEY) === expectedLibraryWrite) {
                if (previousLibraryWrite === null) storage.removeItem(LIBRARY_WRITE_KEY);
                else storage.setItem(LIBRARY_WRITE_KEY, previousLibraryWrite);
              }
              throw error;
            }
            libraryWritten = true;
            connection.assertCurrent();
            expectedLibraryWrite = JSON.stringify({ owner, branch: remote.branch, blobSha, confirmed: true });
            storage.setItem(LIBRARY_WRITE_KEY, expectedLibraryWrite);
          }
          if (coversWritten || libraryWritten) await connection.verifyLegacy(remote.branch, remote.migration);
        } else {
          if (musicOutgoing) {
            const document = { ...createSyncDocument(merged.albums), deletion_sync: true, deletion_history: true, deleted_albums: deletedAlbums };
            await connection.write("albums.json", new TextEncoder().encode(JSON.stringify(document, null, 2)), remote.sha, remote.branch);
            albumsWritten = true;
          }
          if (durationOutgoing.length) {
            await connection.write("durations.json", new TextEncoder().encode(JSON.stringify(durationDocument(durationMerge.entries), null, 2)),
              remote.durationsSha, remote.branch);
            durationsWritten = true;
          }
        }
        connection.assertCurrent();
        store.commitSync({ ...before, albums: merged.albums, base: merged.albums, pendingRemovals: [],
          deletedAlbums, restoredAlbumIds: [],
          durationBase: { owner, albums: durationMerge.entries },
          syncOwner: owner, lastSync: new Date().toISOString(),
          ...(unified ? { physical, physicalBase: physical, physicalOwner: owner, libraryOwner: owner,
            physicalSha: remote.migration.physical_sha, preferences:{...before.preferences,favoriteIds:favorites.ids},favoriteBase:favorites.records,favoriteIntents:[],favoriteMergeIntents:[],favoriteLibrarySha, editionLinksBase: { owner, links: linksMerge.links }, ...(before.scoutPhysicalTouched!==undefined?{scoutPhysicalTouched:[]}:{} ) } : {}) }, durationSnapshot,
        durationMerge.entries.filter((row) => retained.has(row.id)), linkSnapshot,
        unified ? localEditionLinks(linksMerge.links) : null);
        if (physicalPendingText !== null) storage.removeItem(LEGACY_PHYSICAL_WRITE_KEY);
        if (expectedLibraryWrite !== null) storage.removeItem(LIBRARY_WRITE_KEY);
      } catch (error) {
        throw new Error(`${error.message}${coversWritten || albumsWritten || durationsWritten || libraryWritten
          ? " Invio parziale gia' completato su GitHub; copia locale non confermata. Rileggi con Sincronizza." : ""}`);
      }
      onScoutConfirmed(scout.confirmed);
      return true;
    },
  };
}
