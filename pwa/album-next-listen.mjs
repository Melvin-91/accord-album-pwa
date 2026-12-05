import { listeningCandidates } from "./album-qol-v2.mjs?v=5";

import { suggestDurationQueue } from "./music-qol.mjs?v=1";

const key = (value) => String(value ?? "").normalize("NFKC").trim().toLocaleLowerCase("it");
const genresOf = (album) => new Map((album?.genres || []).map((genre) => [key(genre), genre]).filter(([id]) => id));
const scoreOf = (album) => Number.isFinite(album?.rating) ? album.rating : 0;
const collator = new Intl.Collator("it", { numeric: true, sensitivity: "base" });
const cmp = (a, b) => collator.compare(a.artist, b.artist) || collator.compare(a.name, b.name)
  || String(a.id).localeCompare(String(b.id), "en");

/** Local fallback: current judgments only, never inferred chronology, no mutation. */
export function nextListeningSuggestions(rows, albums, durations, minutes, minRating) {
  const favArtists = new Set(), favGenres = new Set();
  for (const album of albums) {
    if (album.status !== "liked") continue;
    const artist = key(album.artist);
    if (artist) favArtists.add(artist);
    for (const genre of genresOf(album).keys()) favGenres.add(genre);
  }
  const eligible = listeningCandidates(rows.filter((row) => row.album?.status === "queued"),
    durations, minutes, minRating);
  const items = new Map();
  for (const row of eligible) {
    if (items.has(row.id)) continue;
    const artistMatch = !!key(row.artist) && favArtists.has(key(row.artist));
    const commonGenres = [...genresOf(row.album)].filter(([id]) => favGenres.has(id))
      .map(([, label]) => label).sort(collator.compare);
    items.set(row.id, { row, artistMatch, commonGenres });
  }
  return [...items.values()].sort((a, b) =>
    Number(b.artistMatch) - Number(a.artistMatch)
    || Math.min(3, b.commonGenres.length) - Math.min(3, a.commonGenres.length)
    || scoreOf(b.row.album) - scoreOf(a.row.album)
    || cmp(a.row, b.row));
}

/** Read-only preview. An explicit, positive space is required for a timed queue. */
export function previewTimedListeningQueue(rows, durations, minutes) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error("Inserisci da 1 a 1440 minuti.");
  }
  const eligible = new Map(rows.filter(({ album }) => album?.status === "queued")
    .map(({ album }) => [album.id, album]));
  const known = Object.fromEntries([...eligible.keys()].filter((id) =>
    Object.hasOwn(durations, id) && Number.isSafeInteger(durations[id]) && durations[id] > 0)
    .map((id) => [id, durations[id]]));
  const result = suggestDurationQueue([...eligible.values()], known, minutes * 60_000);
  return {
    entries: result.ids.map((id) => ({ album: eligible.get(id), duration: known[id] })),
    durationMs: result.durationMs,
    missing: result.missingDurationIds.length,
    duplicates: result.duplicateSkippedIds.length,
    overBudget: result.overBudgetIds.length,
    remainingMs: minutes * 60_000 - result.durationMs,
  };
}

export const TIMED_QUEUE_KEY = "accord-album-local-timed-queue-v1";
const queueError = () => Error("Coda locale non leggibile. Nessun dato è stato modificato.");
const supportedId = /^(?:[A-Za-z0-9]{1,120}|tidal:[1-9][0-9]{0,119}|qobuz:[A-Za-z0-9]{1,120})$/;

function queuePayload(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500
      || ids.some(id => typeof id !== "string" || !supportedId.test(id)) || new Set(ids).size !== ids.length) {
    throw queueError();
  }
  return { version: 1, ids: [...ids] };
}
export function readTimedQueue(storage) {
  const snapshot = storage.getItem(TIMED_QUEUE_KEY);
  if (snapshot === null) return { snapshot, ids: [] };
  try {
    if (snapshot.length > 70_000) throw queueError();
    const value = JSON.parse(snapshot);
    if (!value || value.version !== 1 || Object.keys(value).length !== 2) throw queueError();
    return { snapshot, ids: queuePayload(value.ids).ids };
  } catch { throw queueError(); }
}
/** Adjust only entries already in this device's saved queue; emptying stays a separate action. */
export function editTimedQueue(ids, index, direction) {
  const { ids: next } = queuePayload(ids);
  if (!Number.isInteger(index) || index < 0 || index >= next.length
      || !["up", "down", "remove"].includes(direction)) throw queueError();
  if (direction === "remove") {
    if (next.length > 1) next.splice(index, 1);
  } else {
    const target = index + (direction === "up" ? -1 : 1);
    if (target >= 0 && target < next.length) [next[index], next[target]] = [next[target], next[index]];
  }
  return next;
}
/** One bounded local write, refusal on absence of lock, corruption or stale preview. */
export async function saveTimedQueue(storage, ids, expected, lock) {
  const encoded = ids?.length === 0 && Array.isArray(ids) ? null : JSON.stringify(queuePayload(ids));
  if (typeof lock !== "function") throw Error("Salvataggio sicuro della coda non disponibile in questo browser.");
  return lock(TIMED_QUEUE_KEY, () => {
    if (readTimedQueue(storage).snapshot !== expected) {
      throw Error("La coda è cambiata in un’altra scheda. Riaprila prima di riprovare.");
    }
    try {
      if (encoded === null) storage.removeItem(TIMED_QUEUE_KEY);
      else storage.setItem(TIMED_QUEUE_KEY, encoded);
    } catch { throw Error("Salvataggio della coda non riuscito. Riprova dopo aver liberato spazio."); }
  });
}
