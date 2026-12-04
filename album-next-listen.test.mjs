import test from "node:test";
import assert from "node:assert/strict";
import { nextListeningSuggestions as suggest, previewTimedListeningQueue as queue, readTimedQueue, saveTimedQueue, TIMED_QUEUE_KEY } from "./album-next-listen.mjs";
const album = (id, artist, genres, status = "queued", rating = null) =>
  ({ id, artist, genres, status, rating, name: "Titolo " + id });
const row = (album) => ({ id: album.id, artist: album.artist, name: album.name, album });
test("suggestions are only queued, without excluding owned albums, and deduplicate by ID", () => {
  const liked = album("1", "Band", ["Metal"], "liked"), queued = album("2", "Band", ["Metal"]);
  const owned = { ...row(queued), physical: { cd: true, vinyl: true } };
  const neutral = row(album("3", "Band", ["Metal"], "neutral"));
  assert.deepEqual(suggest([row(liked), owned, owned, neutral, { id: "p", physical: { cd: true } }],
    [liked, queued], {}, 0, 0).map(item => item.row.id), ["2"]);
});
test("same artist and shared genres are verifiable reasons; dates and input order cannot imply recency", () => {
  const liked = album("a", " Artista ", ["Metal"], "liked");
  const a = row(album("b", "ARTISTA", ["Rock"]));
  const b = row(album("c", "Altro", [" metal "]));
  const c = row(album("d", "Band", ["Metal"], "queued", 5));
  const rows = [c, a, b], before = structuredClone(rows);
  const result = suggest(rows, [liked], {}, 0, 0);
  assert.deepEqual(result.map(item => item.row.id), ["b", "d", "c"]);
  assert.equal(result[0].artistMatch, true);
  assert.deepEqual(result[1].commonGenres, ["Metal"]);
  assert.deepEqual(result[2].commonGenres, [" metal "]);
  assert.deepEqual(suggest([...rows].reverse(), [{ ...liked, modified_at: "2030-01-01" }], {}, 0, 0), result);
  assert.deepEqual(rows, before);
});
test("duration and rating stay strict; unknown duration is eligible only with no time limit", () => {
  const rows = [row(album("1", "A", [], "queued", 4)),
    row(album("2", "B", [], "queued", 4.5)), row(album("3", "C", [], "queued", 5))];
  const durations = { "1": 60 * 60000, "2": 61 * 60000 };
  assert.deepEqual(suggest(rows, [], durations, 60, 4).map(x => x.row.id), ["1"]);
  assert.deepEqual(suggest(rows, [], durations, 60, 4.5), []);
  assert.deepEqual(suggest(rows, [], durations, 0, 0).map(x => x.row.id), ["3", "2", "1"]);
});
test("timed preview includes only queued rows with valid durations, never exceeds budget or mutates", () => {
  const a = album("1", "Band", [], "queued", 5), b = album("2", "Band", [], "queued", 3);
  const c = album("3", "Band", [], "queued"), d = album("4", "Other", [], "liked");
  const rows = [row(a), { ...row(b), physical: { cd: true } }, row(a), row(c), row(d), { id:"p" }];
  const durations = { "1": 30 * 60000, "2": 20 * 60000, "3": -1, "4": 60_000 };
  const old = structuredClone([rows, durations]);
  const result = queue(rows, durations, 50);
  assert.deepEqual(result.entries.map(({ album }) => album.id), ["1", "2"]);
  assert.equal(result.durationMs, 50 * 60_000);
  assert.equal(result.missing, 1);
  assert.equal(result.remainingMs, 0);
  assert.equal(result.overBudget, 0);
  const partial = queue(rows, durations, 49);
  assert.equal(partial.durationMs, 30 * 60_000);
  assert.equal(partial.remainingMs, 19 * 60_000);
  assert.equal(partial.overBudget, 1);
  const empty = queue(rows, durations, 15);
  assert.equal(empty.remainingMs, 15 * 60_000);
  assert.equal(empty.overBudget, 2);
  assert.equal(empty.missing, 1);
  assert.deepEqual([rows, durations], old);
});
test("timed preview excludes duplicate editions and rejects an invalid allotted time", () => {
  const a = { ...album("a", "Band", []), name:"Disco" };
  const b = { ...a, id:"b", name:"Disco (Deluxe Edition)" };
  const durations = { a: 10 * 60000, b: 10 * 60000 };
  const result = queue([row(b), row(a)], durations, 60);
  assert.equal(result.entries.length, 1);
  assert.equal(result.duplicates, 1);
  for (const bad of [0, -1, 1.5, 1441, NaN, "60"]) assert.throws(() => queue([], {}, bad), /1440/);
});
test("local queue persists only ordered IDs and rejects a stale competing write or clear", async () => {
  const values = new Map([["accord-listening-queue-v1", "legacy"], ["accord-album-pwa-v1", "music"]]);
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v), removeItem: k => values.delete(k) };
  const lock = async (name, action) => { assert.equal(name, TIMED_QUEUE_KEY); return action(); };
  const first = readTimedQueue(storage);
  await saveTimedQueue(storage, ["tidal:5", "qobuz:abc"], first.snapshot, lock);
  const loaded = readTimedQueue(storage);
  assert.deepEqual(loaded.ids, ["tidal:5", "qobuz:abc"]);
  assert.deepEqual(JSON.parse(loaded.snapshot), { version: 1, ids: ["tidal:5", "qobuz:abc"] });
  await assert.rejects(saveTimedQueue(storage, ["tidal:6"], first.snapshot, lock), /cambiata/);
  await assert.rejects(saveTimedQueue(storage, [], first.snapshot, lock), /cambiata/);
  assert.deepEqual(readTimedQueue(storage), loaded);
  await saveTimedQueue(storage, [], loaded.snapshot, lock);
  assert.deepEqual(readTimedQueue(storage).ids, []);
  assert.deepEqual([...values], [["accord-listening-queue-v1", "legacy"], ["accord-album-pwa-v1", "music"]]);
});
test("local queue refuses malformed data, duplicate IDs, missing lock and quota failure", async () => {
  let raw = "{";
  const storage = { getItem: () => raw, setItem: () => { throw Error("quota"); }, removeItem: () => { throw Error("quota"); } };
  const lock = async (_name, action) => action();
  assert.throws(() => readTimedQueue(storage), /non leggibile/);
  await assert.rejects(saveTimedQueue(storage, ["tidal:8"], raw, lock), /non leggibile/);
  raw = JSON.stringify({ version: 1, ids: ["tidal:8"] });
  const expected = raw;
  await assert.rejects(saveTimedQueue(storage, ["tidal:8", "tidal:8"], raw, lock), /non leggibile/);
  await assert.rejects(saveTimedQueue(storage, ["tidal:7"], raw, null), /non disponibile/);
  await assert.rejects(saveTimedQueue(storage, ["tidal:7"], raw, lock), /non riuscito/);
  assert.equal(raw, expected);
});
