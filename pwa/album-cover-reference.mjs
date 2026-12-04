export const COVER_REFERENCES_KEY = "accord-album-cover-references-v1";
const MBID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const albumKey = (id) => /^(?:[A-Za-z0-9]{1,32}|tidal:[0-9]{1,32}|qobuz:[A-Za-z0-9]{1,120})$/.test(id)
  && !["__proto__", "prototype", "constructor"].includes(id);
export function releaseCoverReference(input) {
  let link;
  try { link = new URL(String(input).trim()); } catch {}
  const match = link?.pathname.match(/^\/release\/([^/]+)(?:\/cover-art)?\/?$/);
  if (!match || link.origin !== "https://musicbrainz.org" || link.username || link.password ||
      link.search || link.hash || !MBID.test(match[1])) {
    throw Error("Incolla il link HTTPS di una singola edizione MusicBrainz.");
  }
  return match[1].toLowerCase();
}
export const releaseCoverSources = (id) => typeof id === "string" && MBID.test(id) ? {
  image: `https://coverartarchive.org/release/${id.toLowerCase()}/front-250`,
  edition: `https://musicbrainz.org/release/${id.toLowerCase()}`,
} : null;
export function readCoverReferences(storage) {
  const raw = storage.getItem(COVER_REFERENCES_KEY);
  if (raw === null) return Object.create(null);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error();
    const result = Object.create(null);
    for (const [id, mbid] of Object.entries(parsed)) {
      if (!albumKey(id) || typeof mbid !== "string" || !MBID.test(mbid)) throw Error();
      result[id] = mbid.toLowerCase();
    }
    return result;
  } catch {
    throw Error("Collegamenti delle copertine non leggibili. Nessun dato modificato.");
  }
}
export function commitCoverReference(storage, id, expected, next) {
  if (!albumKey(id) || (next !== null && (typeof next !== "string" || !MBID.test(next)))) {
    throw Error("Collegamento non valido.");
  }
  const current = readCoverReferences(storage);
  if ((current[id] ?? null) !== expected) throw Error("La copertina è cambiata. Riapri la scheda prima di continuare.");
  if (next === null) delete current[id]; else current[id] = next.toLowerCase();
  storage.setItem(COVER_REFERENCES_KEY, JSON.stringify(current));
  return current;
}
