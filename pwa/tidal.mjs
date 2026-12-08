// Only the THIRD_PARTY operations in the official TIDAL OpenAPI are exposed.
import { nativeMusicLink, musicLinkTarget, webMusicLink } from "./music-app-links.mjs?v=5";
import { abortable, createServiceRequests } from "./service-requests.mjs?v=4";
export const TIDAL_API = "https://openapi.tidal.com/v2/";
export const TIDAL_SCOPES = "user.read search.read collection.read collection.write playlists.read playlists.write recommendations.read";

export function musicAlbumLink(album, service, options) {
  if (!["spotify", "tidal", "qobuz"].includes(service)) throw new Error("Servizio musicale non valido.");
  if (service === "qobuz") return /^qobuz:[A-Za-z0-9]{1,120}$/.test(album.id)
    && album.url === `https://play.qobuz.com/album/${album.id.slice(6)}`
    ? (musicLinkTarget(options?.storage) === "web" ? webMusicLink(album.url) : nativeMusicLink(album.url, options)) : null;
  const query = encodeURIComponent(`${album.artist} ${album.name}`.trim());
  if (service === "tidal") return /^tidal:[1-9][0-9]*$/.test(album.id)
    ? `tidal://album/${tidalAlbumId(album.id)}` : null;
  return /^[A-Za-z0-9]+$/.test(album.id) ? `spotify:album:${album.id}` : `spotify:search:${query}`;
}
const COOLDOWN = "accord-tidal-cooldown-until-v1";
const PENDING = "accord-tidal-pkce-v1";
const TOKEN = "accord-tidal-token-v1";
export function createMusicServiceGate(storage) {
  const saved = storage.getItem("accord-music-service-v1");
  let service = ["spotify", "tidal", "qobuz"].includes(saved) ? saved : "spotify", epoch = 0;
  return {
    get service() { return service; },
    get epoch() { return epoch; },
    select(value) {
      if (!["spotify", "tidal", "qobuz"].includes(value)) throw new Error("Servizio musicale non valido.");
      if (value !== service) { service = value; epoch += 1; }
      storage.setItem("accord-music-service-v1", value);
    },
    assert(value, expectedEpoch = epoch) {
      if (service !== value || expectedEpoch !== epoch) throw new Error("Servizio musicale cambiato: operazione scartata.");
    },
  };
}
const PUBLIC_PATHS = [
  [/^(albums|tracks)$/, ["GET"]],
  [/^(albums|artists|tracks)\/[1-9][0-9]*$/, ["GET"]],
  [/^artworks\/[A-Za-z0-9][A-Za-z0-9-]{0,95}$/, ["GET"]],
  [/^albums\/[1-9][0-9]*\/relationships\/(artists|coverArt|items|similarAlbums)$/, ["GET"]],
  [/^artists\/[1-9][0-9]*\/relationships\/(albums|similarArtists)$/, ["GET"]],
  [/^tracks\/[1-9][0-9]*\/relationships\/(albums|artists|similarTracks)$/, ["GET"]],
  [/^users\/me$/, ["GET"]],
  [/^searchResults(?:\/[^/]+\/relationships\/(albums|artists|tracks|playlists))?$/, ["GET"]],
  [/^userCollectionAlbums\/me$/, ["GET"]],
  [/^userCollectionAlbums\/me\/relationships\/items$/, ["GET", "POST", "DELETE"]],
  [/^userCollectionPlaylists\/me\/relationships\/items$/, ["GET"]],
  [/^playlists$/, ["GET", "POST"]],
  [/^playlists\/[A-Za-z0-9-]+$/, ["GET", "PATCH", "DELETE"]],
  [/^playlists\/[A-Za-z0-9-]+\/relationships\/items$/, ["GET", "POST", "PATCH", "DELETE"]],
  [/^user(Daily|Discovery|NewRelease)Mixes\/me(?:\/relationships\/items)?$/, ["GET"]],
];

export function tidalApiUrl(path, method = "GET") {
  const url = new URL(path, TIDAL_API);
  const resource = url.pathname.slice("/v2/".length);
  if (url.origin !== new URL(TIDAL_API).origin || !url.pathname.startsWith("/v2/")
      || url.username || url.password || url.hash
      || !PUBLIC_PATHS.some(([pattern, methods]) => pattern.test(resource) && methods.includes(method))) {
    throw new Error("Operazione TIDAL non supportata dall’API pubblica.");
  }
  return url;
}

export function tidalAlbumId(value) {
  const text = String(value || "").trim();
  if (/^(?:tidal:)?[1-9][0-9]*$/.test(text)) return text.replace(/^tidal:/, "");
  const url = new URL(text);
  const match = url.pathname.match(/^\/(?:browse\/)?album\/([1-9][0-9]*)(?:\/u)?\/?$/);
  if (url.protocol !== "https:" || !["tidal.com", "www.tidal.com", "listen.tidal.com"].includes(url.host)
      || url.username || url.password || !match) throw new Error("Link album TIDAL non valido.");
  return match[1];
}

export function tidalPlaylistId(value) {
  const text = String(value || "").trim();
  if (/^[A-Za-z0-9-]+$/.test(text)) return text;
  let url;
  try { url = new URL(text); }
  catch { throw new Error("Inserisci un ID o link playlist TIDAL valido."); }
  const match = url.pathname.match(/^\/(?:browse\/)?playlist\/([A-Za-z0-9-]+)\/?$/);
  if (url.protocol !== "https:" || !["tidal.com", "www.tidal.com"].includes(url.host)
      || url.username || url.password || !match) throw new Error("Link playlist TIDAL non valido.");
  return match[1];
}

export function tidalAlbumStreamable(resource, resources, country) {
  const refs = resource.relationships?.usageRules?.data;
  for (const ref of Array.isArray(refs) ? refs : refs ? [refs] : []) {
    const rules = resources.find(item => item.type === ref.type && item.id === ref.id)?.attributes;
    if (rules?.countryCode !== country) continue;
    if (!Array.isArray(rules.subscription) || !Array.isArray(rules.free)) return null;
    if (rules.validFrom) {
      const start = Date.parse(rules.validFrom);
      if (!Number.isFinite(start)) return null;
      if (start > Date.now()) return false;
    }
    return rules.subscription.includes("STREAM") || rules.free.includes("STREAM");
  }
  return null;
}

export function createTidalTransport({
  fetch: request = (...args) => globalThis.fetch(...args), storage, writeStorage = storage,
  now = () => Date.now(), active = () => true, lock = (_name, run) => run(),
  sleep, jitter, revision = () => 0,
} = {}) {
  const cache = new Map(), pending = new Map(), writes = new Set();
  const requests = createServiceRequests({ service: "tidal", storage, now, sleep, jitter, lock });
  function guard() {
    if (!active()) throw new Error("TIDAL non è il servizio selezionato.");
    const remaining = Number(storage?.getItem(COOLDOWN) || 0) - now();
    if (remaining > 0) throw new Error(`TIDAL: attendi ${Math.ceil(remaining / 1000)} secondi (Retry-After).`);
  }
  async function response(url, options, beforeSend) {
    const currentRevision = revision();
    return requests.send(async () => {
      options.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(30_000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      return abortable(request(url, { ...options, signal, redirect: "error", credentials: "omit",
        referrerPolicy: "no-referrer", cache: "no-store" }), signal);
    }, { read: options.method === "GET", signal: options.signal, beforeSend,
      check: () => {
        if (!active() || revision() !== currentRevision) throw new Error("Servizio cambiato: risposta TIDAL scartata.");
      } });
  }
  async function requestJson(path, token, { method = "GET", body, signal, beforeRead } = {}) {
    const url = tidalApiUrl(path, method).href;
    guard();
    const key = `${token}|${url}`;
    if (method === "GET" && pending.has(key)) return abortable(pending.get(key), signal);
    const task = async () => {
      const entry = cache.get(key);
      if (method === "GET" && entry && entry.until > now()) return structuredClone(entry.data);
      const headers = { Accept: "application/vnd.api+json", Authorization: `Bearer ${token}` };
      if (body !== undefined) headers["Content-Type"] = "application/vnd.api+json";
      if (method === "GET" && entry?.etag) headers["If-None-Match"] = entry.etag;
      const fingerprint = method === "GET" ? "" : base64url(new Uint8Array(await globalThis.crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(`${method}|${url}|${JSON.stringify(body)}`))));
      const writeKey = `accord-tidal-write-v1:${fingerprint}`;
      const lastWriteKey = `accord-tidal-last-write-v1:${url}`;
      if (method !== "GET") {
        if (writes.has(fingerprint) || writeStorage?.getItem(writeKey)
            || writeStorage?.getItem(lastWriteKey) === fingerprint) {
          throw new Error("Scrittura già inviata o dall’esito incerto: verifica prima lo stato remoto. Nessun nuovo invio.");
        }
        writes.add(fingerprint);
      }
      let result;
      try {
        result = await response(url, { method, headers, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
          method === "GET" ? beforeRead : () => {
            if (writeStorage?.getItem(writeKey) || writeStorage?.getItem(lastWriteKey) === fingerprint) {
              throw new Error("Scrittura TIDAL già inviata da un’altra operazione: verifica lo stato remoto.");
            }
            writeStorage?.setItem(writeKey, "pending");
          });
      } catch (error) {
        if (method !== "GET") {
          writeStorage?.setItem(writeKey, "uncertain");
          throw new Error(`Esito TIDAL incerto: verifica lo stato remoto; non ripetere la scrittura. ${error.message}`);
        }
        throw error;
      }
      if (method !== "GET") {
        cache.clear();
        if (result.ok) {
          writes.delete(fingerprint);
          writeStorage?.removeItem(writeKey);
          writeStorage?.setItem(lastWriteKey, fingerprint);
        } else if (result.status < 500) {
          writes.delete(fingerprint);
          writeStorage?.removeItem(writeKey);
        }
        else writeStorage?.setItem(writeKey, "uncertain");
      }
      if (!result.ok && result.status !== 304) {
        const suffix = method !== "GET" && result.status >= 500 ? " Esito incerto: non ripetere la scrittura." : "";
        const error=new Error(`TIDAL HTTP ${result.status}.${result.status === 429 ? " Cooldown Retry-After condiviso attivo." : ""}${suffix}`);
        const target=new URL(url);
        if(method==="GET"&&target.pathname==="/v2/albums"&&/^[1-9][0-9]{0,31}$/.test(target.searchParams.get("filter[id]")??"")){
          Object.assign(error,{scope:"linked-album",status:result.status});
        } else if(method==="GET"&&target.pathname.startsWith("/v2/artworks/")){
          Object.assign(error,{scope:"linked-artwork",status:result.status});
        } else if(method==="GET"&&target.pathname==="/v2/users/me"){
          Object.assign(error,{scope:"catalog-profile",status:result.status});
        }
        throw error;
      }
      if (result.status === 204) return {};
      if (result.status === 304 && !entry) throw new Error("TIDAL: risposta 304 senza cache.");
      const data = result.status === 304 ? entry.data : await abortable(result.json(), signal);
      signal?.throwIfAborted();
      if (method === "GET") {
        const policy = result.headers.get("Cache-Control") || entry?.policy || "";
        const maxAge = /(?:^|,)\s*max-age="?(\d+)"?/i.exec(policy);
        const date = Date.parse(result.headers.get("Date") || "");
        const age = Math.max(0, Number(result.headers.get("Age") || 0) * 1000,
          Number.isFinite(date) ? now() - date : 0);
        if (!/\bno-store\b/i.test(policy)) cache.set(key, {
          data, policy, etag: result.headers.get("ETag") || entry?.etag,
          until: now() + (/\bno-cache\b/i.test(policy) ? 0 : Math.max(0, Number(maxAge?.[1] || 0) * 1000 - age)),
        });
        else cache.delete(key);
        while (cache.size > 256) cache.delete(cache.keys().next().value);
      }
      return structuredClone(data);
    };
    if (method !== "GET") return task();
    const promise = task().finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }
  return {
    ready: () => { guard(); requests.ready(); },
    request: requestJson,
    async resolveAlbumLink(value, token, { countryCode, signal } = {}) {
      if (!/^[A-Z]{2}$/.test(countryCode || "")) throw new Error("Paese dell'account TIDAL non verificato.");
      const identifier = tidalAlbumId(value);
      const params = new URLSearchParams({ "filter[id]": identifier, countryCode, include: "artists,usageRules" });
      const page = await this.pages(`albums?${params}`, token, { signal });
      if (!page.complete) throw new Error("Verifica TIDAL incompleta: nessun link aperto.");
      const resources = tidalResources(page.documents);
      const original = tidalAlbumRecords(page.documents).find(album => album.id === `tidal:${identifier}`);
      const resource = resources.find(item => item.type === "albums" && item.id === identifier);
      if (!original || !resource) throw new Error("Album TIDAL non trovato: cerca dal nome dell'artista.");
      const streamable = tidalAlbumStreamable(resource, resources, countryCode);
      if (streamable === null) throw new Error("TIDAL non comunica i diritti di streaming per questo paese. Nessun link aperto.");
      if (streamable) return { album: original, original, country: countryCode };
      const path = await this.searchPath(`${original.artist} ${original.name}`, "albums", token, {
        countryCode, include: "albums.artists,albums.usageRules", signal,
      });
      const matches = await this.pages(path, token, { signal });
      if (!matches.complete) throw new Error("Ricerca delle edizioni TIDAL incompleta: nessun link aperto.");
      const included = tidalResources(matches.documents);
      const normalize = value => value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
      const candidates = tidalAlbumRecords(matches.documents).filter(album =>
        normalize(album.artist) === normalize(original.artist) && normalize(album.name) === normalize(original.name)
        && album.year === original.year
        && normalize(included.find(item => item.type === "albums" && item.id === album.id.slice(6))?.attributes?.version || "")
          === normalize(resource.attributes?.version || "")
        && tidalAlbumStreamable(
          included.find(item => item.type === "albums" && item.id === album.id.slice(6)), included, countryCode) === true);
      if (candidates.length !== 1) throw new Error(`Edizione non riproducibile in ${countryCode}. `
        + "Scegli l'edizione nel catalogo: corrispondenza assente o ambigua.");
      return { album: candidates[0], original, country: countryCode };
    },
    async searchPath(query, kind, token, { countryCode, include, signal } = {}) {
      if (typeof query !== "string" || !query.trim() || query.length > 256
          || !["albums", "artists", "tracks", "playlists"].includes(kind)) {
        throw new Error("Ricerca TIDAL non valida.");
      }
      const params = new URLSearchParams({ "filter[query]": query.trim() });
      if (countryCode) params.set("countryCode", countryCode);
      if (include) params.set("include", include);
      const document = await requestJson(`searchResults?${params}`, token, { signal });
      if (!Array.isArray(document.data) || document.data.length !== 1
          || document.data[0]?.type !== "searchResults"
          || typeof document.data[0].id !== "string" || !document.data[0].id) {
        throw new Error("Risultati di ricerca TIDAL non validi: identificatore della ricerca assente.");
      }
      params.delete("filter[query]");
      return `searchResults/${encodeURIComponent(document.data[0].id)}/relationships/${kind}?${params}`;
    },
    async token(parameters, { signal } = {}) {
      const result = await response("https://auth.tidal.com/v1/oauth2/token", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(parameters), signal,
      });
      if (!result.ok) throw new Error(`Autorizzazione TIDAL HTTP ${result.status}.`);
      return abortable(result.json(), signal);
    },
    clear() { cache.clear(); },
    async pages(path, token, { maxPages = 5, maxItems = 250, onPage, signal } = {}) {
      const documents = [], seen = new Set();
      let next = tidalApiUrl(path).href, complete = true, count = 0, pageCount = 0;
      const pathname = new URL(next).pathname;
      while (next) {
        const url = tidalApiUrl(next);
        if (url.pathname !== pathname || seen.has(url.href)) throw new Error("Paginazione TIDAL non sicura o ciclica.");
        seen.add(url.href);
        signal?.throwIfAborted();
        const document = await requestJson(url.href, token, { signal });
        const size = Array.isArray(document.data) ? document.data.length : document.data ? 1 : 0;
        pageCount += 1;
        if (onPage) await onPage(document);
        else documents.push(document);
        count += size;
        const link = document.links?.next;
        next = typeof link === "string" ? link : link?.href;
        if (next) {
          const candidate = new URL(next, url);
          if (candidate.origin === url.origin && !candidate.username && !candidate.password && !candidate.hash
              && candidate.pathname === pathname.slice("/v2".length)) candidate.pathname = pathname;
          next = candidate.href;
        }
        if (next && (pageCount >= maxPages || count >= maxItems)) { complete = false; break; }
      }
      return { documents, complete, count };
    },
    async playlistAlbums(value, token, { countryCode = "IT", progress = () => {} } = {}) {
      const albums = new Map(), artwork = new Map();
      const params = new URLSearchParams({ countryCode, include: "items.albums.artists,items.albums.coverArt" });
      let unavailable = 0, count = 0;
      try {
        await this.pages(`playlists/${tidalPlaylistId(value)}/relationships/items?${params}`, token, {
          maxPages: Infinity, maxItems: Infinity,
          onPage: async (document) => {
            if (!Array.isArray(document.data)) throw new Error("Pagina playlist TIDAL non valida.");
            const documents = [document];
            let index = new Map(tidalResources(documents).map((item) => [`${item.type}:${item.id}`, item]));
            const tracks = document.data.filter((item) => item.type === "tracks");
            unavailable += document.data.length - tracks.length;
            const hydrate = async (ids, type, include) => {
              for (let start = 0; start < ids.length; start += 20) {
                const query = new URLSearchParams({ countryCode, "filter[id]": ids.slice(start, start + 20).join(","), include });
                const page = await this.pages(`${type}?${query}`, token);
                if (!page.complete) throw new Error("Metadati TIDAL incompleti.");
                documents.push(...page.documents);
              }
              index = new Map(tidalResources(documents).map((item) => [`${item.type}:${item.id}`, item]));
            };
            const missingTracks = [...new Set(tracks.filter((item) => !index.get(`tracks:${item.id}`)?.relationships?.albums?.data)
              .map((item) => tidalAlbumId(item.id)))];
            await hydrate(missingTracks, "tracks", "albums.artists,albums.coverArt");
            const ids = new Set();
            for (const track of tracks) {
              const refs = index.get(`tracks:${track.id}`)?.relationships?.albums?.data;
              if (!Array.isArray(refs) || !refs.length) { unavailable += 1; continue; }
              for (const ref of refs) {
                if (ref.type !== "albums") throw new Error("Riferimento album TIDAL non valido.");
                ids.add(`tidal:${tidalAlbumId(ref.id)}`);
              }
            }
            let records = new Map(tidalAlbumRecords(documents).map((album) => [album.id, album]));
            const missingAlbums = [...ids].filter((id) => !albums.has(id) && !records.has(id)).map((id) => id.slice(6));
            await hydrate(missingAlbums, "albums", "artists,coverArt");
            records = new Map(tidalAlbumRecords(documents).map((album) => [album.id, album]));
            const covers = tidalAlbumArtwork(documents);
            for (const id of ids) {
              if (records.has(id)) albums.set(id, records.get(id));
              else if (!albums.has(id)) unavailable += 1;
              if (covers.has(id)) artwork.set(id, covers.get(id));
            }
            count += document.data.length;
            progress(count, albums.size);
          },
        });
        if (unavailable) throw new Error(`${unavailable} elementi non hanno un album disponibile.`);
      } catch (error) {
        error.partialResults = [...albums.values()];
        error.artwork = artwork;
        throw error;
      }
      return { albums: [...albums.values()], artwork };
    },
  };
}

const base64url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function createTidalAuth({ session, transport, crypto = globalThis.crypto, now = () => Date.now(),
  scopes = TIDAL_SCOPES, revision: sharedRevision = () => 0 }) {
  let refreshing = null;
  let revision = 0;
  function savedSession() {
    const saved = JSON.parse(session.getItem(TOKEN) || "null");
    if (saved && (typeof saved.clientId !== "string" || !saved.clientId.trim()
        || typeof saved.access_token !== "string" || !saved.access_token
        || !Number.isFinite(saved.expires))) throw new Error("Sessione TIDAL non valida: ricollega l'account.");
    return saved;
  }
  function store(value, clientId, expectedRevision, expectedSharedRevision) {
    if (expectedRevision !== revision || expectedSharedRevision !== sharedRevision()) {
      throw new Error("Accesso TIDAL cambiato durante l'autorizzazione.");
    }
    if (typeof value.access_token !== "string" || !value.access_token
        || !Number.isFinite(value.expires_in) || value.expires_in <= 0) throw new Error("Token TIDAL non valido.");
    session.setItem(TOKEN, JSON.stringify({ ...value, clientId, expires: now() + value.expires_in * 1000 }));
    transport.clear();
    return value.access_token;
  }
  return {
    clientId() { return savedSession()?.clientId.trim() || ""; },
    coverRenewableToken(clientId) {
      const saved=savedSession();
      return saved?.refresh_token && saved.clientId.trim()===String(clientId).trim() ? saved.access_token : null;
    },
    status(clientId) {
      const saved = savedSession();
      const matches = !!saved && saved.clientId.trim() === String(clientId).trim();
      const expired = !!saved && saved.expires <= now() + 60_000;
      return { connected: matches && (!expired || !!saved.refresh_token), expired, matches };
    },
    async authorize(clientId, pageUrl) {
      if (typeof clientId !== "string") throw new Error("Configura il Client ID TIDAL.");
      clientId = String(clientId).trim();
      if (!clientId) throw new Error("Configura il Client ID TIDAL.");
      const redirect = new URL(pageUrl);
      redirect.search = ""; redirect.hash = "";
      if (redirect.protocol !== "https:" && !(redirect.protocol === "http:"
          && ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname))) throw new Error("OAuth TIDAL richiede HTTPS o localhost.");
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
      const state = `tidal.${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      session.setItem(PENDING, JSON.stringify({ state, verifier, redirect: redirect.href, clientId, at: now() }));
      const url = new URL("https://login.tidal.com/authorize");
      url.search = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect.href,
        code_challenge_method: "S256", code_challenge: challenge, scope: scopes, state });
      return url.href;
    },
    async finish(pageUrl, configuredClientId = null) {
      const url = new URL(pageUrl), state = url.searchParams.get("state") || "";
      if (!state.startsWith("tidal.")) return false;
      const saved = JSON.parse(session.getItem(PENDING) || "null");
      session.removeItem(PENDING);
      const clean = new URL(url); clean.search = ""; clean.hash = "";
      if (!saved || saved.state !== state || saved.redirect !== clean.href
          || !Number.isFinite(saved.at) || typeof saved.verifier !== "string" || !saved.verifier
          || typeof saved.clientId !== "string" || !saved.clientId.trim()
          || configuredClientId !== null && saved.clientId.trim() !== configuredClientId.trim()
          || now() - saved.at > 10 * 60_000 || now() < saved.at) throw new Error("Vérifica state OAuth TIDAL non riuscita.");
      if (url.searchParams.has("error")) throw new Error("Autorizzazione TIDAL annullata; nessuna operazione eseguita.");
      const code = url.searchParams.get("code");
      if (!code) throw new Error("Codice OAuth TIDAL mancante.");
      const expectedRevision = revision, expectedSharedRevision = sharedRevision();
      store(await transport.token({ grant_type: "authorization_code", client_id: saved.clientId,
        redirect_uri: saved.redirect, code_verifier: saved.verifier, code }), saved.clientId, expectedRevision, expectedSharedRevision);
      return true;
    },
    async access(clientId, { signal, allowRefresh = true, refreshTransport = transport, rejectedToken } = {}) {
      signal?.throwIfAborted();
      clientId = String(clientId).trim();
      const saved = savedSession();
      if (!saved) throw new Error("Accesso TIDAL non attivo: premi Collega TIDAL nelle impostazioni.");
      if (saved.clientId.trim() !== clientId) throw new Error("Client ID cambiato: salva e ricollega TIDAL.");
      if (saved.access_token !== rejectedToken && saved.expires > now() + 60_000) return saved.access_token;
      if (!saved.refresh_token) throw new Error("Sessione TIDAL scaduta: ricollega l’account.");
      if (!allowRefresh) throw new Error("Sessione TIDAL da rinnovare nella normale app prima del collaudo.");
      if (!refreshing) {
        const expectedRevision = revision, expectedSharedRevision = sharedRevision();
        refreshing = refreshTransport.token({ grant_type: "refresh_token", client_id: clientId,
          refresh_token: saved.refresh_token }, { signal }).then((value) => {
            signal?.throwIfAborted();
            return store({ ...saved, ...value }, clientId, expectedRevision, expectedSharedRevision);
          })
          .finally(() => { refreshing = null; });
      }
      return abortable(refreshing, signal);
    },
    disconnect() { revision += 1; session.removeItem(TOKEN); session.removeItem(PENDING); transport.clear(); },
  };
}

export function tidalResources(documents) {
  const resources = new Map();
  for (const document of documents) for (const item of [
    ...(Array.isArray(document.data) ? document.data : document.data ? [document.data] : []),
    ...(document.included || []),
  ]) {
    const key = `${item.type}:${item.id}`;
    const previous = resources.get(key);
    resources.set(key, { ...previous, ...item,
      attributes: { ...previous?.attributes, ...item.attributes },
      relationships: { ...previous?.relationships, ...item.relationships } });
  }
  return [...resources.values()];
}

export function tidalAlbumRecords(documents) {
  const resources = tidalResources(documents);
  const index = new Map(resources.map((resource) => [`${resource.type}:${resource.id}`, resource]));
  return resources.filter((resource) => resource.type === "albums" && /^[1-9][0-9]*$/.test(resource.id)
    && resource.attributes?.title).map((album) => {
    const refs = album.relationships?.artists?.data || [];
    const artist = refs.map((ref) => index.get(`artists:${ref.id}`)?.attributes?.name).filter(Boolean).join(", ");
    if (!artist) return null;
    const title = album.attributes.title, version = typeof album.attributes.version === "string" ? album.attributes.version.trim() : "";
    const lowerTitle = String(title).trim().toLowerCase(), lowerVersion = version.toLowerCase();
    const namedVersion = lowerTitle.endsWith(`(${lowerVersion})`) || lowerTitle.endsWith(`- ${lowerVersion}`);
    const name = version && !namedVersion ? `${title} (${version})` : title;
    return { id: `tidal:${album.id}`, name, artist,
      url: `https://tidal.com/browse/album/${album.id}`, year: String(album.attributes.releaseDate || "").slice(0, 4),
      status: "queued", rating: null, genres: [], primary_genre: "", collections: [], tags: [], cover_sha256: null };
  }).filter(Boolean);
}

export function tidalAlbumArtwork(documents, { preview = false } = {}) {
  const resources = tidalResources(documents), artwork = new Map(), index = new Map(
    resources.map((resource) => [`${resource.type}:${resource.id}`, resource]));
  for (const album of resources.filter((resource) => resource.type === "albums")) {
    const data = album.relationships?.coverArt?.data;
    if (preview) {
      // Only a declared preview variant of this exact album, never invent a
      // larger path. The browser will label the measured, not declared, size.
      const variants = (Array.isArray(data) ? data : data ? [data] : [])
        .filter(ref=>ref?.type === "artworks").flatMap(ref=>{
          const files=index.get(`artworks:${ref.id}`)?.attributes?.files;
          return Array.isArray(files) ? files.slice(0,20) : [];
        }).flatMap(file=>{
          const {width,height}=file?.meta??{};
          if (![width,height].every(x=>Number.isSafeInteger(x)&&x>=400&&x<=2000)) return [];
          let url;
          try { url=new URL(file.href); } catch { return []; }
          return url.origin==="https://resources.tidal.com" && !url.username && !url.password &&
            !url.search && !url.hash && url.pathname.startsWith("/images/")
            ? [{url:url.href,side:Math.min(width,height)}] : [];
        }).sort((a,b)=>b.side-a.side);
      if (variants.length) artwork.set(`tidal:${album.id}`, variants[0].url);
      continue;
    }
    for (const ref of Array.isArray(data) ? data : data ? [data] : []) {
      const files = index.get(`${ref.type}:${ref.id}`)?.attributes?.files || [];
      for (const file of [...files].sort((a, b) => Math.abs((a.meta?.width || 320) - 320) - Math.abs((b.meta?.width || 320) - 320))) {
        let url;
        try { url = new URL(file.href); } catch { continue; }
        if (url.protocol === "https:" && url.host === "resources.tidal.com" && !url.username && !url.password) {
          artwork.set(`tidal:${album.id}`, url.href); break;
        }
      }
      if (artwork.has(`tidal:${album.id}`)) break;
    }
  }
  return artwork;
}
