// On-device recommendations: candidates come from SoundCloud's "related" graph of the user's
// favourite tracks plus genre searches, then get ranked against a taste profile.
import { library, completion, isSkip } from './store.js';
import { catalog, isPlayable, tasteKey, GENRES } from './catalog.js';
import { Genre, bus, seededRandom, shuffled, today } from './util.js';

// ---------- Taste profile ----------

export class TasteProfile {
  constructor() {
    this.genres = new Map();
    this.tags = new Map();
    this.artists = new Map();
    this.artistNames = new Map();
    this.bpmSum = 0;
    this.bpmWeight = 0;
    this.totalListen = 0;
    this.playCount = 0;
  }

  get isEmpty() { return this.genres.size === 0 && this.artists.size === 0; }
  get averageBpm() { return this.bpmWeight > 0 ? this.bpmSum / this.bpmWeight : null; }
  static top(map) { return [...map.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]); }
  get topGenres() { return TasteProfile.top(this.genres); }
  get topTags() { return TasteProfile.top(this.tags); }
  get topArtists() { return TasteProfile.top(this.artists).map(([key, w]) => ({ key, name: this.artistNames.get(key) || key, weight: w })); }

  add(t, w) {
    const g = Genre.normalize(t.genre);
    if (g) this.genres.set(g, (this.genres.get(g) || 0) + w);
    for (const tag of (t.tags || []).slice(0, 10)) if (tag.length > 1) this.tags.set(tag, (this.tags.get(tag) || 0) + w * 0.6);
    const k = tasteKey(t);
    this.artists.set(k, (this.artists.get(k) || 0) + w);
    this.artistNames.set(k, t.artist);
    if (t.bpm > 40 && w > 0) { this.bpmSum += t.bpm * w; this.bpmWeight += w; }
  }

  /** 0…1 similarity of a track to the profile. */
  score(t) {
    if (this.isEmpty) return 0;
    const max = (m) => Math.max(0.0001, ...m.values());
    const gMax = max(this.genres), tMax = max(this.tags), aMax = max(this.artists);
    const ng = Genre.normalize(t.genre);
    const g = ng ? Math.max(0, this.genres.get(ng) || 0) / gMax : 0;
    const tv = (t.tags || []).slice(0, 8).map((x) => this.tags.get(x) || 0).filter((v) => v > 0);
    const tg = tv.length ? Math.min(1, tv.reduce((s, v) => s + v, 0) / (tMax * 2)) : 0;
    const raw = this.artists.get(tasteKey(t)) || 0;
    let s = 0.45 * g + 0.25 * tg + 0.3 * (Math.max(0, raw) / aMax);
    const mean = this.averageBpm;
    if (mean && t.bpm > 40) s += 0.1 * (1 - Math.min(1, Math.abs(t.bpm - mean) / 40)) - 0.05;
    if (raw < 0) s -= Math.min(0.4, -raw / 4);
    return Math.max(0, Math.min(1, s));
  }

  static build() {
    const p = new TasteProfile();
    library.likes.forEach((t, i) => p.add(t, 3 * (0.4 + 0.6 * Math.exp(-i / 150))));
    const now = Date.now();
    for (const e of library.history) {
      const decay = Math.exp(-((now - e.date) / 86400000) / 45);
      const c = completion(e);
      const w = isSkip(e) ? -0.8 : c > 0.8 ? 1.2 : c > 0.5 ? 0.7 : 0.2;
      p.add(e.track, w * decay);
      p.totalListen += e.listened;
      p.playCount++;
    }
    for (const pl of library.playlists) for (const t of pl.tracks) p.add(t, 1.5);
    return p;
  }
}

// ---------- Moods ----------

export const MOODS = [
  { id: 'energy', title: 'Энергия', subtitle: 'Заряд на весь день', icon: 'bolt', hue: 0.04,
    keywords: ['edm', 'dance', 'electro', 'hardstyle', 'drum & bass', 'drum and bass', 'dnb', 'phonk', 'energetic', 'hype', 'bass house', 'big room'],
    queries: ['energetic', 'phonk', 'drum and bass'], bpm: [120, 180], audius: ['Energizing', 'Excited', 'Fiery'], jamendo: ['energetic', 'electronic'] },
  { id: 'calm', title: 'Спокойствие', subtitle: 'Выдохни', icon: 'leaf', hue: 0.38,
    keywords: ['ambient', 'chill', 'lofi', 'lo-fi', 'acoustic', 'piano', 'calm', 'relax', 'downtempo', 'meditation', 'soft'],
    queries: ['chill', 'lofi', 'ambient'], bpm: [55, 105], audius: ['Peaceful', 'Easygoing', 'Tender'], jamendo: ['calm', 'relaxation'] },
  { id: 'sad', title: 'Грусть', subtitle: 'Когда хочется погрустить', icon: 'cloud', hue: 0.6,
    keywords: ['sad', 'melanchol', 'emo', 'slowed', 'heartbreak', 'lonely', 'depress', 'cry', 'grief', 'грусть'],
    queries: ['sad', 'slowed reverb', 'melancholic'], bpm: null, audius: ['Melancholic', 'Yearning', 'Sentimental'], jamendo: ['sad', 'melancholic'] },
  { id: 'focus', title: 'Фокус', subtitle: 'Для учёбы и работы', icon: 'brain', hue: 0.52,
    keywords: ['lofi', 'study', 'focus', 'ambient', 'instrumental', 'piano', 'classical', 'minimal', 'deep house', 'beats'],
    queries: ['lofi study', 'instrumental focus', 'minimal deep house'], bpm: [65, 125], audius: ['Cool', 'Sophisticated', 'Peaceful'], jamendo: ['ambient', 'instrumental'] },
  { id: 'party', title: 'Вечеринка', subtitle: 'Громче!', icon: 'party', hue: 0.85,
    keywords: ['party', 'dance', 'house', 'pop', 'edm', 'club', 'disco', 'reggaeton', 'funk', 'tech house'],
    queries: ['party', 'club house', 'dance pop'], bpm: [110, 135], audius: ['Upbeat', 'Rowdy', 'Excited'], jamendo: ['dance', 'party'] },
  { id: 'romance', title: 'Романтика', subtitle: 'Для двоих', icon: 'heartFill', hue: 0.95,
    keywords: ['love', 'r&b', 'rnb', 'soul', 'romantic', 'slow', 'jazz', 'neo soul', 'любов'],
    queries: ['love songs', 'r&b', 'neo soul'], bpm: [60, 110], audius: ['Romantic', 'Sensual', 'Tender'], jamendo: ['love', 'romantic'] },
  { id: 'workout', title: 'Спорт', subtitle: 'Ещё один подход', icon: 'run', hue: 0.0,
    keywords: ['workout', 'gym', 'phonk', 'trap', 'hardstyle', 'rock', 'metal', 'drill', 'hard'],
    queries: ['workout', 'gym phonk', 'hard trap'], bpm: [125, 180], audius: ['Aggressive', 'Empowering', 'Energizing'], jamendo: ['workout', 'energetic'] },
  { id: 'night', title: 'Ночь', subtitle: 'Огни ночного города', icon: 'night', hue: 0.7,
    keywords: ['night', 'dark', 'synthwave', 'darkwave', 'deep', 'techno', 'vaporwave', 'retrowave', 'midnight'],
    queries: ['night drive', 'synthwave', 'dark techno'], bpm: null, audius: ['Brooding', 'Cool', 'Stirring'], jamendo: ['night', 'chillout'] },
];

export function moodMatch(mood, t) {
  const hay = [t.genre || '', ...(t.tags || []), t.title].join(' ').toLowerCase();
  const hits = mood.keywords.filter((k) => hay.includes(k)).length;
  let m = Math.min(1, hits / 2);
  if (t.mood && mood.audius.includes(t.mood)) m += 0.6;
  if (mood.bpm && t.bpm > 40) m += t.bpm >= mood.bpm[0] && t.bpm <= mood.bpm[1] ? 0.25 : -0.25;
  return Math.max(0, Math.min(1, m));
}

// ---------- Helpers ----------

export function diversify(list, perArtist, limit) {
  const count = new Map();
  const ids = new Set();
  const titles = new Set();
  const out = [];
  for (const t of list) {
    const tk = (t.artist + '|' + t.title).toLowerCase();
    const ak = tasteKey(t);
    if (ids.has(t.id) || titles.has(tk) || (count.get(ak) || 0) >= perArtist) continue;
    count.set(ak, (count.get(ak) || 0) + 1);
    ids.add(t.id);
    titles.add(tk);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

function matchesGenre(t, genre) {
  const g = Genre.normalize(t.genre);
  if (g && (g === genre || g.includes(genre) || genre.includes(g))) return true;
  return (t.tags || []).some((x) => x === genre || x.includes(genre));
}

const artistLine = (tracks) => [...new Set(tracks.map((t) => t.artist))].slice(0, 3).join(', ');

// ---------- Engine ----------

export const engine = {
  profile: TasteProfile.build(),
  recommendations: [],
  mixes: [],
  feed: [],
  playlists: [],
  me: null,
  loading: false,
  error: null,
  pool: [],
  moodTracks: {},

  init() {
    const c = library.daily;
    if (c && c.day === today()) {
      this.mixes = c.mixes || [];
      this.recommendations = c.recommendations || [];
      this.moodTracks = c.moods || {};
    }
  },

  rebuildProfile() {
    this.profile = TasteProfile.build();
  },

  emit() { bus.emit('engine'); },

  async refresh(force = false) {
    if (this.loading) return;
    this.loading = true;
    this.error = null;
    this.emit();
    try {
      this.rebuildProfile();
      try {
        this.feed = await catalog.trending(null, 'week');
      } catch (e) {
        this.error = e.message;
      }
      if (!this.playlists.length) this.playlists = await catalog.trendingPlaylists().catch(() => []);

      const day = today();
      const c = library.daily;
      if (!force && c && c.day === day && (c.mixes?.length || c.recommendations?.length)) {
        this.mixes = c.mixes;
        this.recommendations = c.recommendations;
        this.moodTracks = c.moods || {};
        return;
      }
      const rnd = seededRandom(force ? day + Date.now() : day);
      await this.buildPool(rnd);
      if (!this.pool.length) {
        if (!this.error) this.error = 'Не получилось собрать рекомендации. Попробуй обновить.';
        return;
      }
      this.recommendations = diversify(this.scored(true, rnd).map((c) => c.track), 2, 60);
      this.mixes = this.makeMixes(rnd);
      this.moodTracks = {};
      library.saveDaily({ day, mixes: this.mixes, recommendations: this.recommendations, moods: {} });
    } finally {
      this.loading = false;
      this.emit();
    }
  },

  seeds(rnd) {
    const likes = library.likes.filter((t) => t.source !== 'local');
    const out = [...shuffled(likes.slice(0, 15), rnd).slice(0, 4), ...shuffled(likes.slice(15), rnd).slice(0, 1)];
    const ids = new Set(out.map((t) => t.id));
    out.push(...shuffled(library.topPlayed(12).filter((t) => t.source !== 'local' && !ids.has(t.id)), rnd).slice(0, 2));
    if (!out.length) out.push(...library.recentTracks().filter((t) => t.source !== 'local').slice(0, 5));
    return out;
  },

  async buildPool(rnd) {
    const seedTracks = this.seeds(rnd);
    let genres = this.profile.topGenres.slice(0, 3).map(([g]) => g);
    if (!genres.length) genres = ['electronic', 'hip-hop', 'house', 'lofi'];
    const rows = genres.map((g) => GENRES.find((r) => Genre.normalize(r[1]) === g || r[2] === g.replace(/[^a-z]/g, '')) || ['', '', g]);
    const lists = await Promise.all([
      ...seedTracks.map((s) => catalog.related(s, 40).catch(() => [])),
      ...rows.map((r) => (r[1] ? catalog.trending(r, 'month') : catalog.searchTracks(r[2])).catch(() => [])),
      catalog.trending(null, 'week').catch(() => []),
    ]);
    const dict = new Map();
    for (const list of lists) for (const t of list) {
      if (!isPlayable(t)) continue;
      const c = dict.get(t.id);
      if (c) c.hits++; else dict.set(t.id, { track: t, hits: 1 });
    }
    const seedIds = new Set(seedTracks.map((t) => t.id));
    this.pool = [...dict.values()].filter((c) => !seedIds.has(c.track.id));
  },

  scored(excludeLiked, rnd) {
    const recent = library.recentlyPlayedIds(2);
    const p = this.profile;
    const maxHits = Math.max(1, ...this.pool.map((c) => c.hits));
    const out = [];
    for (const c of this.pool) {
      if (excludeLiked && library.likedIds.has(c.track.id)) continue;
      const co = c.hits / maxHits;
      const pop = Math.min(1, Math.log10((c.track.playbackCount || 0) + 1) / 6.5);
      const noise = rnd();
      let s = p.isEmpty ? 0.6 * co + 0.3 * pop + 0.1 * noise : 0.38 * co + 0.42 * p.score(c.track) + 0.12 * pop + 0.08 * noise;
      if (recent.has(c.track.id)) s *= 0.5;
      out.push({ track: c.track, score: s });
    }
    return out.sort((a, b) => b.score - a.score);
  },

  makeMixes(rnd) {
    const ranked = this.scored(false, rnd).map((c) => c.track);
    const liked = library.likedIds;
    const result = [];
    const used = new Set();
    this.profile.topGenres.slice(0, 3).forEach(([genre], i) => {
      const fresh = ranked.filter((t) => matchesGenre(t, genre) && !used.has(t.id) && !liked.has(t.id)).slice(0, 40);
      const familiar = shuffled(library.likes.filter((t) => matchesGenre(t, genre)), rnd).slice(0, 8);
      const combined = [];
      let fi = 0, ai = 0;
      while (fi < fresh.length || ai < familiar.length) {
        for (let k = 0; k < 2 && fi < fresh.length; k++) combined.push(fresh[fi++]);
        if (ai < familiar.length) combined.push(familiar[ai++]);
      }
      const tracks = diversify(combined, 2, 25);
      if (tracks.length >= 6) {
        tracks.forEach((t) => used.add(t.id));
        result.push({ id: 'daily-' + i, title: `Микс дня ${i + 1}`, subtitle: `${Genre.display(genre)} · ${artistLine(tracks)}`, tracks, hue: Genre.hue(genre), icon: 'sun' });
      }
    });
    const discovery = diversify(ranked.filter((t) => !this.profile.artists.has(tasteKey(t)) && !liked.has(t.id) && !used.has(t.id)), 1, 25);
    if (discovery.length >= 8) result.push({ id: 'discover', title: 'Открытия дня', subtitle: 'Исполнители, которых ты ещё не слушал', tracks: discovery, hue: 0.75, icon: 'sparkles' });
    if (!result.length && ranked.length) result.push({ id: 'daily-0', title: 'Микс дня', subtitle: 'Подборка на сегодня', tracks: diversify(ranked, 2, 25), hue: 0.6, icon: 'sun' });
    const fav = shuffled(library.likes.filter(isPlayable), rnd);
    if (fav.length >= 10) result.push({ id: 'favourites', title: 'Любимое', subtitle: 'Твои лайки в случайном порядке', tracks: diversify(fav, 3, 40), hue: 0.97, icon: 'heartFill' });
    return result;
  },

  async tracksForMood(mood, force = false) {
    if (!force && this.moodTracks[mood.id]?.length) return this.moodTracks[mood.id];
    const found = new Map();
    for (const c of this.pool) {
      const m = moodMatch(mood, c.track);
      if (m > 0.25) found.set(c.track.id, [c.track, m]);
    }
    for (const t of library.likes) {
      if (!isPlayable(t)) continue;
      const m = moodMatch(mood, t);
      if (m >= 0.5) found.set(t.id, [t, m]);
    }
    const lists = [await catalog.byMood(mood.audius, null, mood.jamendo).catch(() => [])];
    for (const list of lists) for (const t of list) {
      if (!isPlayable(t)) continue;
      const m = Math.max(0.5, moodMatch(mood, t));
      if ((found.get(t.id)?.[1] || 0) < m) found.set(t.id, [t, m]);
    }
    const day = today();
    const rnd = seededRandom(force ? day + mood.id + Date.now() : day + mood.id);
    const ranked = [...found.values()]
      .map(([t, m]) => [t, 0.55 * m + 0.35 * this.profile.score(t) + 0.1 * rnd()])
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t);
    const result = diversify(ranked, 2, 40);
    if (result.length) {
      this.moodTracks[mood.id] = result;
      const c = library.daily && library.daily.day === day ? library.daily : { day, mixes: [], recommendations: [], moods: {} };
      library.saveDaily({ ...c, moods: { ...(c.moods || {}), [mood.id]: result } });
    }
    return result;
  },

  /** Similar tracks for "track radio" and endless autoplay. */
  async radio(t) {
    const recent = library.recentlyPlayedIds(1);
    if (t.source !== 'local') {
      const related = await catalog.related(t, 50).catch(() => []);
      if (related.length) {
        const n = related.length;
        const ranked = related
          .map((x, i) => [x, i])
          .filter(([x]) => isPlayable(x) && x.id !== t.id)
          .map(([x, i]) => [x, (1 - i / n) * 0.5 + this.profile.score(x) * 0.4 + Math.random() * 0.1 - (recent.has(x.id) ? 0.5 : 0)])
          .sort((a, b) => b[1] - a[1])
          .map(([x]) => x);
        return diversify(ranked, 2, 30);
      }
    }
    if (this.recommendations.length) return diversify(shuffled(this.recommendations.filter((x) => !recent.has(x.id))), 2, 30);
    return diversify(this.scored(false, Math.random).map((c) => c.track), 2, 30);
  },
};
engine.init();
