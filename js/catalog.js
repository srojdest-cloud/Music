// Music catalogue: Audius (main, free, no sign-in) + Jamendo (Creative Commons, optional key, legal downloads).
import { settings } from './store.js';

export class ApiError extends Error {}

const AUDIUS = 'https://api.audius.co/v1';
const JAMENDO = 'https://api.jamendo.com/v3.0';
const APP = 'Drift';

// Genres shown in Search: [title, Audius genre, Jamendo tag]
export const GENRES = [
  ['Электроника', 'Electronic', 'electronic'], ['Hip-hop', 'Hip-Hop/Rap', 'hiphop'], ['House', 'House', 'house'],
  ['Techno', 'Techno', 'techno'], ['Lo-fi', 'Lo-Fi', 'lofi'], ['Drum & Bass', 'Drum & Bass', 'drumnbass'],
  ['Deep House', 'Deep House', 'deephouse'], ['Trap', 'Trap', 'trap'], ['Dubstep', 'Dubstep', 'dubstep'],
  ['Ambient', 'Ambient', 'ambient'], ['Pop', 'Pop', 'pop'], ['R&B', 'R&B/Soul', 'rnb'],
  ['Rock', 'Rock', 'rock'], ['Alternative', 'Alternative', 'alternative'], ['Jazz', 'Jazz', 'jazz'],
  ['Classical', 'Classical', 'classical'], ['Metal', 'Metal', 'metal'], ['Funk', 'Funk', 'funk'],
  ['Latin', 'Latin', 'latin'], ['Experimental', 'Experimental', 'experimental'],
];

export const sourceName = (t) => (t.source === 'jamendo' ? 'Jamendo' : t.source === 'audius' ? 'Audius' : 'Мои файлы');

// ---------- helpers ----------

export const isPlayable = (t) => t.source === 'local' || t.streamable !== false;
export const tasteKey = (t) => (t.artistId ? 'a:' + t.artistId : 'name:' + (t.artist || '').toLowerCase());
export const artistKey = (t) => t.artistId || null;

export function artworkUrl(t, large = true, localArtUrls) {
  if (t.source === 'local') return t.localArt && localArtUrls ? localArtUrls.get(t.localArt) || null : t.art || null;
  return (large ? t.art : t.artSmall || t.art) || null;
}

async function getJson(url, headers) {
  let r;
  try {
    r = await fetch(url, { headers });
  } catch {
    throw new ApiError('Нет связи с музыкальным сервисом. Проверь интернет.');
  }
  if (r.status === 429) throw new ApiError('Слишком много запросов. Попробуй через минуту.');
  if (!r.ok) throw new ApiError(r.status === 404 ? 'Не найдено.' : `Ошибка сервиса (${r.status}).`);
  return r.json();
}

// ---------- Audius ----------

function audiusUrl(path, params = {}) {
  const u = new URL(AUDIUS + path);
  u.searchParams.set('app_name', APP);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  return u;
}

async function audius(path, params) {
  const headers = settings.audiusKey ? { 'x-api-key': settings.audiusKey } : undefined;
  const j = await getJson(audiusUrl(path, params), headers);
  return j && 'data' in j ? j.data : j;
}

function audiusArt(a) {
  if (!a) return [null, null];
  return [a['480x480'] || a['1000x1000'] || a['150x150'] || null, a['150x150'] || a['480x480'] || null];
}

export function parseAudiusTrack(o) {
  if (!o || typeof o !== 'object' || !o.id) return null;
  const u = o.user || {};
  const [art, artSmall] = audiusArt(o.artwork);
  const [uart] = audiusArt(u.profile_picture);
  return {
    id: 'au:' + o.id,
    source: 'audius',
    srcId: String(o.id),
    title: o.title || 'Без названия',
    artist: u.name || u.handle || 'Неизвестный исполнитель',
    artistId: u.id ? 'au:' + u.id : null,
    art: art || uart,
    artSmall: artSmall || uart,
    durationSec: Number(o.duration) || 0,
    genre: o.genre || null,
    mood: o.mood || null,
    tags: String(o.tags || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length > 1).slice(0, 12),
    bpm: typeof o.bpm === 'number' ? o.bpm : null,
    playbackCount: typeof o.play_count === 'number' ? o.play_count : null,
    likesCount: typeof o.favorite_count === 'number' ? o.favorite_count : null,
    permalink: o.permalink ? 'https://audius.co' + o.permalink : null,
    streamable: o.is_streamable !== false && !(o.stream_conditions && Object.keys(o.stream_conditions).length),
  };
}

function parseAudiusUser(u) {
  if (!u || !u.id) return null;
  const [avatar] = audiusArt(u.profile_picture);
  return {
    key: 'au:' + u.id,
    name: u.name || u.handle || 'Без имени',
    handle: u.handle || '',
    avatar,
    followers: typeof u.follower_count === 'number' ? u.follower_count : null,
    trackCount: typeof u.track_count === 'number' ? u.track_count : null,
    description: u.bio || '',
    city: u.location || '',
    permalink: u.handle ? 'https://audius.co/' + u.handle : null,
  };
}

function parseAudiusPlaylist(p) {
  if (!p || !p.id) return null;
  const [art] = audiusArt(p.artwork);
  return {
    key: 'au:' + p.id,
    name: p.playlist_name || p.name || 'Плейлист',
    userName: p.user?.name || '',
    artwork: art,
    trackCount: typeof p.track_count === 'number' ? p.track_count : null,
  };
}

const tracks = (list) => (Array.isArray(list) ? list.map(parseAudiusTrack).filter(Boolean) : []);

// ---------- Jamendo ----------

export const jamendoEnabled = () => !!(settings.jamendoId || '').trim();

async function jamendo(path, params = {}) {
  const u = new URL(JAMENDO + path);
  u.searchParams.set('client_id', settings.jamendoId.trim());
  u.searchParams.set('format', 'json');
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  const j = await getJson(u);
  if (j?.headers?.status === 'failed') throw new ApiError('Jamendo: ' + (j.headers.error_message || 'ошибка ключа'));
  return j?.results || [];
}

export function parseJamendoTrack(o) {
  if (!o || !o.id) return null;
  const tags = o.musicinfo?.tags || {};
  const genres = (tags.genres || []).map((s) => String(s).toLowerCase());
  const vartags = (tags.vartags || []).map((s) => String(s).toLowerCase());
  return {
    id: 'ja:' + o.id,
    source: 'jamendo',
    srcId: String(o.id),
    title: o.name || 'Без названия',
    artist: o.artist_name || 'Неизвестный исполнитель',
    artistId: o.artist_id ? 'ja:' + o.artist_id : null,
    art: o.album_image || o.image || null,
    artSmall: o.image || o.album_image || null,
    durationSec: Number(o.duration) || 0,
    genre: genres[0] || null,
    mood: null,
    tags: [...genres, ...vartags].slice(0, 12),
    bpm: null,
    playbackCount: null,
    permalink: o.shareurl || null,
    stream: o.audio || null,
    download: o.audiodownload_allowed && o.audiodownload ? o.audiodownload : null,
    license: o.license_ccurl || null,
    streamable: !!o.audio,
  };
}

const JA_TRACK = { include: 'musicinfo', audioformat: 'mp32', imagesize: '300' };
const jtracks = (list) => list.map(parseJamendoTrack).filter(Boolean);

// ---------- Unified API ----------

function interleave(a, b) {
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out;
}

const safe = (p) => p.catch(() => []);

export const catalog = {
  async searchTracks(q, { genre, mood } = {}) {
    const a = audius('/tracks/search', { query: q, genre, mood }).then(tracks);
    const j = jamendoEnabled() ? safe(jamendo('/tracks/', { ...JA_TRACK, search: q, limit: 30 }).then(jtracks)) : Promise.resolve([]);
    const [ra, rj] = await Promise.all([a.catch((e) => (jamendoEnabled() ? [] : Promise.reject(e))), j]);
    return interleave(ra, rj);
  },

  /** Popular tracks; genre is a row of GENRES or null. */
  async trending(genreRow = null, time = 'week') {
    const a = audius('/tracks/trending', { genre: genreRow?.[1], time }).then(tracks);
    const j = jamendoEnabled()
      ? safe(jamendo('/tracks/', { ...JA_TRACK, tags: genreRow?.[2], order: 'popularity_week', limit: 30 }).then(jtracks))
      : Promise.resolve([]);
    const [ra, rj] = await Promise.all([a.catch((e) => (jamendoEnabled() ? [] : Promise.reject(e))), j]);
    return interleave(ra, rj);
  },

  /** Tracks by mood / tags, used by mood playlists. */
  async byMood(audiusMoods, query, jamendoTags) {
    const lists = await Promise.all([
      ...audiusMoods.map((m) => safe(audius('/tracks/search', { query: query || m, mood: m }).then(tracks))),
      ...(jamendoEnabled() ? jamendoTags.map((t) => safe(jamendo('/tracks/', { ...JA_TRACK, tags: t, order: 'popularity_month', limit: 30 }).then(jtracks))) : []),
    ]);
    return lists.flat();
  },

  /** Similar tracks: same artist, same genre and mood, shared tags. */
  async related(t, limit = 40) {
    const out = [];
    if (t.source === 'audius') {
      const genreRow = GENRES.find((g) => g[1] === t.genre) || null;
      const parts = await Promise.all([
        t.artistId ? safe(this.artistTracks(t.artistId).then((r) => r.slice(0, 6))) : [],
        genreRow ? safe(audius('/tracks/trending', { genre: genreRow[1], time: 'month' }).then(tracks)) : [],
        t.mood ? safe(audius('/tracks/search', { query: t.tags[0] || t.genre || t.mood, genre: t.genre, mood: t.mood }).then(tracks)) : [],
        t.tags[0] ? safe(audius('/tracks/search', { query: t.tags[0] }).then(tracks)) : [],
      ]);
      out.push(...interleave(interleave(parts[2], parts[1]), interleave(parts[3], parts[0])));
    } else if (t.source === 'jamendo' && jamendoEnabled()) {
      const tag = t.tags[0] || t.genre;
      const parts = await Promise.all([
        tag ? safe(jamendo('/tracks/', { ...JA_TRACK, tags: tag, order: 'popularity_month', limit: 40 }).then(jtracks)) : [],
        t.artistId ? safe(this.artistTracks(t.artistId).then((r) => r.slice(0, 6))) : [],
      ]);
      out.push(...interleave(parts[0], parts[1]));
    }
    const seen = new Set([t.id]);
    return out.filter((x) => !seen.has(x.id) && seen.add(x.id)).slice(0, limit);
  },

  async searchUsers(q) {
    const users = await audius('/users/search', { query: q });
    return (Array.isArray(users) ? users : []).map(parseAudiusUser).filter(Boolean);
  },

  async searchPlaylists(q) {
    const pls = await audius('/playlists/search', { query: q });
    return (Array.isArray(pls) ? pls : []).map(parseAudiusPlaylist).filter(Boolean);
  },

  async trendingPlaylists() {
    const pls = await audius('/playlists/trending', { time: 'week' });
    return (Array.isArray(pls) ? pls : []).map(parseAudiusPlaylist).filter(Boolean);
  },

  async user(key) {
    if (key.startsWith('ja:')) {
      const r = await jamendo('/artists/', { id: key.slice(3) });
      const a = r[0];
      return a ? { key, name: a.name, avatar: a.image || null, followers: null, description: '', permalink: a.shorturl || a.shareurl || null } : null;
    }
    return parseAudiusUser(await audius('/users/' + key.replace(/^au:/, '')));
  },

  async artistTracks(key) {
    if (key.startsWith('ja:')) return jtracks(await jamendo('/tracks/', { ...JA_TRACK, artist_id: key.slice(3), order: 'popularity_total', limit: 50 }));
    return tracks(await audius('/users/' + key.replace(/^au:/, '') + '/tracks', { sort: 'plays', limit: 50 }));
  },

  async playlistTracks(key) {
    return tracks(await audius('/playlists/' + key.replace(/^au:/, '') + '/tracks'));
  },

  /** A URL the <audio> element can play directly. */
  streamUrl(t) {
    if (t.source === 'jamendo') {
      if (!t.stream) throw new ApiError('Трек недоступен.');
      return { url: t.stream, hls: false };
    }
    const u = audiusUrl('/tracks/' + t.srcId + '/stream');
    if (settings.audiusKey) u.searchParams.set('api_key', settings.audiusKey);
    return { url: u.toString(), hls: false };
  },
};
