// Synced lyrics from LRCLIB (free, open lyrics database) + LRC parser + SoundCloud title cleaner.
import { idb } from './store.js';

const memory = new Map();
const inflight = new Map();

/** Returns {type:'synced', lines} | {type:'plain', text} | {type:'instrumental'} | {type:'notfound'} */
export async function getLyrics(track) {
  if (memory.has(track.id)) return memory.get(track.id);
  if (inflight.has(track.id)) return inflight.get(track.id);
  const p = fetchLyrics(track).then((r) => {
    memory.set(track.id, r);
    inflight.delete(track.id);
    return r;
  });
  inflight.set(track.id, p);
  return p;
}

export async function clearLyricsCache() {
  memory.clear();
  await idb.clear('kv').catch(() => {});
}

function toResult(rec) {
  if (rec.syncedLyrics) {
    const lines = parseLrc(rec.syncedLyrics);
    if (lines.length) return { type: 'synced', lines };
  }
  if (rec.plainLyrics) return { type: 'plain', text: rec.plainLyrics };
  if (rec.instrumental) return { type: 'instrumental' };
  return { type: 'notfound' };
}

const hasContent = (r) => r && (r.instrumental === true || !!r.syncedLyrics || !!r.plainLyrics);

async function fetchLyrics(track) {
  const cacheKey = 'ly:' + track.id;
  try {
    const cached = await idb.get('kv', cacheKey);
    if (cached) return toResult(cached);
  } catch { /* ignore */ }

  const cands = candidates(track.title, track.artist);
  const dur = track.durationSec || 0;
  let found = null;
  for (const c of cands.slice(0, 3)) {
    if (found) break;
    found = best(await search({ track_name: c.title, artist_name: c.artist }), dur, false);
  }
  for (const c of cands.slice(0, 2)) {
    if (found) break;
    found = best(await search({ q: `${c.artist} ${c.title}` }), dur, false);
  }
  if (!found && cands[0]) found = best(await search({ track_name: cands[0].title }), dur, true);
  if (!found) return { type: 'notfound' };
  const rec = { syncedLyrics: found.syncedLyrics || null, plainLyrics: found.plainLyrics || null, instrumental: !!found.instrumental };
  idb.set('kv', cacheKey, rec).catch(() => {});
  return toResult(rec);
}

async function search(params) {
  try {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams(params));
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

/** Prefer synced lyrics whose length matches; SoundCloud uploads often differ by a few seconds. */
function best(records, duration, strict) {
  const usable = records.filter(hasContent);
  if (!usable.length) return null;
  const diff = (r) => (duration <= 0 || typeof r.duration !== 'number' ? (strict ? 999 : 3) : Math.abs(r.duration - duration));
  const tolerance = strict ? 3 : 8;
  const close = usable.filter((r) => diff(r) <= tolerance);
  if (close.length) {
    return close.reduce((a, b) => (score(b, diff(b)) > score(a, diff(a)) ? b : a));
  }
  if (strict) return null;
  const loose = usable.filter((r) => diff(r) <= 25).sort((a, b) => diff(a) - diff(b))[0];
  if (!loose) return null;
  const plain = { ...loose, syncedLyrics: null };
  return hasContent(plain) ? plain : null;
}
const score = (r, d) => (r.syncedLyrics ? 10 : 0) - d;

export function parseLrc(text) {
  const stamp = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  const items = [];
  let offset = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[offset:/i.test(line)) {
      offset = (parseFloat(line.slice(8).replace(']', '')) || 0) / 1000;
      continue;
    }
    const matches = [...line.matchAll(stamp)];
    if (!matches.length) continue;
    const last = matches[matches.length - 1];
    const body = line.slice(last.index + last[0].length).replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    for (const m of matches) {
      const t = parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(':', '.'));
      items.push([Math.max(0, t - offset), body]);
    }
  }
  items.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const it of items) {
    if (!it[1] && out.length && !out[out.length - 1][1]) continue;
    out.push(it);
  }
  while (out.length && !out[out.length - 1][1]) out.pop();
  while (out.length && !out[0][1]) out.shift();
  if (!out.length) return [];
  if (out[0][0] > 4) out.unshift([0, '']);
  return out.map(([time, text], index) => ({ index, time, text }));
}

// ---------- Title cleaner ----------

const JUNK = ['official', 'video', 'audio', 'lyric', 'visualizer', 'visualiser', 'prod', 'free', 'download', 'dl',
  'hq', 'hd', '4k', 'out now', 'premiere', 'explicit', 'clip', 'm/v', 'mv', 'music video', 'full version',
  'unreleased', 'leak', 'snippet'];
const FEAT = /\s+(feat\.?|ft\.?|featuring)\s+.*$/i;

function removeJunkParens(s) {
  return s.replace(/\(([^)]*)\)/g, (m, inner) => {
    const i = inner.toLowerCase();
    const feat = i.startsWith('feat') || i.startsWith('ft') || i.startsWith('with ');
    return feat || JUNK.some((j) => i.includes(j)) ? ' ' : m;
  });
}

function tidy(s) {
  return s
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/#\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-_*"'~.]+|[\s\-_*"'~.]+$/g, '');
}

export const cleanTitle = (s) => tidy(removeJunkParens(s).replace(FEAT, ''));
export function cleanArtist(s) {
  return tidy(removeJunkParens(s).replace(FEAT, '').replace(/\s*-\s*topic$/i, '').replace(/\b(official|music)$/i, ''));
}

function firstArtist(s) {
  for (const sep of [',', ' & ', ' x ', ' X ', ' и ', ' vs ', ' vs. ']) {
    const i = s.indexOf(sep);
    if (i > 0) return tidy(s.slice(0, i));
  }
  return s;
}

export function candidates(rawTitle, uploader) {
  let title = rawTitle.replace(/[–—−‒]/g, '-').replace(/\[[^\]]*]/g, ' ').replace(/【[^】]*】/g, ' ');
  title = title.split('|')[0];
  const out = [];
  const up = cleanArtist(uploader || '');
  const dash = title.indexOf(' - ');
  if (dash > 0) {
    const a = cleanArtist(title.slice(0, dash));
    const t = cleanTitle(title.slice(dash + 3));
    if (a && t) {
      out.push({ artist: a, title: t });
      const first = firstArtist(a);
      if (first !== a) out.push({ artist: first, title: t });
    }
  }
  const whole = cleanTitle(title);
  if (whole && up) out.push({ artist: up, title: whole });
  const seen = new Set();
  return out.filter((c) => {
    const k = (c.artist + '|' + c.title).toLowerCase();
    return !seen.has(k) && seen.add(k);
  });
}
