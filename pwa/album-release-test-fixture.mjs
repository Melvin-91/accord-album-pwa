import assert from "node:assert/strict";

/** Validate the literal local URL that the active shell will actually request. */
export function assertAlbumEntryCached(html, sw) {
  const sources = [...html.matchAll(/<script\b(?=[^>]*\btype="module")[^>]*\bsrc="(\.\/collection-app\.mjs\?v=\d+)"[^>]*>\s*<\/script>/g)];
  assert.equal(sources.length, 1, "Expected exactly one versioned Album entry in the active HTML");
  const url = sources[0][1];
  assertPrecacheEntry(sw, url);
  return url;
}

/** Check the declared precache list, not comments, executable code or URL prefixes. */
export function assertPrecacheEntry(sw, url) {
  const list = sw.match(/^const FILES = \[\s*([\s\S]*?)^\];/m);
  assert.ok(list, "Missing Album precache list");
  assert.ok(list[1].split("\n").some(line => line.trim() === JSON.stringify(url) + ","),
    `Album precache missing exact URL: ${url}`);
}

export function assertAlbumImportCached(app, sw, module) {
  const imports = [...app.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*)["'](\.\/[^"']+)["']/g)].map(match => match[1]);
  const urls = imports.filter(url => url.split("?")[0] === `./${module}` && /\?v=\d+$/.test(url));
  assert.equal(urls.length, 1, `Expected exactly one versioned Album import: ${module}`);
  assertPrecacheEntry(sw, urls[0]);
}
