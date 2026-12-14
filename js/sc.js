// SoundCloud: OAuth 2.1 + PKCE login with the user's own app keys, and the public API.
import { store, settings } from './store.js';
import { bus } from './util.js';

export class ApiError extends Error {}

const API = 'https://api.soundcloud.com';
const TOKEN = 'https://secure.soundcloud.com/oauth/token';
const CORS_HINT = 'Браузер не смог обратиться к SoundCloud напрямую. Включи прокси в настройках (инструкция в README).';

const proxyBase = () => (settings.proxy || '').trim().replace(/\/+$/, '');

function randomString(n) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => chars[b % chars.length]).join('');
}

async function pkceChallenge(verifier) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ---------- Auth ----------

let refreshing = null;

export const auth = {
  get tokens() { return store.get('tokens'); },
  get configured() { return !!(settings.clientId && settings.clientSecret); },
  get loggedIn() { return !!this.tokens; },

  redirectUri() {
    return location.origin + location.pathname.replace(/index\.html$/, '');
  },

  logout() {
    store.set('tokens', null);
    bus.emit('auth');
  },

  setTokens(t) {
    store.set('tokens', t);
    bus.emit('auth');
  },

  async authorizeUrl() {
    const verifier = randomString(64);
    const state = randomString(24);
    const pending = store.get('pkce', {});
    // keep only recent attempts
    for (const k of Object.keys(pending)) if (Date.now() - pending[k].at > 3600000) delete pending[k];
    pending[state] = { verifier, at: Date.now() };
    store.set('pkce', pending);
    const p = new URLSearchParams({
      client_id: settings.clientId,
      redirect_uri: this.redirectUri(),
      response_type: 'code',
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: 'S256',
      state,
    });
    return 'https://secure.soundcloud.com/authorize?' + p;
  },

  canComplete(state) {
    return this.configured && !!store.get('pkce', {})[state];
  },

  async completeLogin(code, state) {
    const pending = store.get('pkce', {});
    const entry = pending[state];
    if (!entry) throw new ApiError('Этот код входа создан в другом окне или устарел. Нажми «Войти» ещё раз.');
    const t = await tokenRequest({
      grant_type: 'authorization_code',
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      redirect_uri: this.redirectUri(),
      code_verifier: entry.verifier,
      code,
    });
    delete pending[state];
    store.set('pkce', pending);
    this.setTokens(t);
  },

  async validToken() {
    if (!this.configured) throw new ApiError('Не настроены ключи SoundCloud API.');
    const t = this.tokens;
    if (!t) throw new ApiError('Нужно войти в SoundCloud.');
    if (t.expiresAt - Date.now() > 60000) return t.access;
    return this.refresh();
  },

  refresh(force = false) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const cur = this.tokens;
        if (!cur) throw new ApiError('Нужно войти в SoundCloud.');
        if (!force && cur.expiresAt - Date.now() > 60000) return cur.access;
        if (!cur.refresh) { this.logout(); throw new ApiError('Сессия истекла, войди снова.'); }
        try {
          const t = await tokenRequest({
            grant_type: 'refresh_token',
            client_id: settings.clientId,
            client_secret: settings.clientSecret,
            refresh_token: cur.refresh,
          });
          this.setTokens(t);
          return t.access;
        } catch (e) {
          if (e.status === 400 || e.status === 401) { this.logout(); throw new ApiError('Сессия истекла, войди снова.'); }
          throw e;
        }
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  },
};

async function tokenRequest(params) {
  const url = proxyBase() ? proxyBase() + '/token' : TOKEN;
  let r;
  try {
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json; charset=utf-8' },
      body: new URLSearchParams(params),
    });
  } catch {
    throw new ApiError(proxyBase() ? 'Прокси не отвечает. Проверь адрес в настройках.' : CORS_HINT);
  }
  const text = await r.text();
  if (!r.ok) {
    const e = new ApiError(`Ошибка авторизации (${r.status}). ${text.slice(0, 160)}`);
    e.status = r.status;
    throw e;
  }
  const j = JSON.parse(text);
  if (!j.access_token) throw new ApiError('SoundCloud не выдал токен.');
  return {
    access: j.access_token,
    refresh: j.refresh_token || auth.tokens?.refresh || null,
    expiresAt: Date.now() + (j.expires_in || 3600) * 1000,
  };
}

// ---------- Parsing ----------

export function parseTags(raw) {
  if (!raw) return [];
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') {
      quoted = !quoted;
      if (!quoted && cur) { out.push(cur); cur = ''; }
    } else if (ch === ' ' && !quoted) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out.map((t) => t.toLowerCase()).filter((t) => !t.includes(':') && t.length > 1);
}

export function parseUser(o) {
  if (!o || typeof o !== 'object' || typeof o.id !== 'number') return null;
  return {
    id: o.id,
    urn: o.urn || null,
    name: o.username || o.full_name || 'Без имени',
    avatar: o.avatar_url || null,
    permalink: o.permalink_url || null,
    followers: typeof o.followers_count === 'number' ? o.followers_count : null,
    trackCount: typeof o.track_count === 'number' ? o.track_count : null,
    description: o.description || '',
    city: o.city || '',
    get key() { return this.urn || String(this.id); },
  };
}

export function parseTrack(o) {
  if (!o || typeof o !== 'object') return null;
  if (o.kind && o.kind !== 'track') return null;
  if (typeof o.id !== 'number') return null;
  const u = parseUser(o.user);
  return {
    id: 'sc:' + o.id,
    source: 'sc',
    scId: o.id,
    urn: o.urn || null,
    title: o.title || 'Без названия',
    artist: u?.name || 'Неизвестный исполнитель',
    artistId: u?.id ?? null,
    artistUrn: u?.urn || null,
    artworkRaw: o.artwork_url || u?.avatar || null,
    durationSec: (Number(o.duration) || 0) / 1000,
    genre: typeof o.genre === 'string' ? o.genre : null,
    tags: parseTags(typeof o.tag_list === 'string' ? o.tag_list : ''),
    bpm: typeof o.bpm === 'number' ? o.bpm : null,
    playbackCount: typeof o.playback_count === 'number' ? o.playback_count : null,
    likesCount: o.likes_count ?? o.favoritings_count ?? null,
    permalink: o.permalink_url || null,
    access: o.access || null,
  };
}

function parseTrackItem(e) {
  if (!e || typeof e !== 'object') return null;
  if (e.origin && typeof e.origin === 'object') return parseTrack(e.origin);
  if (e.track && typeof e.track === 'object') return parseTrack(e.track);
  return parseTrack(e);
}

function parsePlaylist(o) {
  if (!o || typeof o.id !== 'number') return null;
  const u = parseUser(o.user);
  const art = o.artwork_url || u?.avatar || null;
  return {
    id: o.id,
    key: o.urn || String(o.id),
    name: o.title || 'Плейлист',
    userName: u?.name || '',
    artwork: art ? art.replace('-large.', '-t300x300.') : null,
    trackCount: o.track_count ?? null,
  };
}

function collection(root) {
  if (Array.isArray(root)) return { items: root, next: null };
  if (root && Array.isArray(root.collection)) return { items: root.collection, next: root.next_href || null };
  return { items: [], next: null };
}

// ---------- Track helpers ----------

export const trackKey = (t) => t.urn || (t.scId != null ? String(t.scId) : null);
export const artistKey = (t) => t.artistUrn || (t.artistId != null ? String(t.artistId) : null);
export const isPlayable = (t) => t.source === 'local' || !t.access || t.access === 'playable';
export const tasteKey = (t) => (t.artistId != null ? 'id:' + t.artistId : 'name:' + (t.artist || '').toLowerCase());

export function artworkUrl(t, large = true, localArtUrls) {
  if (t.source === 'local') return t.localArt && localArtUrls ? localArtUrls.get(t.localArt) || null : null;
  if (!t.artworkRaw) return null;
  return t.artworkRaw.replace('-large.', large ? '-t500x500.' : '-t300x300.');
}

// ---------- API ----------

function apiUrl(path, query) {
  let u;
  if (path.startsWith('http')) {
    const abs = new URL(path);
    u = proxyBase() && abs.origin === API ? new URL(proxyBase() + '/api' + abs.pathname + abs.search) : abs;
  } else {
    u = new URL((proxyBase() ? proxyBase() + '/api' : API) + path);
  }
  for (const [k, v] of Object.entries(query || {})) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
  return u;
}

function httpMessage(status) {
  if (status === 404) return 'Не найдено.';
  if (status === 403) return 'Нет доступа к этому контенту.';
  return `Ошибка сервера SoundCloud (${status}).`;
}

export const api = {
  async request(path, { query = {}, method = 'GET', retry = true } = {}) {
    const token = await auth.validToken();
    let r;
    try {
      r = await fetch(apiUrl(path, query), {
        method,
        headers: { Authorization: 'OAuth ' + token, Accept: 'application/json; charset=utf-8' },
      });
    } catch {
      throw new ApiError(proxyBase() ? 'Прокси не отвечает. Проверь адрес в настройках.' : CORS_HINT);
    }
    if (r.status === 401 && retry) {
      await auth.refresh(true);
      return this.request(path, { query, method, retry: false });
    }
    if (r.status === 429) throw new ApiError('SoundCloud временно ограничил запросы. Попробуй позже.');
    if (!r.ok) throw new ApiError(httpMessage(r.status));
    const text = await r.text();
    return text ? JSON.parse(text) : null;
  },

  async trackPage(path, query = {}) {
    const q = path.startsWith('http') ? query : { ...query, linked_partitioning: 'true' };
    const { items, next } = collection(await this.request(path, { query: q }));
    return { tracks: items.map(parseTrackItem).filter(Boolean), next };
  },

  me() { return this.request('/me').then(parseUser); },

  likedTracks() { return this.trackPage('/me/likes/tracks', { limit: '200', access: 'playable,preview' }); },

  async allLikedTracks(max = 1000) {
    let page = await this.likedTracks();
    const all = [...page.tracks];
    while (all.length < max && page.next) {
      page = await this.trackPage(page.next);
      if (!page.tracks.length) break;
      all.push(...page.tracks);
    }
    const seen = new Set();
    return all.filter((t) => !seen.has(t.id) && seen.add(t.id));
  },

  like(t) { const k = trackKey(t); return k ? this.request(`/likes/tracks/${k}`, { method: 'POST' }) : null; },
  unlike(t) { const k = trackKey(t); return k ? this.request(`/likes/tracks/${k}`, { method: 'DELETE' }) : null; },

  feed() { return this.trackPage('/me/feed/tracks', { limit: '50', access: 'playable' }); },

  async myPlaylists() {
    const root = await this.request('/me/playlists', { query: { show_tracks: 'false', linked_partitioning: 'true', limit: '100' } });
    return collection(root).items.map(parsePlaylist).filter(Boolean);
  },

  searchTracks(text, genre = null, limit = 30) {
    const q = { q: text, limit: String(limit), access: 'playable' };
    if (genre) q.genres = genre;
    return this.trackPage('/tracks', q);
  },

  nextTracks(href) { return this.trackPage(href); },

  async searchUsers(text) {
    const root = await this.request('/users', { query: { q: text, limit: '30', linked_partitioning: 'true' } });
    return collection(root).items.map(parseUser).filter(Boolean);
  },

  async searchPlaylists(text) {
    const root = await this.request('/playlists', { query: { q: text, limit: '30', show_tracks: 'false', linked_partitioning: 'true' } });
    return collection(root).items.map(parsePlaylist).filter(Boolean);
  },

  related(t, limit = 40) {
    const k = trackKey(t);
    if (!k) return Promise.resolve({ tracks: [], next: null });
    return this.trackPage(`/tracks/${k}/related`, { limit: String(limit), access: 'playable' });
  },

  user(key) { return this.request(`/users/${key}`).then(parseUser); },
  userTracks(key) { return this.trackPage(`/users/${key}/tracks`, { limit: '50', access: 'playable' }); },
  playlistTracks(key) { return this.trackPage(`/playlists/${key}/tracks`, { limit: '100', access: 'playable' }); },

  /** HLS AAC preferred. Resolves the API redirect to the signed CDN URL the <audio> element can play. */
  async streamUrl(t) {
    const k = trackKey(t);
    if (!k) throw new ApiError('Трек недоступен для воспроизведения.');
    const s = await this.request(`/tracks/${k}/streams`);
    const field = ['hls_aac_160_url', 'hls_aac_96_url', 'http_mp3_128_url', 'hls_mp3_128_url'].find((f) => s && s[f]);
    if (!field) throw new ApiError('Трек недоступен для воспроизведения.');
    const raw = s[field];
    const hls = field.startsWith('hls');
    const token = await auth.validToken();
    if (proxyBase()) {
      const r = await fetch(proxyBase() + '/resolve?url=' + encodeURIComponent(raw), { headers: { Authorization: 'OAuth ' + token } });
      if (!r.ok) throw new ApiError(httpMessage(r.status));
      const j = await r.json();
      return { url: j.url, hls };
    }
    let r;
    try {
      r = await fetch(raw, { headers: { Authorization: 'OAuth ' + token } });
    } catch {
      throw new ApiError(CORS_HINT);
    }
    if (!r.ok) throw new ApiError(httpMessage(r.status));
    const type = (r.headers.get('content-type') || '').toLowerCase();
    if (type.includes('json')) {
      const j = await r.json();
      return { url: j.url || j.location || r.url, hls };
    }
    r.body?.cancel?.().catch(() => {});
    return { url: r.url, hls };
  },
};
