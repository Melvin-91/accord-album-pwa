import { trackFavoriteEdits } from "./favorites-sync.mjs?v=1";
import { physicalTouchKeys, scoutSupportKey } from "./transfer-queue.mjs?v=5";
import { ALBUM_STATES, validateAlbum, validateDocument, findCollectionAlbum, collectionAlbumIdentity } from "./core.mjs?v=54";
import { catalogTarget } from "./music-completion.mjs?v=7";
import { addPhysicalRecords, createPhysicalStore, PHYSICAL_KEY, physicalKey,
  setPhysicalRecordFormat, validatePhysicalRecords } from "./physical-collection.mjs?v=2";
import { EDITION_LINKS_KEY, localEditionLinks, validateEditionLinks } from "./edition-links-sync.mjs?v=1";
import { setEditionLink } from "./music-continuity.mjs?v=14";

export const COLLECTION_KEY = "accord-album-pwa-v1";
const DURATIONS_KEY = "accord-listening-album-durations-v1";
const QUEUE_KEY = "accord-listening-queue-v1";
const PROVENANCE_KEY = "accord-music-completion-provenance-v1";
const PENDING_LIBRARY_KEY = "accord-library-sync-pending-v1";
const albums = (records) => validateDocument({ format: "accord-album-collection", version: 4, albums: records });
const METADATA_FIELDS = ["genres", "primary_genre", "notes", "tags", "collections", "status", "rating"];
const metadataValue = (album, field) => field === "notes" ? album.notes ?? "" : album[field];
const sameMetadata = (a, b, field) => JSON.stringify(metadataValue(a, field)) === JSON.stringify(metadataValue(b, field));
const metadataIdentity = (album) => [album.id, album.artist, album.name, album.url, album.year];
function manualDurationValue(minutes, seconds) {
  const component = (input, max) => {
    const text = typeof input === "number" || typeof input === "string" ? String(input).trim() : "invalid";
    if (text && !/^\d{1,4}$/.test(text)) throw new Error("Inserisci minuti e secondi come numeri interi.");
    const value = Number(text);
    if (value > max) throw new Error("Usa fino a 1440 minuti e da 0 a 59 secondi.");
    return value;
  };
  const duration = (component(minutes, 1440) * 60 + component(seconds, 59)) * 1000;
  if (duration <= 0 || duration > 86400000) throw new Error("Inserisci una durata maggiore di zero e non superiore a 24 ore.");
  return duration;
}

export function duplicateCollectionGroups(records, links = {}) {
  if (!links || typeof links !== "object" || Array.isArray(links)) throw new Error("Associazioni album non valide.");
  const groups = new Map(), byId = new Map();
  for (const album of records) {
    const identity = collectionAlbumIdentity(album), key = JSON.stringify([identity.artist, identity.title]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(album); byId.set(album.id, key);
  }
  for (const album of records) for (const link of Object.values(links[album.id] || {})) {
    if (link?.source !== JSON.stringify([album.id, album.artist, album.name]) || !byId.has(link.id)) continue;
    const left = byId.get(album.id), right = byId.get(link.id);
    if (left === right) continue;
    const group = [...groups.get(left), ...groups.get(right)];
    groups.set(left, group); groups.delete(right);
    group.forEach((record) => byId.set(record.id, left));
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function suggestDuplicateMerge(records, favoriteIds = []) {
  if (records.length < 2 || new Set(records.map((album) => album.id)).size !== records.length) {
    throw new Error("Scegli almeno due copie distinte.");
  }
  const favorites = new Set(favoriteIds);
  const score = (album) => (album.cover_sha256 ? 100 : 0) + (favorites.has(album.id) ? 16 : 0)
    + (album.notes ? 8 : 0) + (album.rating !== null ? 4 : 0) + (album.status !== "queued" ? 2 : 0);
  const originals = records.map(validateAlbum).sort((a, b) => score(b) - score(a) || (a.id < b.id ? -1 : 1));
  const keeper = originals[0], merged = { ...keeper };
  for (const field of ["genres", "collections", "tags"]) {
    const values = new Map();
    for (const album of originals) for (const value of album[field]) {
      if (!values.has(value.toLowerCase())) values.set(value.toLowerCase(), value);
    }
    merged[field] = [...values.values()];
  }
  if (!merged.primary_genre) merged.primary_genre = originals.find((album) => album.primary_genre)?.primary_genre || merged.genres[0] || "";
  if (merged.rating === null) merged.rating = originals.find((album) => album.rating !== null)?.rating ?? null;
  if (merged.status === "queued") merged.status = originals.find((album) => album.status !== "queued")?.status || "queued";
  const notes = new Map();
  for (const album of originals) if (album.notes?.trim() && !notes.has(album.notes)) notes.set(album.notes, album.id);
  const parts = [...notes].map(([note, id]) => notes.size > 1 ? `${id}:\n${note}` : note);
  const labels = { queued: "Da ascoltare", listening: "In ascolto", liked: "Mi piace", neutral: "Neutro", disliked: "Non mi piace" };
  for (const album of originals) {
    if (album.rating !== null && album.rating !== merged.rating) parts.push(`Voto originale (${album.id}): ${album.rating}/5`);
    if (album.status !== "queued" && album.status !== merged.status) parts.push(`Stato originale (${album.id}): ${labels[album.status]}`);
  }
  merged.notes = parts.join("\n\n---\n\n");
  return { album: validateAlbum(merged), originals, removeIds: originals.slice(1).map((album) => album.id),
    favorite: originals.some((album) => favorites.has(album.id)) };
}

export function createCollectionStore(storage) {
  const bulkStatusDrafts = new WeakSet(), bulkGenreDrafts = new WeakSet();
  let serialized = storage.getItem(COLLECTION_KEY);
  const raw = serialized === null ? {} : JSON.parse(serialized);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Raccolta locale non leggibile. Nessun dato sovrascritto.");
  const legacySnapshot = raw.physical === undefined ? storage.getItem(PHYSICAL_KEY) : undefined;
  const legacy = raw.physical === undefined ? createPhysicalStore(storage).state : null;
  let state = { ...raw, albums: albums(raw.albums === undefined ? [] : raw.albums), base: albums(raw.base === undefined ? [] : raw.base),
    pendingRemovals: albums(raw.pendingRemovals === undefined ? [] : raw.pendingRemovals),
    deletedAlbums: albums(raw.deletedAlbums === undefined ? [] : raw.deletedAlbums),
    physical: legacy ? legacy.records : validatePhysicalRecords(raw.physical),
    physicalBase: legacy ? legacy.base : validatePhysicalRecords(raw.physicalBase === undefined ? [] : raw.physicalBase),
    physicalOwner: legacy ? legacy.owner : raw.physicalOwner || "",
    physicalSha: legacy ? legacy.sha : raw.physicalSha || null,
    libraryOwner: raw.libraryOwner || "",
    syncOwner: raw.syncOwner || storage.getItem("accord-album-owner") || null,
    preferences: raw.preferences === undefined ? JSON.parse(storage.getItem("accord-collection-ui-v1") || "{}") : raw.preferences };
  if (!state.preferences || typeof state.preferences !== "object" || Array.isArray(state.preferences)) {
    throw new Error("Preferenze locali non leggibili. Nessun dato sovrascritto.");
  }
  const links = () => JSON.parse(storage.getItem(EDITION_LINKS_KEY) || "{}");
  function linksSnapshot() {
    const saved = storage.getItem(EDITION_LINKS_KEY);
    return { saved, values: validateEditionLinks(saved === null ? {} : JSON.parse(saved), true) };
  }
  function assertLinksSnapshot(snapshot) {
    if (storage.getItem(EDITION_LINKS_KEY) !== snapshot.saved) {
      throw new Error("Le associazioni sono cambiate durante la sincronizzazione. Riprova.");
    }
  }
  function durations() {
    const saved = JSON.parse(storage.getItem(DURATIONS_KEY) || "{}");
    const queue = JSON.parse(storage.getItem(QUEUE_KEY) || "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)
        || !queue || typeof queue !== "object" || Array.isArray(queue)
        || (queue.durations !== undefined && (!queue.durations || typeof queue.durations !== "object"
          || Array.isArray(queue.durations)))) throw new Error("Durate locali non leggibili.");
    const result = { ...queue.durations, ...saved };
    if (Object.values(result).some((value) => !Number.isSafeInteger(value) || value <= 0)) {
      throw new Error("Durate locali non valide.");
    }
    return result;
  }
  function assertCurrent() {
    if (storage.getItem(COLLECTION_KEY) !== serialized) throw new Error("Raccolta cambiata in un'altra scheda. Ricarica prima di continuare.");
    if (legacySnapshot !== undefined && storage.getItem(PHYSICAL_KEY) !== legacySnapshot) {
      throw new Error("I supporti sono cambiati nell’archivio precedente. Ricarica Accord prima di continuare.");
    }
  }
  function assertPhysicalEditable() {
    if (storage.getItem("accord-physical-sync-pending-v1") !== null) {
      throw new Error("Apri Sincronizza per verificare l’ultimo invio dei supporti.");
    }
  }
  function assertLibraryEditable() {
    if (storage.getItem(PENDING_LIBRARY_KEY) !== null) {
      throw new Error("Completa la verifica su GitHub e poi sincronizza prima di modificare la raccolta.");
    }
  }
  function durationSnapshot() {
    return { saved: storage.getItem(DURATIONS_KEY), queue: storage.getItem(QUEUE_KEY),
      provenance: storage.getItem(PROVENANCE_KEY), values: durations() };
  }
  function assertDurationSnapshot(snapshot) {
    if (storage.getItem(DURATIONS_KEY) !== snapshot.saved || storage.getItem(QUEUE_KEY) !== snapshot.queue
        || storage.getItem(PROVENANCE_KEY) !== snapshot.provenance) {
      throw new Error("Le durate o la coda sono cambiate durante la sincronizzazione. Riprova.");
    }
  }
  function commit(next, explicitPhysicalTouches = []) {
    assertCurrent();
    const touched = [...new Set([...(state.scoutPhysicalTouched || []), ...physicalTouchKeys(state.physical, next.physical), ...explicitPhysicalTouches])];
    if(touched.length) next={...next,scoutPhysicalTouched:touched};
    if(next.preferences!==state.preferences){const favoriteIntents=trackFavoriteEdits(state,next);if(favoriteIntents.length)next={...next,favoriteIntents};}
    if (next.albums !== state.albums || next.physical !== state.physical || explicitPhysicalTouches.length) assertLibraryEditable();
    const value = JSON.stringify(next);
    storage.setItem(COLLECTION_KEY, value);
    serialized = value;
    state = next;
  }
  function writeLocalState(items, finish = () => {}) {
    const written = [];
    try {
      for (const [key, value] of items) {
        const previous = storage.getItem(key);
        storage.setItem(key, JSON.stringify(value));
        written.push([key, previous]);
      }
      finish();
    } catch (error) {
      for (const [key, previous] of written.reverse()) {
        try {
          if (previous === null) storage.removeItem(key); else storage.setItem(key, previous);
        } catch (rollback) {
          throw new Error(`Salvataggio locale incompleto: ${error.message}. Ripristino non riuscito: ${rollback.message}.`);
        }
      }
      throw error;
    }
  }
  function writeDurationState(saved, provenance, finish = () => {}) {
    writeLocalState([[DURATIONS_KEY, saved], [PROVENANCE_KEY, provenance]], finish);
  }
  function saveMissingDuration(album, duration, provenance = null) {
    assertCurrent();
    assertLibraryEditable();
    const current = state.albums.find((item) => item.id === album.id);
    if (!current || current.artist !== album.artist || current.name !== album.name || current.url !== album.url) {
      throw new Error("Album cambiato durante la lettura: durata non salvata.");
    }
    if (!Number.isSafeInteger(duration) || duration <= 0) throw new Error("Durata non valida.");
    if (Object.hasOwn(durations(), album.id)) return false;
    const saved = JSON.parse(storage.getItem(DURATIONS_KEY) || "{}");
    const records = provenanceRecords();
    if (provenance) {
      const validSource = provenance.source === "manual" ? provenance.target === album.id
        : ["spotify", "tidal", "qobuz"].includes(provenance.source)
          && catalogTarget(storage, album, provenance.source) === provenance.target;
      if (provenance.duration_ms !== duration || !validSource
          || JSON.stringify(provenance.identity) !== JSON.stringify([album.id, album.artist, album.name])) {
        throw new Error("Provenienza della durata incoerente.");
      }
      records[album.id] = { ...records[album.id], duration: provenance };
    } else if (records[album.id]) delete records[album.id].duration;
    writeDurationState({ ...saved, [album.id]: duration }, records);
    return true;
  }
  function provenanceRecords() {
    const value = JSON.parse(storage.getItem(PROVENANCE_KEY) || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)
        || Object.values(value).some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry))) {
      throw new Error("Provenienza delle durate non leggibile.");
    }
    return value;
  }
  function removeFrom(next, identifiers) {
    const ids = new Set(identifiers), removed = next.albums.filter((album) => ids.has(album.id));
    if (removed.length !== ids.size) throw new Error("Selezione cambiata: riapri il confronto.");
    const pending = new Map(next.pendingRemovals.map((album) => [album.id, album]));
    removed.forEach((album) => pending.set(album.id, album));
    return { ...next, albums: next.albums.filter((album) => !ids.has(album.id)), pendingRemovals: [...pending.values()] };
  }
  return {
    get state() { return state; }, links, linksSnapshot, assertLinksSnapshot, assertCurrent, commit, durations, durationSnapshot, assertDurationSnapshot,
    linkEdition(albumId, provider, edition) {
      assertCurrent();
      assertLibraryEditable();
      const album = state.albums.find(row => row.id === albumId);
      if (!album) throw new Error("Scheda cambiata. Riapri la verifica.");
      const record = setEditionLink(storage, album, provider, edition);
      const written = JSON.stringify(record);
      if (storage.getItem(COLLECTION_KEY) !== written) throw new Error("Raccolta cambiata. Riapri Accord prima di continuare.");
      // This synchronous transaction only updates links, activity and local history.
      // Keep every normalized collection field and adopt only our exact persisted revision.
      serialized = written;
      state = { ...state, activity: record.activity, collectionHistory: record.collectionHistory };
    },
    addPhysical(rows) {
      assertPhysicalEditable();
      commit({ ...state, physical: addPhysicalRecords(state.physical, rows) }, rows.flatMap(row=>[...(row.cd?[scoutSupportKey(row.artist,row.title,"CD")]:[]),...(row.vinyl?[scoutSupportKey(row.artist,row.title,"Vinyl")]:[])]));
    },
    associateSupport(albumId, support, previous = null) {
      assertCurrent();
      assertPhysicalEditable();
      const album = state.albums.find(row => row.id === albumId);
      if (!album) throw new Error("Scheda cambiata. Ripeti la scelta.");
      let records = state.physical;
      let formats = support;
      if (previous) {
        const key = physicalKey(previous.artist, previous.title);
        const original = records.find(row => physicalKey(row.artist, row.title) === key);
        if (!original || original.cd !== previous.cd || original.vinyl !== previous.vinyl)
          throw new Error("Supporti cambiati. Riapri la scheda.");
        records = records.filter(row => row !== original);
        formats = original;
      }
      commit({ ...state, physical: addPhysicalRecords(records, [{ artist: album.artist, title: album.name,
        cd: formats.cd, vinyl: formats.vinyl }]) }, [...(formats.cd?[scoutSupportKey(album.artist,album.name,"CD")]:[]),...(formats.vinyl?[scoutSupportKey(album.artist,album.name,"Vinyl")]:[])]);
    },
    setPhysicalFormat(artist, title, format, checked) {
      assertPhysicalEditable();
      commit({ ...state, physical: setPhysicalRecordFormat(state.physical, artist, title, format, checked) }, [scoutSupportKey(artist,title,format)]);
    },
    pendingChanges() {
      const changed = new Set(), base = new Map(state.base.map((album) => [album.id, album]));
      const current = new Map(state.albums.map((album) => [album.id, album]));
      for (const id of new Set([...base.keys(), ...current.keys()])) {
        if (JSON.stringify(base.get(id) ?? null) !== JSON.stringify(current.get(id) ?? null)) changed.add(id);
      }
      state.pendingRemovals.forEach((album) => changed.add(album.id));
      const durationBase = new Map((state.durationBase?.albums || []).map((row) => [row.id, row.duration_ms]));
      const localDurations = durations();
      for (const id of new Set([...durationBase.keys(), ...Object.keys(localDurations)])) {
        if ((durationBase.get(id) ?? null) !== (localDurations[id] ?? null)) changed.add(id);
      }
      const currentLinks = links();
      const linkBase = localEditionLinks(state.editionLinksBase?.links ?? {});
      for (const id of new Set([...Object.keys(currentLinks), ...Object.keys(linkBase)])) {
        const current = Object.hasOwn(currentLinks, id) ? currentLinks[id] : {};
        const previous = Object.hasOwn(linkBase, id) ? linkBase[id] : {};
        for (const provider of new Set([...Object.keys(current || {}), ...Object.keys(previous)])) {
          if (JSON.stringify(current?.[provider] ?? null) !== JSON.stringify(previous[provider] ?? null)) changed.add(id);
        }
      }
      const physicalBase = new Map(state.physicalBase.map((row) => [physicalKey(row.artist, row.title), row]));
      for (const row of state.physical) {
        const key = physicalKey(row.artist, row.title);
        const previous = physicalBase.get(key);
        if (row.cd !== (previous?.cd ?? false) || row.vinyl !== (previous?.vinyl ?? false)) changed.add(`physical:${key}`);
      }
      for(const intent of state.favoriteIntents||[])changed.add(`favorite:${intent.id}`);
      return changed.size;
    },
    commitSync(next, snapshot, entries, linkSnapshot = null, syncedLinks = null) {
      assertCurrent();
      assertDurationSnapshot(snapshot);
      if (linkSnapshot) assertLinksSnapshot(linkSnapshot);
      const saved = JSON.parse(snapshot.saved || "{}");
      const provenance = provenanceRecords();
      for (const row of entries) {
        if (snapshot.values[row.id] !== row.duration_ms && provenance[row.id]) delete provenance[row.id].duration;
        saved[row.id] = row.duration_ms;
      }
      const value = JSON.stringify(next);
      const updates = [];
      if (entries.length) updates.push([DURATIONS_KEY, saved], [PROVENANCE_KEY, provenance]);
      if (linkSnapshot && JSON.stringify(syncedLinks) !== JSON.stringify(JSON.parse(linkSnapshot.saved || "{}"))) {
        updates.push([EDITION_LINKS_KEY, syncedLinks]);
      }
      writeLocalState(updates, () => storage.setItem(COLLECTION_KEY, value));
      serialized = value;
      state = next;
    },
    saveMissingDuration,
    saveManualDuration(album, minutes, seconds) {
      const duration = manualDurationValue(minutes, seconds);
      return saveMissingDuration(album, duration, { source: "manual", target: album.id,
        identity: [album.id, album.artist, album.name], duration_ms: duration, updated: new Date().toISOString() });
    },
    duplicate: (candidate) => findCollectionAlbum(state.albums, candidate, links()),
    groups: () => duplicateCollectionGroups(state.albums, links()),
    suggestMerge: (group) => suggestDuplicateMerge(group, state.preferences.favoriteIds || []),
    merge(group, expected = state) {
      if (expected !== state) throw new Error("Raccolta cambiata: cerca di nuovo i duplicati.");
      const current = group.map((album) => state.albums.find((record) => record.id === album.id));
      if (current.some((album, index) => !album || JSON.stringify(album) !== JSON.stringify(group[index]))) {
        throw new Error("Copie cambiate: cerca di nuovo i duplicati.");
      }
      const proposal = suggestDuplicateMerge(current, state.preferences.favoriteIds || []);
      const next = removeFrom(state, proposal.removeIds);
      const favorites = new Set((state.preferences.favoriteIds || []).filter((id) => !proposal.removeIds.includes(id)));
      if (proposal.favorite) favorites.add(proposal.album.id);
      commit({ ...next, albums: next.albums.map((album) => album.id === proposal.album.id ? proposal.album : album),
        preferences: { ...state.preferences, favoriteIds: [...favorites] },
        favoriteMergeIntents: [...(state.favoriteMergeIntents||[]),{from:proposal.removeIds,to:proposal.album.id}],
        duplicateMergeHistory: [...(state.duplicateMergeHistory || []), { originals: current, merged: proposal.album,
          at: new Date().toISOString() }] });
      return proposal;
    },
    add(candidate, { replaceId = null, distinct = false, physical = null } = {}) {
      assertCurrent();
      const record = validateAlbum(candidate), found = findCollectionAlbum(state.albums, record, links());
      if (physical !== null && (!physical || typeof physical !== "object" || Array.isArray(physical)
          || Object.keys(physical).some((key) => !["cd", "vinyl"].includes(key))
          || typeof physical.cd !== "boolean" || typeof physical.vinyl !== "boolean")) {
        throw new Error("Formati posseduti non validi.");
      }
      const withPhysical = (records) => {
        if (!physical || (!physical.cd && !physical.vinyl)) return records;
        const next = addPhysicalRecords(records, [{ artist: record.artist, title: record.name,
          cd: physical.cd, vinyl: physical.vinyl }]);
        if (JSON.stringify(next) === JSON.stringify(records)) return records;
        assertPhysicalEditable();
        return next;
      };
      if (found && (!distinct || found.album.id === record.id) && found.album.id !== replaceId) return found;
      let next = replaceId ? removeFrom(state, [replaceId]) : state;
      if (next.albums.some((album) => album.id === record.id)) throw new Error("Questo identificativo e' gia' presente.");
      next = { ...next, albums: [...next.albums, record], physical: withPhysical(next.physical),
        pendingRemovals: next.pendingRemovals.filter((album) => album.id !== record.id),
        restoredAlbumIds: [...new Set([...(next.restoredAlbumIds || []),
          ...next.deletedAlbums.filter((album) => album.id === record.id).map((album) => album.id)])] };
      if (distinct && found) next.distinctAlbumPairs = [...(next.distinctAlbumPairs || []),
        [record, found.album].map((album) => JSON.stringify([album.id, album.artist, album.name, album.year])).sort()];
      commit(next, physical?[...(physical.cd?[scoutSupportKey(record.artist,record.name,"CD")]:[]),...(physical.vinyl?[scoutSupportKey(record.artist,record.name,"Vinyl")]:[])]:[]);
      return null;
    },
    update(id, changes) {
      const previous = state.albums.find((album) => album.id === id);
      if (!previous) throw new Error("Album non piu' presente.");
      const record = validateAlbum({ ...previous, ...changes });
      commit({ ...state, albums: state.albums.map((album) => album.id === id ? record : album) });
    },
    metadataSnapshot(id) {
      assertCurrent();
      const album = state.albums.find((item) => item.id === id);
      if (!album) throw new Error("Album non più presente.");
      return { album: JSON.parse(JSON.stringify(album)), syncOwner: state.syncOwner, libraryOwner: state.libraryOwner };
    },
    updateMetadata(snapshot, changes) {
      if (!snapshot?.album || !changes || typeof changes !== "object" || Array.isArray(changes)
          || Object.keys(changes).some((field) => !METADATA_FIELDS.includes(field))) {
        throw new Error("Modifica delle informazioni non valida.");
      }
      assertCurrent();
      const original = snapshot.album;
      const current = state.albums.find((album) => album.id === original.id);
      if (!current || snapshot.syncOwner !== state.syncOwner || snapshot.libraryOwner !== state.libraryOwner
          || JSON.stringify(metadataIdentity(current)) !== JSON.stringify(metadataIdentity(original))) {
        throw new Error("L’album o la raccolta è cambiata. Riapri la scheda prima di salvare.");
      }
      const patch = { ...original, ...changes };
      if (Object.hasOwn(changes, "genres") && !Object.hasOwn(changes, "primary_genre")) {
        const key = (label) => String(label ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase();
        if (Array.isArray(changes.genres) && !changes.genres.some((genre) => key(genre) === key(original.primary_genre))) {
          patch.primary_genre = "";
        }
      }
      const desired = validateAlbum(patch);
      const touched = METADATA_FIELDS.filter((field) => !sameMetadata(original, desired, field));
      if (!touched.length) return false;
      const guarded = new Set(touched);
      if (guarded.has("genres") || guarded.has("primary_genre")) {
        guarded.add("genres"); guarded.add("primary_genre");
      }
      if ([...guarded].some((field) => !sameMetadata(original, current, field))) {
        throw new Error("Le informazioni che stai modificando sono cambiate. Riapri la scheda prima di salvare.");
      }
      const updated = validateAlbum({ ...current, ...Object.fromEntries(touched.map((field) => [field, desired[field]])) });
      commit({ ...state, albums: state.albums.map((album) => album === current ? updated : album) });
      return true;
    },
    bulkStatusSnapshot(ids, status) {
      if (!Array.isArray(ids) || !ids.length || !ALBUM_STATES.has(status)) {
        throw new Error("Selezione o stato di ascolto non validi.");
      }
      assertCurrent();
      const byId = new Map(state.albums.map(album => [album.id, album]));
      const rows = [...new Set(ids)].map(id => {
        const album = byId.get(id);
        if (!album) throw new Error("Un album selezionato non è più presente. Controlla la selezione.");
        return Object.freeze({ id, identity: JSON.stringify(metadataIdentity(album)), status: album.status });
      });
      const draft = Object.freeze({ rows: Object.freeze(rows), status, syncOwner: state.syncOwner, libraryOwner: state.libraryOwner });
      bulkStatusDrafts.add(draft);
      return draft;
    },
    applyBulkStatus(draft) {
      if (!bulkStatusDrafts.has(draft)) throw new Error("Conferma di modifica non valida.");
      assertCurrent();
      const byId = new Map(state.albums.map(album => [album.id, album]));
      if (draft.syncOwner !== state.syncOwner || draft.libraryOwner !== state.libraryOwner
          || draft.rows.some(row => {
            const album = byId.get(row.id);
            return !album || album.status !== row.status || JSON.stringify(metadataIdentity(album)) !== row.identity;
          })) {
        throw new Error("La raccolta o gli stati selezionati sono cambiati. Riapri la conferma.");
      }
      const changed = new Set(draft.rows.filter(row => row.status !== draft.status).map(row => row.id));
      if (!changed.size) return 0;
      commit({ ...state, albums: state.albums.map(album => changed.has(album.id)
        ? validateAlbum({ ...album, status: draft.status }) : album) });
      return changed.size;
    },
    updateMany(ids, changes) {
      if(!Array.isArray(ids)||!ids.length||Object.keys(changes).some(k=>!["status","genres","primary_genre"].includes(k)))throw new Error("Modifica multipla non valida.");
      const selected=new Set(ids);
      if([...selected].some(id=>!state.albums.some(a=>a.id===id)))throw new Error("Raccolta cambiata.");
      commit({...state,albums:state.albums.map(a=>selected.has(a.id)?validateAlbum({...a,...changes}):a)});
    },
    bulkGenreSnapshot(ids, label) {
      const genre = typeof label === "string" ? label.trim().replace(/\s+/g, " ") : "";
      if (!Array.isArray(ids) || !ids.length || !genre || genre.length > 80 || /[\p{Cc}\p{Cf}]/u.test(genre)) {
        throw new Error("Seleziona almeno un album e indica un genere valido (massimo 80 caratteri).");
      }
      assertCurrent();
      const byId = new Map(state.albums.map(album => [album.id, album]));
      const rows = [...new Set(ids)].map(id => {
        const album = byId.get(id);
        if (!album) throw new Error("Un album selezionato non è più presente. Controlla la selezione.");
        const existing = album.genres.some(value => value.toLocaleLowerCase() === genre.toLocaleLowerCase());
        if (!existing && album.genres.length >= 20) {
          throw new Error(`«${album.name}» ha già 20 generi. Deselezionalo o modifica la sua scheda.`);
        }
        return Object.freeze({ id, name: album.name, artist: album.artist, existing,
          identity: JSON.stringify(metadataIdentity(album)), originalGenres: JSON.stringify(album.genres), primary: album.primary_genre });
      });
      const draft = Object.freeze({ rows: Object.freeze(rows), genre, syncOwner: state.syncOwner, libraryOwner: state.libraryOwner });
      bulkGenreDrafts.add(draft);
      return draft;
    },
    applyBulkGenre(draft) {
      if (!bulkGenreDrafts.has(draft)) throw new Error("Conferma di modifica non valida.");
      assertCurrent();
      const byId = new Map(state.albums.map(album => [album.id, album]));
      if (draft.syncOwner !== state.syncOwner || draft.libraryOwner !== state.libraryOwner
          || draft.rows.some(row => {
            const album = byId.get(row.id);
            return !album || JSON.stringify(metadataIdentity(album)) !== row.identity
              || JSON.stringify(album.genres) !== row.originalGenres || album.primary_genre !== row.primary;
          })) {
        throw new Error("La raccolta o i generi selezionati sono cambiati. Riapri la conferma.");
      }
      const changed = new Set(draft.rows.filter(row => !row.existing).map(row => row.id));
      if (!changed.size) return 0;
      const albums = state.albums.map(album => changed.has(album.id)
        ? validateAlbum({ ...album, genres: [...album.genres, draft.genre] }) : album);
      commit({ ...state, albums });
      return changed.size;
    },
    addPhysicalMany(ids, format) {
      const selected=new Set(ids);
      if(!selected.size||!["cd","vinyl"].includes(format)||[...selected].some(id=>!state.albums.some(a=>a.id===id)))throw Error("Selezione o formato non validi.");
      assertPhysicalEditable();
      const rows=state.albums.filter(a=>selected.has(a.id)).map(a=>({artist:a.artist,title:a.name,cd:format==="cd",vinyl:format==="vinyl"}));
      commit({...state,physical:addPhysicalRecords(state.physical,rows)},rows.map(a=>scoutSupportKey(a.artist,a.title,format)));
    },
    favorite(id) {
      if (!state.albums.some((album) => album.id === id)) throw new Error("Album non piu' presente.");
      const favorites = new Set(state.preferences.favoriteIds || []);
      if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
      commit({ ...state, preferences: { ...state.preferences, favoriteIds: [...favorites] } });
    },
    remove(ids, expected = state) {
      if (expected !== state) throw new Error("Raccolta cambiata: riapri il confronto.");
      commit(removeFrom(state, ids));
    },
    identity: collectionAlbumIdentity,
  };
}

export function catalogCoverOrigin(url, sourceId) {
  if (typeof url !== "string" || typeof sourceId !== "string") return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) return null;
  const host=parsed.hostname;
  if ((host.endsWith(".scdn.co") || host.endsWith(".spotifycdn.com")) && /^[A-Za-z0-9]{1,32}$/.test(sourceId)) {
    return {image:parsed.href,provider:"spotify",edition:"https://open.spotify.com/album/"+sourceId};
  }
  if (host==="resources.tidal.com" && /^tidal:[1-9][0-9]{0,31}$/.test(sourceId)) {
    return {image:parsed.href,provider:"tidal",edition:"https://tidal.com/browse/album/"+sourceId.slice(6)};
  }
  if (host==="static.qobuz.com" && /^qobuz:[A-Za-z0-9]{1,120}$/.test(sourceId)) {
    return {image:parsed.href,provider:"qobuz",edition:"https://open.qobuz.com/album/"+sourceId.slice(6)};
  }
  return null;
}

const LINKED_REFERENCE_TTL_MS=24*60*60*1000;
const usableCoverReference=(row,now)=>row?.linkedUntil==null||
  (Number.isSafeInteger(row.linkedUntil)&&row.linkedUntil>now);

export function createCollectionCoverCache(indexedDB,{now=()=>Date.now(),allowAlternate=()=>false}={}) {
  let opening;
  async function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open("accord-album-covers-v1", 2);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("covers")) request.result.createObjectStore("covers", { keyPath: "id" });
        if (!request.result.objectStoreNames.contains("lastfm-history")) request.result.createObjectStore("lastfm-history", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Archivio copertine non disponibile."));
      request.onblocked = () => reject(new Error("Archivio copertine bloccato da un'altra scheda."));
    });
    return opening;
  }
  return {
    async get(id) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const request = db.transaction("covers").objectStore("covers").get(id);
        request.onsuccess = () => resolve(request.result?.data ? new Uint8Array(request.result.data) : null);
        request.onerror = () => reject(new Error("Copertina locale non leggibile."));
      });
    },
    async put(id, data) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("covers", "readwrite"), objectStore = transaction.objectStore("covers");
        const request = objectStore.get(id);
        request.onsuccess = () => objectStore.put({ ...(request.result || { id }), data: data.slice().buffer });
        transaction.oncomplete = () => resolve();
        transaction.onabort = transaction.onerror = () => reject(new Error("Copertina non salvata offline."));
      });
    },
    async putMany(rows) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("covers", "readwrite");
        const objectStore = transaction.objectStore("covers");
        transaction.oncomplete = () => resolve();
        transaction.onabort = transaction.onerror = () => reject(new Error("Copertine non salvate offline."));
        for (const [id, data] of rows) {
          const request = objectStore.get(id);
          request.onsuccess = () => objectStore.put({ ...(request.result || { id }), data: data.slice().buffer });
        }
      });
    },
    async getUrl(id) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const request = db.transaction("covers").objectStore("covers").get(id);
        request.onsuccess = () => resolve(typeof request.result?.url === "string" && usableCoverReference(request.result,now()) ? request.result.url : null);
        request.onerror = () => reject(new Error("Indirizzo copertina non leggibile."));
      });
    },
    async getCatalogSource(id,{attachedOnly=false}={}) {
      const db = await database();
      return new Promise((resolve,reject) => {
        const request=db.transaction("covers").objectStore("covers").get(id);
        request.onsuccess=()=>{
          const row=request.result, alt=row?.alternate;
          if(alt&&Number.isSafeInteger(alt.linkedUntil)&&alt.linkedUntil>now()&&allowAlternate(id,alt.sourceId)){
            const image=catalogCoverOrigin(alt.url,alt.sourceId);
            if(image){resolve(image);return;}
          }
          resolve((!attachedOnly||row?.sourceId===id)&&usableCoverReference(row,now())
            ?catalogCoverOrigin(row?.url,row?.sourceId):null);
        };
        request.onerror=()=>reject(new Error("Fonte copertina non leggibile."));
      });
    },
    async readCatalogReference(id) {
      const db = await database();
      return new Promise((resolve,reject) => {
        const request=db.transaction("covers").objectStore("covers").get(id);
        request.onsuccess=()=>resolve({
          url:request.result?.url??null,sourceId:request.result?.sourceId??null,
          ...(request.result?.alternate?{alternate:request.result.alternate}:{}),
        });
        request.onerror=()=>reject(Error("Indirizzo copertina non leggibile."));
      });
    },
    async updateLinkedReference(id, url, expected, isCurrent, sourceId=id) {
      if (!catalogCoverOrigin(url,sourceId)||!expected||typeof isCurrent!=="function"
          ||(sourceId!==id&&!allowAlternate(id,sourceId))) return false;
      const db=await database();
      return new Promise((resolve,reject) => {
        const transaction=db.transaction("covers","readwrite"), objectStore=transaction.objectStore("covers");
        const request=objectStore.get(id);
        let changed=false, failure;
        request.onsuccess=()=>{
          try {
            const row=request.result;
            if ((row?.url??null)!==expected.url || (row?.sourceId??null)!==expected.sourceId
                ||JSON.stringify(row?.alternate??null)!==JSON.stringify(expected.alternate??null)||!isCurrent()) return;
            const linkedUntil=now()+LINKED_REFERENCE_TTL_MS;
            if(sourceId!==id){
              if(!allowAlternate(id,sourceId))return;
              objectStore.put({...row,id,alternate:{url,sourceId,linkedUntil}});
            }else{
              const next={...row,id,url,sourceId,linkedUntil};
              delete next.alternate;
              objectStore.put(next);
            }
            changed=true;
          } catch(error){failure=error;transaction.abort();}
        };
        transaction.oncomplete=()=>resolve(changed);
        transaction.onabort=transaction.onerror=()=>reject(failure??Error("Indirizzo copertina non salvato."));
      });
    },
    async putUrl(id, url, sourceId = null) {
      const db = await database();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("covers", "readwrite"), objectStore = transaction.objectStore("covers");
        const request = objectStore.get(id);
        request.onsuccess = () => objectStore.put({ ...(request.result || { id }), url, linkedUntil:null, sourceId:catalogCoverOrigin(url,sourceId) ? sourceId : null });
        transaction.oncomplete = () => resolve();
        transaction.onabort = transaction.onerror = () => reject(new Error("Indirizzo copertina non salvato."));
      });
    },
  };
}
