import { validateDocument } from "./core.mjs?v=54";
import { validatePhysicalRecords } from "./physical-collection.mjs?v=2";
import { EDITION_LINKS_KEY, validateEditionLinks, localEditionLinks } from "./edition-links-sync.mjs?v=1";
import { PERSONAL_ART_KEY, readPersonalCovers, scoutIdentity, validPersonalCover } from "./album-qol-v2.mjs?v=5";
import { COVER_REFERENCES_KEY, readCoverReferences, releaseCoverSources } from "./album-cover-reference.mjs?v=1";

export const RECOVERY_KEY = "accord-album-recovery-profile-v1";
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
const COLLECTION = "accord-album-pwa-v1", DURATIONS = "accord-listening-album-durations-v1";
const destinationKeys = [COLLECTION, DURATIONS, EDITION_LINKS_KEY, PERSONAL_ART_KEY, COVER_REFERENCES_KEY];
const FIELDS = ["albums", "favorites", "physical", "editions", "durations", "personalCovers", "coverReferences"];
const rootFields = ["format", "version", "payload", "sha256"];
const validRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exactly = (value, fields) => validRecord(value) && Object.keys(value).length === fields.length
  && fields.every(key => Object.hasOwn(value, key));
const error = () => Error("Backup musicale non valido o danneggiato. Nessun dato modificato.");
const encode = value => new TextEncoder().encode(value);

function normalize(payload) {
  if (!exactly(payload, FIELDS) || !Array.isArray(payload.albums) || payload.albums.length > 20000 ||
      !Array.isArray(payload.favorites) || !validRecord(payload.durations) ||
      !validRecord(payload.personalCovers) || !validRecord(payload.coverReferences)) throw error();
  const albums = validateDocument({ format: "accord-album-collection", version: 4, albums: payload.albums });
  if (albums.some(album => album.cover_sha256 !== null)) throw error();
  const byId = new Map(albums.map(album => [album.id, album]));
  if (byId.size !== albums.length || new Set(payload.favorites).size !== payload.favorites.length ||
      payload.favorites.some(id => !byId.has(id))) throw error();
  const physical = validatePhysicalRecords(payload.physical);
  const knownArt = new Set([...albums.map(a => scoutIdentity(a.artist, a.name)),
    ...physical.map(a => scoutIdentity(a.artist, a.title))]);
  const editions = validateEditionLinks(payload.editions);
  for (const [id, entries] of Object.entries(editions)) {
    const album = byId.get(id);
    if (!album || Object.values(entries).some(entry => JSON.stringify(entry.source) !==
        JSON.stringify([album.id, album.artist, album.name]))) throw error();
  }
  for (const [id, value] of Object.entries(payload.durations)) if (!byId.has(id)
      || !Number.isSafeInteger(value) || value <= 0) throw error();
  for (const [id, value] of Object.entries(payload.coverReferences)) if (!byId.has(id)
      || !releaseCoverSources(value)) throw error();
  for (const [key, value] of Object.entries(payload.personalCovers)) if (!knownArt.has(key)
      || !validPersonalCover(value)) throw error();
  return { albums, favorites: [...payload.favorites], physical, editions, durations: payload.durations,
    personalCovers: payload.personalCovers, coverReferences: payload.coverReferences };
}
const filtered = (entries, eligible) => Object.fromEntries(Object.entries(entries).filter(([id]) => eligible.has(id)));
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(value))),
  byte => byte.toString(16).padStart(2, "0")).join("");
export async function exportAlbumMusic(store, storage) {
  store.assertCurrent();
  const albumRows = store.state.albums, physical = store.state.physical;
  const ids = new Set(albumRows.map(a => a.id));
  const artIds = new Set([...albumRows.map(a => scoutIdentity(a.artist, a.name)),
    ...physical.map(a => scoutIdentity(a.artist, a.title))]);
  const validLinks = validateEditionLinks(store.links(), true);
  const editions = Object.fromEntries(albumRows.flatMap(album => {
    const entries = Object.entries(validLinks[album.id] || {}).filter(([, entry]) =>
      JSON.stringify(entry.source) === JSON.stringify([album.id, album.artist, album.name]));
    return entries.length ? [[album.id, Object.fromEntries(entries)]] : [];
  }));
  const payload = normalize({
    albums: albumRows.map(album => ({ ...album, cover_sha256: null,
      url: album.id.startsWith("tidal:") ? `https://tidal.com/browse/album/${album.id.slice(6)}`
        : album.id.startsWith("qobuz:") ? `https://play.qobuz.com/album/${album.id.slice(6)}`
        : `https://open.spotify.com/album/${album.id}` })),
    favorites: (store.state.preferences.favoriteIds || []).filter(id => ids.has(id)), physical,
    editions, durations: filtered(store.durations(), ids),
    personalCovers: filtered(readPersonalCovers(storage), artIds), coverReferences: filtered(readCoverReferences(storage), ids),
  });
  const sha256 = await digest(JSON.stringify(payload));
  const text = JSON.stringify({ format: "accord-album-music-backup", version: 1, payload, sha256 });
  if (encode(text).length > MAX_BACKUP_BYTES) throw Error("Copia troppo grande per il ripristino locale (massimo 2 MiB). Nessun file incompleto esportato.");
  return text;
}
export async function inspectAlbumMusic(text) {
  if (typeof text !== "string" || encode(text).length > MAX_BACKUP_BYTES) throw error();
  let document;
  try { document = JSON.parse(text); } catch { throw error(); }
  if (!exactly(document, rootFields) || document.format !== "accord-album-music-backup" || document.version !== 1 ||
      !/^[a-f0-9]{64}$/.test(document.sha256 ?? "") ||
      await digest(JSON.stringify(document.payload)) !== document.sha256) throw error();
  return normalize(document.payload);
}
export function backupCounts(payload) {
  return [
    ["Album e metadati", payload.albums.length], ["Con note", payload.albums.filter(a => a.notes?.trim()).length],
    ["Preferiti", payload.favorites.length], ["CD", payload.physical.filter(a => a.cd).length],
    ["Vinili", payload.physical.filter(a => a.vinyl).length],
    ["Associazioni di edizione", Object.values(payload.editions).reduce((sum, entries) => sum + Object.keys(entries).length, 0)],
    ["Durate", Object.keys(payload.durations).length], ["Copertine personali", Object.keys(payload.personalCovers).length],
    ["Riferimenti di copertina", Object.keys(payload.coverReferences).length],
  ];
}
function keys(storage) {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(Boolean).sort();
}
export function recoveryDestination(storage) {
  const relevant = keys(storage).filter(key => key.startsWith("accord-") && !["accord-suite:appearance", "accord-music-service-v1"].includes(key));
  const clean = relevant.length === 0;
  // Do not read credential or pending-operation values, even when the profile is not clean.
  return { clean, fingerprint: JSON.stringify(relevant) };
}
export function openAlbumRecoveryStorage(raw) {
  let cached = null, cachedRaw = null;
  function slot() {
    const encoded = raw.getItem(RECOVERY_KEY);
    if (encoded === null) return null;
    if (destinationKeys.some(key => raw.getItem(key) !== null)) throw Error(
      "Sono presenti dati locali separati dalla copia recuperata. Nessun dato è stato sovrascritto.");
    if (encoded === cachedRaw) return cached;
    let record;
    try { record = JSON.parse(encoded); } catch { throw error(); }
    if (!validRecord(record) || Object.entries(record).some(([key, value]) => !destinationKeys.includes(key) || typeof value !== "string")) throw error();
    cached = record; cachedRaw = encoded;
    return record;
  }
  return {
    getItem(key) { const state = destinationKeys.includes(key) ? slot() : null;
      return state ? state[key] ?? null : raw.getItem(key); },
    setItem(key, value) { const state = destinationKeys.includes(key) ? slot() : null;
      if (!state) return raw.setItem(key, value);
      return raw.setItem(RECOVERY_KEY, JSON.stringify({ ...state, [key]: String(value) })); },
    removeItem(key) { const state = destinationKeys.includes(key) ? slot() : null;
      if (!state) return raw.removeItem(key);
      const next = { ...state }; delete next[key]; return raw.setItem(RECOVERY_KEY, JSON.stringify(next)); },
  };
}
export function restoreAlbumMusic(raw, preview, expected, lock) {
  if (!lock?.request) throw Error("Questo browser non offre il blocco necessario al ripristino sicuro. Puoi comunque verificare la copia.");
  if (!expected?.clean) throw Error("Il ripristino è consentito solo in un profilo Album vuoto. Nessun dato modificato.");
  const data = normalize(preview);
  const hydrated = JSON.stringify(Object.fromEntries([
    [COLLECTION, { albums: data.albums, base: data.albums, physical: data.physical,
      physicalBase: data.physical, preferences: { favoriteIds: data.favorites } }],
    [DURATIONS, data.durations], [EDITION_LINKS_KEY, localEditionLinks(data.editions)],
    [PERSONAL_ART_KEY, data.personalCovers], [COVER_REFERENCES_KEY, data.coverReferences],
  ].map(([key, value]) => [key, JSON.stringify(value)])));
  return lock.request(RECOVERY_KEY, () => {
    const live = recoveryDestination(raw);
    if (!live.clean || live.fingerprint !== expected.fingerprint) throw Error(
      "Il profilo è cambiato dopo l’anteprima. Nessun dato è stato sovrascritto.");
    // One Storage write: a quota/permission error cannot make a partial recovery visible.
    raw.setItem(RECOVERY_KEY, hydrated);
  });
}
