// Persistence: small JSON in localStorage, audio blobs and caches in IndexedDB.
import { bus, uid } from './util.js';

const PREFIX = 'drift.';

export const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem(PREFIX + key);
      else localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (e) {
      console.warn('storage full?', e);
    }
  },
};

export const settings = Object.assign(
  { audiusKey: '', jamendoId: '', autoplay: true },
  store.get('settings', {})
);
export function saveSettings(patch) {
  Object.assign(settings, patch);
  store.set('settings', settings);
  bus.emit('settings');
}

// ---------- IndexedDB ----------
let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('drift', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const name of ['files', 'art', 'kv']) if (!d.objectStoreNames.contains(name)) d.createObjectStore(name);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

export const idb = {
  async get(storeName, key) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const r = d.transaction(storeName).objectStore(storeName).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  async set(storeName, key, value) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async del(storeName, key) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async clear(storeName) {
    const d = await db();
    return new Promise((resolve) => {
      const tx = d.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
    });
  },
};

// ---------- Library ----------

/** Everything the user owns: likes, playlists, history, imported files. */
export const library = {
  likes: store.get('likes', []),
  playlists: store.get('playlists', []),
  history: store.get('history', []),
  localFiles: store.get('localFiles', []),
  daily: store.get('daily', null),
  likedIds: new Set(),
  localArtUrls: new Map(),

  init() {
    this.likedIds = new Set(this.likes.map((t) => t.id));
  },

  // ---- likes ----
  isLiked(t) { return this.likedIds.has(t.id); },

  setLikedLocally(t, liked) {
    if (liked) {
      if (this.likedIds.has(t.id)) return;
      this.likes = [t, ...this.likes];
    } else {
      this.likes = this.likes.filter((x) => x.id !== t.id);
    }
    this.likedIds = new Set(this.likes.map((x) => x.id));
    store.set('likes', this.likes);
    bus.emit('likes');
  },

  async toggleLike(t) {
    this.setLikedLocally(t, !this.likedIds.has(t.id));
  },

  // ---- playlists ----
  playlist(id) { return this.playlists.find((p) => p.id === id); },

  savePlaylists() {
    store.set('playlists', this.playlists);
    bus.emit('playlists');
  },

  createPlaylist(name, tracks = []) {
    const seen = new Set();
    const p = {
      id: uid(),
      name: (name || '').trim() || 'Мой плейлист',
      tracks: tracks.filter((t) => !seen.has(t.id) && seen.add(t.id)),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.playlists = [p, ...this.playlists];
    this.savePlaylists();
    return p;
  },

  updatePlaylist(id, fn) {
    this.playlists = this.playlists.map((p) => (p.id === id ? { ...fn(p), updatedAt: Date.now() } : p));
    this.savePlaylists();
  },

  renamePlaylist(id, name) {
    if (name && name.trim()) this.updatePlaylist(id, (p) => ({ ...p, name: name.trim() }));
  },

  deletePlaylist(id) {
    this.playlists = this.playlists.filter((p) => p.id !== id);
    this.savePlaylists();
  },

  addToPlaylist(tracks, id) {
    const p = this.playlist(id);
    if (!p) return 0;
    const existing = new Set(p.tracks.map((t) => t.id));
    const fresh = tracks.filter((t) => !existing.has(t.id) && existing.add(t.id));
    this.updatePlaylist(id, (pl) => ({ ...pl, tracks: [...pl.tracks, ...fresh] }));
    return fresh.length;
  },

  removeFromPlaylist(id, index) {
    this.updatePlaylist(id, (p) => ({ ...p, tracks: p.tracks.filter((_, i) => i !== index) }));
  },

  moveInPlaylist(id, from, to) {
    this.updatePlaylist(id, (p) => {
      const list = p.tracks.slice();
      if (from < 0 || to < 0 || from >= list.length || to >= list.length) return p;
      const [item] = list.splice(from, 1);
      list.splice(to, 0, item);
      return { ...p, tracks: list };
    });
  },

  // ---- history ----
  recordPlay(t, listened, duration) {
    if (listened < 1) return;
    this.history.push({ track: t, date: Date.now(), listened, duration: duration > 0 ? duration : t.durationSec });
    if (this.history.length > 1500) this.history = this.history.slice(-1500);
    store.set('history', this.history);
    bus.emit('history');
  },

  clearHistory() {
    this.history = [];
    store.set('history', []);
    bus.emit('history');
  },

  recentTracks(limit = 100) {
    const seen = new Set();
    const out = [];
    for (let i = this.history.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.history[i];
      if (e.listened < 10 || seen.has(e.track.id)) continue;
      seen.add(e.track.id);
      out.push(e.track);
    }
    return out;
  },

  topPlayed(limit) {
    const counts = new Map();
    for (const e of this.history) {
      if (completion(e) <= 0.6) continue;
      const c = counts.get(e.track.id) || { track: e.track, n: 0 };
      c.n++;
      counts.set(e.track.id, c);
    }
    return [...counts.values()].sort((a, b) => b.n - a.n).slice(0, limit).map((c) => c.track);
  },

  recentlyPlayedIds(days) {
    const cutoff = Date.now() - days * 86400000;
    const ids = new Set();
    for (let i = this.history.length - 1; i >= 0 && this.history[i].date > cutoff; i--) ids.add(this.history[i].track.id);
    return ids;
  },

  // ---- daily cache ----
  saveDaily(cache) {
    this.daily = cache;
    store.set('daily', cache);
  },

  // ---- local files (offline) ----
  async loadLocalArt() {
    for (const t of this.localFiles) {
      if (!t.localArt || this.localArtUrls.has(t.localArt)) continue;
      try {
        const blob = await idb.get('art', t.localArt);
        if (blob) this.localArtUrls.set(t.localArt, URL.createObjectURL(blob));
      } catch { /* ignore */ }
    }
  },

  async importFiles(files) {
    const added = [];
    for (const file of files) {
      try {
        const id = uid();
        await idb.set('files', id, file);
        const meta = await readAudioMeta(file);
        let artKey = null;
        if (meta.picture) {
          artKey = 'art-' + id;
          await idb.set('art', artKey, meta.picture);
          this.localArtUrls.set(artKey, URL.createObjectURL(meta.picture));
        }
        const base = file.name.replace(/\.[^.]+$/, '');
        let title = meta.title || base;
        let artist = meta.artist || '';
        if (!artist) {
          const i = base.indexOf(' - ');
          if (i > 0) {
            artist = base.slice(0, i).trim();
            if (!meta.title) title = base.slice(i + 3).trim();
          } else {
            artist = 'Неизвестный исполнитель';
          }
        }
        added.push({ id: 'local:' + id, source: 'local', title, artist, durationSec: meta.duration || 0, tags: [], localKey: id, localArt: artKey, fileSize: file.size });
      } catch (e) {
        console.warn('import failed', file.name, e);
      }
    }
    if (added.length) {
      this.localFiles = [...added, ...this.localFiles];
      store.set('localFiles', this.localFiles);
      bus.emit('local');
    }
    return added.length;
  },

  /** Saves a downloaded catalogue track (Jamendo, download allowed by the artist) for offline play. */
  async saveOffline(t, blob) {
    const id = uid();
    await idb.set('files', id, blob);
    const offline = {
      ...t, id: 'local:' + id, source: 'local', origin: t.id, localKey: id, localArt: null,
      fileSize: blob.size, stream: null, download: null,
    };
    this.localFiles = [offline, ...this.localFiles];
    store.set('localFiles', this.localFiles);
    bus.emit('local');
    return offline;
  },

  isOffline(t) {
    return this.localFiles.some((x) => x.origin === t.id);
  },

  async deleteLocal(t) {
    if (t.localKey) await idb.del('files', t.localKey).catch(() => {});
    if (t.localArt) {
      await idb.del('art', t.localArt).catch(() => {});
      const u = this.localArtUrls.get(t.localArt);
      if (u) URL.revokeObjectURL(u);
      this.localArtUrls.delete(t.localArt);
    }
    this.localFiles = this.localFiles.filter((x) => x.id !== t.id);
    store.set('localFiles', this.localFiles);
    this.playlists = this.playlists.map((p) => ({ ...p, tracks: p.tracks.filter((x) => x.id !== t.id) }));
    this.savePlaylists();
    if (this.likedIds.has(t.id)) this.setLikedLocally(t, false);
    bus.emit('local');
  },

  localBytes() {
    return this.localFiles.reduce((s, t) => s + (t.fileSize || 0), 0);
  },
};
library.init();

export function completion(e) {
  return e.duration > 0 ? Math.min(1, e.listened / e.duration) : 0;
}
export function isSkip(e) {
  return e.listened < 30 && completion(e) < 0.3;
}

// ---------- Audio metadata (ID3v2 for mp3; duration via <audio>) ----------

async function readAudioMeta(file) {
  const meta = { title: '', artist: '', picture: null, duration: 0 };
  try {
    const head = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer());
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) parseId3(head, meta);
  } catch { /* ignore */ }
  meta.duration = await new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    a.src = url;
  });
  return meta;
}

function parseId3(b, meta) {
  const ver = b[3];
  const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
  let p = 10;
  const end = Math.min(b.length, 10 + size);
  const dec = (enc, bytes) => {
    try {
      if (enc === 1 || enc === 2) return new TextDecoder(enc === 2 ? 'utf-16be' : 'utf-16').decode(bytes).replace(/\0/g, '');
      if (enc === 3) return new TextDecoder('utf-8').decode(bytes).replace(/\0/g, '');
      return new TextDecoder('windows-1251').decode(bytes).replace(/\0/g, '');
    } catch { return ''; }
  };
  while (p + 10 < end) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fsize = ver >= 4
      ? ((b[p + 4] & 0x7f) << 21) | ((b[p + 5] & 0x7f) << 14) | ((b[p + 6] & 0x7f) << 7) | (b[p + 7] & 0x7f)
      : (b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7];
    const body = b.subarray(p + 10, Math.min(end, p + 10 + fsize));
    if (id === 'TIT2') meta.title = dec(body[0], body.subarray(1)).trim();
    else if (id === 'TPE1') meta.artist = dec(body[0], body.subarray(1)).trim();
    else if (id === 'APIC' && !meta.picture) {
      const enc = body[0];
      let i = 1;
      let mime = '';
      while (i < body.length && body[i] !== 0) mime += String.fromCharCode(body[i++]);
      i += 2; // null + picture type
      if (enc === 1 || enc === 2) { while (i + 1 < body.length && !(body[i] === 0 && body[i + 1] === 0)) i += 2; i += 2; }
      else { while (i < body.length && body[i] !== 0) i++; i++; }
      if (i < body.length) meta.picture = new Blob([body.slice(i)], { type: mime.includes('/') ? mime : 'image/jpeg' });
    }
    if (fsize <= 0) break;
    p += 10 + fsize;
  }
}
