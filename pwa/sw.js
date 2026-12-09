const CACHE = "accord-album-pwa-v6.6.21";
const FILES = [
  "./",
  "./index.html",
  "./collection.css?v=22",
  "./collection.css?v=34",
  "./physical-collection.css?v=3",
  "./suite.css?v=15",
  "./suite-accessibility.mjs?v=1",
  "./suite-interactions.mjs?v=1",
  "./suite-interactions.mjs?v=2",
  "./physical-collection.mjs?v=2",
  "./physical-collection-ui.mjs?v=4",
  "./unified-library.mjs?v=1",
  "./core.mjs?v=54",
  "./core.mjs?v=51",
  "./collection-app.mjs?v=118",
  "./collection-store.mjs",
  "./album-cover-linked.mjs",
  "./album-cover-linked.mjs?v=2",
  "./album-catalog-priority.mjs?v=1",
  "./album-cover-linked-queue.mjs?v=8",
  "../assets/spotify-full-white.svg",
  "./album-music-backup.mjs?v=1",
  "./album-cover-reference.mjs?v=1",
  "./transfer-queue.mjs?v=5",
  "./favorites-sync.mjs?v=1",
  "./suite-switch.mjs?v=3",
  "./album-qol-v2.mjs?v=5",
  "./album-qol-v2.mjs?v=6",
  "./album-next-listen.mjs?v=3",
  "./album-next-listen.mjs?v=6",
  "./autopilot-listening-seed.mjs?v=1",
  "./music-qol.mjs?v=1",
  "./credential-backup.mjs?v=1",
  "./tidal-preview.mjs?v=2",
  "./collection-qol.mjs?v=4",
  "./collection-qol.mjs?v=7",
  "./collection-qol.mjs?v=10",
  "./command-icons.mjs?v=6",
  "./command-icons.mjs?v=7",
  "./collection-store.mjs?v=25",
  "./collection-store.mjs?v=26",
  "./collection-sync.mjs?v=16",
  "./edition-links-sync.mjs?v=1",
  "./duration-sync.mjs?v=1",
  "./collection-services.mjs?v=22",
  "./collection-services.mjs?v=23",
  "./collection-services.mjs?v=26",
  "./collection-services.mjs?v=27",
  "./collection-services.mjs?v=28",
  "./collection-services.mjs?v=34",
  "./collection-services.mjs?v=36",
  "./edition-comparison.mjs?v=5",
  "./music-suggestion-filters.mjs?v=4",
  "./music-suggestion-recipes.mjs?v=2",
  "./music-completion.mjs?v=7",
  "./music-continuity.mjs?v=13",
  "./music-continuity.mjs?v=14",
  "./ui.mjs?v=25",
  "./tidal.mjs?v=17",
  "./tidal.mjs?v=18",
  "./tidal.mjs?v=19",
  "./tidal.mjs?v=20",
  "./tidal.mjs?v=22",
  "./qobuz.mjs?v=12",
  "./qobuz.mjs?v=13",
  "./service-requests.mjs?v=4",
  "./music-app-links.mjs?v=5",
  "./music-app-links.mjs?v=7",
  "./music-app-links.mjs?v=8",
  "./album-association.mjs?v=20",
  "./music-library-choices.mjs?v=3",
  "./manifest.json?brand=album-658-brand",
  "../assets/malt_metal.ico",
  "../assets/tidal-wide-white-rgb.png",
  "../assets/accord-180.png?brand=album-658-brand",
  "../assets/accord-192.png?brand=album-658-brand",
  "../assets/accord-512.png?brand=album-658-brand",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(
    FILES.map((file) => new Request(new URL(file, self.location.href), { cache: "reload" })),
  )));
});

self.addEventListener("activate", (event) => {
  // Other tabs keep their loaded app until they explicitly confirm a restart.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "accord-activate-update") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (event.data?.type !== "accord-offline-status" || !event.ports?.[0]) return;
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    const ready = (await Promise.all(FILES.map((file) => cache.match(file)))).every(Boolean);
    event.ports[0].postMessage({ cache: CACHE, ready });
  }).catch((error) => event.ports[0].postMessage({ error: error.message })));
});

async function previousAsset(request) {
  for (const key of await caches.keys()) {
    if (!key.startsWith("accord-album-pwa-") || key === CACHE) continue;
    const asset = await (await caches.open(key)).match(request);
    if (asset) return asset;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(async (cache) => {
    const shellNavigation = request.mode === "navigate"
      && [new URL("./", self.location.href).pathname, new URL("./index.html", self.location.href).pathname].includes(url.pathname);
    const cached = await cache.match(request)
      || (request.mode !== "navigate" ? await previousAsset(request) : null)
      || (shellNavigation ? await cache.match("./index.html") : null);
    return cached || fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    });
  }));
});
