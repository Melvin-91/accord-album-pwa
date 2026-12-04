import test from "node:test";
import assert from "node:assert/strict";
import { assertAlbumEntryCached, assertAlbumImportCached } from "./album-release-test-fixture.mjs";

const shell = url => `<script type="module" src="${url}"></script>`;
const worker = (...urls) => `const FILES = [\n${urls.map(url => JSON.stringify(url) + ",").join("\n")}\n];`;
const entry = n => `./collection-app.mjs?v=${n}`;
test("release cache guard accepts matching bumps but rejects stale URLs, prefixes and duplicates", () => {
  for (const v of [3, 83, 84, 100]) assert.equal(assertAlbumEntryCached(shell(entry(v)), worker(entry(v))), entry(v));
  assert.throws(() => assertAlbumEntryCached(shell(entry(84)), worker(entry(83))), /exact URL/);
  assert.throws(() => assertAlbumEntryCached(shell(entry(84)), worker(entry(840))), /exact URL/);
  assert.throws(() => assertAlbumEntryCached(shell(entry(84)), worker(entry(83)) + `\n// "${entry(84)}",`), /exact URL/);
  assert.throws(() => assertAlbumEntryCached(shell(entry(84)) + shell(entry(83)), worker(entry(84))), /exactly one/);
});
test("release cache guard uses the active module version even with a legacy copy cached", () => {
  const app = 'import { collectionRows } from "./collection-qol.mjs?v=8";';
  assert.doesNotThrow(() => assertAlbumImportCached(app, worker("./collection-qol.mjs?v=4", "./collection-qol.mjs?v=8"), "collection-qol.mjs"));
  assert.throws(() => assertAlbumImportCached(app, worker("./collection-qol.mjs?v=4"), "collection-qol.mjs"), /exact URL/);
  const lazy = 'await import("./collection-services.mjs?v=22");';
  assert.doesNotThrow(() => assertAlbumImportCached(lazy, worker("./collection-services.mjs?v=22"), "collection-services.mjs"));
  assert.throws(() => assertAlbumImportCached(lazy, worker("./collection-services.mjs?v=21"), "collection-services.mjs"), /exact URL/);
});
