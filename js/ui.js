// Shared UI pieces: artwork, track rows, collection headers, sheets.
import { h, icon, formatTime, plural, gradient, toast, Genre, bus } from './util.js';
import { library } from './store.js';
import { artworkUrl, artistKey, isPlayable, sourceName } from './catalog.js';
import { player } from './player.js';
import { engine } from './reco.js';

export const nav = {
  go(hash) { if (location.hash !== hash) location.hash = hash; },
  back() { if (history.length > 1) history.back(); else location.hash = '#/home'; },
  tempLists: new Map(),
  openTracks(title, tracks) {
    const key = Math.random().toString(36).slice(2, 9);
    this.tempLists.set(key, { title, tracks });
    this.go('#/tracks/' + key);
  },
};

export const enc = encodeURIComponent;
export const routes = {
  artist: (key, name) => `#/artist/${enc(key)}/${enc(name)}`,
  scPlaylist: (key, title) => `#/scplaylist/${enc(key)}/${enc(title)}`,
  playlist: (id) => `#/playlist/${id}`,
  mix: (id) => `#/mix/${id}`,
  mood: (id) => `#/mood/${id}`,
  genre: (g) => `#/genre/${enc(g)}`,
};

export function art(url, size, radius) {
  const box = h('div', { class: 'art', style: size ? { width: size + 'px', height: size + 'px', borderRadius: (radius ?? 8) + 'px' } : null });
  box.append(h('div', { class: 'ph' }, icon('note')));
  if (url) {
    const img = h('img', { alt: '', loading: 'lazy', decoding: 'async' });
    img.onload = () => img.classList.add('loaded');
    img.onerror = () => img.remove();
    img.src = url;
    box.append(img);
  }
  return box;
}

export const trackArt = (t, large = false) => artworkUrl(t, large, library.localArtUrls);

export function mosaic(tracks, hue, glyph, size, radius = 14) {
  const urls = tracks.map((t) => trackArt(t)).filter(Boolean).slice(0, 4);
  const box = h('div', { class: 'cover', style: { width: size + 'px', height: size + 'px', borderRadius: radius + 'px', background: gradient(hue) } });
  if (urls.length >= 4) {
    box.append(h('div', { class: 'mosaic', style: { position: 'absolute', inset: '0' } }, urls.map((u) => art(u))));
  } else if (urls.length) {
    const a = art(urls[0]);
    Object.assign(a.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', borderRadius: '0' });
    box.append(a);
  } else {
    box.append(h('div', { class: 'glyph' }, icon(glyph || 'note')));
  }
  return box;
}

// ---------- Track rows ----------

export function trackRow(t, onPlay) {
  const row = h('div', { class: 'row', 'data-id': t.id });
  if (!isPlayable(t)) row.classList.add('unavailable');
  const a = art(trackArt(t), 52);
  a.append(h('div', { class: 'eq' }, h('i'), h('i'), h('i')));
  const meta = h('div', { class: 'meta' },
    h('div', { class: 't' }, t.title),
    h('div', { class: 'a' },
      t.source === 'local' ? icon('download', 'off') : null,
      icon('heartFill', 'heart'),
      h('span', null, t.artist)));
  row.append(a, meta,
    h('span', { class: 'dur' }, isPlayable(t) ? formatTime(t.durationSec) : 'Недоступен'),
    h('button', { class: 'icon-btn muted small', 'aria-label': 'Меню', onclick: (e) => { e.stopPropagation(); trackMenu(t); } }, icon('more')));
  row.addEventListener('click', () => { if (isPlayable(t)) onPlay(); });
  applyRowState(row);
  return row;
}

function applyRowState(row) {
  const id = row.getAttribute('data-id');
  row.classList.toggle('current', player.current?.id === id);
  row.classList.toggle('liked', library.likedIds.has(id));
}

export function refreshRows() {
  document.querySelectorAll('.row[data-id]').forEach(applyRowState);
}
bus.on('player', refreshRows);
bus.on('likes', refreshRows);

export function trackList(tracks, source) {
  return h('div', { class: 'rows' }, tracks.map((t, i) => trackRow(t, () => player.play(tracks, i, source))));
}

// ---------- Headers ----------

export function collectionHead({ title, subtitle, tracks, hue = 0.7, glyph = 'note', source, onSave }) {
  const total = tracks.reduce((s, t) => s + (t.durationSec || 0), 0);
  const minutes = Math.floor(total / 60);
  const time = minutes >= 60 ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин` : `${minutes} мин`;
  return h('div', { class: 'collection-head' },
    mosaic(tracks, hue, glyph, 210),
    h('h2', null, title),
    subtitle ? h('div', { class: 'sub' }, subtitle) : null,
    h('div', { class: 'info' }, `${plural(tracks.length, 'трек', 'трека', 'треков')} · ${time}`),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', disabled: !tracks.length, onclick: () => player.play(tracks, 0, source || title, false) }, icon('play'), 'Слушать'),
      h('button', { class: 'btn', disabled: !tracks.length, onclick: () => player.play(tracks, 0, source || title, true) }, icon('shuffle'), 'Перемешать')),
    onSave ? h('button', { class: 'text-btn', style: { marginTop: '8px' }, disabled: !tracks.length, onclick: onSave }, 'Сохранить как плейлист') : null);
}

export function topbar(title, actions = []) {
  return h('div', { class: 'topbar' },
    h('button', { class: 'icon-btn', 'aria-label': 'Назад', onclick: () => nav.back() }, icon('back')),
    h('div', { class: 'title' }, title),
    actions.length ? actions : h('span', { style: { width: '44px' } }));
}

export function largeTitle(title, actions = []) {
  return h('div', { class: 'large-title' }, h('h1', null, title), actions);
}

export function sectionHead(title, onAll) {
  return h('div', { class: 'section-head' }, h('h2', null, title),
    onAll ? h('button', { class: 'text-btn', onclick: onAll }, 'Все') : null);
}

export function banner(text) {
  return h('div', { class: 'banner' }, icon('warn'), h('span', null, text));
}

export function loading(text) {
  return h('div', { class: 'loading' }, h('div', { class: 'spinner' }), text || null);
}

// ---------- Sheets ----------

export function openSheet(build) {
  const root = document.getElementById('sheet-root');
  const backdrop = h('div', { class: 'sheet-backdrop' });
  const sheet = h('div', { class: 'sheet' }, h('div', { class: 'grab' }));
  const close = () => {
    sheet.classList.remove('show');
    backdrop.classList.remove('show');
    setTimeout(() => { backdrop.remove(); sheet.remove(); }, 320);
  };
  backdrop.onclick = close;
  sheet.append(...[build(close)].flat());
  root.append(backdrop, sheet);
  requestAnimationFrame(() => { backdrop.classList.add('show'); sheet.classList.add('show'); });
  // swipe down to close
  let startY = null;
  sheet.addEventListener('touchstart', (e) => { if (sheet.scrollTop <= 0) startY = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (startY == null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  sheet.addEventListener('touchend', (e) => {
    if (startY == null) return;
    const dy = e.changedTouches[0].clientY - startY;
    sheet.style.transform = '';
    startY = null;
    if (dy > 90) close();
  });
  return close;
}

function action(iconName, label, fn, cls) {
  return h('button', { class: 'action' + (cls ? ' ' + cls : ''), onclick: fn }, icon(iconName), label);
}

export function trackMenu(t) {
  openSheet((close) => {
    const run = (fn) => () => { close(); fn(); };
    const liked = library.likedIds.has(t.id);
    const items = [
      h('div', { class: 'sheet-head' }, art(trackArt(t), 48),
        h('div', { class: 'meta' }, h('div', { class: 't' }, t.title), h('div', { class: 'a' }, t.artist))),
      action('queueNext', 'Играть следующим', run(() => { player.playNext(t); toast('Сыграет следующим'); })),
      action('list', 'В конец очереди', run(() => { player.addToQueue(t); toast('Добавлено в очередь'); })),
      action('playlistAdd', 'Добавить в плейлист', run(() => addToPlaylistSheet([t]))),
      action(liked ? 'heartFill' : 'heart', liked ? 'Убрать из любимых' : 'Нравится', run(() => toggleLike(t))),
      action('radio', 'Радио по треку', run(() => startRadio(t))),
    ];
    if (t.source !== 'local') {
      const k = artistKey(t);
      if (k) items.push(action('user', 'К исполнителю', run(() => { player.closeView?.(); nav.go(routes.artist(k, t.artist)); })));
      if (t.download) {
        items.push(library.isOffline(t)
          ? action('download', 'Уже скачан для офлайна', run(() => toast('Трек есть в разделе «Офлайн»')))
          : action('download', 'Скачать для офлайна', run(() => downloadOffline(t))));
      }
      if (t.permalink) {
        items.push(action('external', 'Открыть на ' + sourceName(t), run(() => window.open(t.permalink, '_blank'))));
        items.push(action('share', 'Поделиться', run(() => share(t))));
      }
    }
    return items;
  });
}

/** Jamendo lets artists allow downloads: such tracks are saved inside Drift and play offline. */
export async function downloadOffline(t) {
  if (!t.download) return;
  toast('Скачиваю «' + t.title + '»…');
  try {
    const r = await fetch(t.download);
    if (!r.ok) throw new Error(String(r.status));
    const blob = await r.blob();
    await library.saveOffline(t, blob);
    toast('Скачано — трек в разделе «Офлайн»');
  } catch {
    // The file server may refuse direct downloads from a web page: give the user the file instead.
    toast('Открываю файл — сохрани его и импортируй в «Офлайн»');
    window.open(t.download, '_blank');
  }
}

export async function toggleLike(t) {
  try {
    await library.toggleLike(t);
  } catch (e) {
    toast('Не удалось обновить лайк: ' + e.message);
  }
}

export async function startRadio(t) {
  toast('Собираю радио…');
  const similar = await engine.radio(t);
  player.play([t, ...similar], 0, 'Радио: ' + t.title, false);
}

async function share(t) {
  if (navigator.share) {
    try { await navigator.share({ title: t.title, url: t.permalink }); } catch { /* cancelled */ }
  } else {
    try { await navigator.clipboard.writeText(t.permalink); toast('Ссылка скопирована'); } catch { /* ignore */ }
  }
}

export function promptSheet(title, initial, confirmLabel, onConfirm) {
  openSheet((close) => {
    const input = h('input', { class: 'input', value: initial || '', placeholder: 'Название' });
    setTimeout(() => input.focus(), 350);
    const submit = () => { close(); onConfirm(input.value); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    return [h('h3', null, title), h('div', { class: 'form' }, input, h('button', { class: 'btn primary block', onclick: submit }, confirmLabel))];
  });
}

export function confirmSheet(title, confirmLabel, onConfirm) {
  openSheet((close) => [
    h('h3', null, title),
    action('trash', confirmLabel, () => { close(); onConfirm(); }, 'danger'),
    action('close', 'Отмена', close),
  ]);
}

export function addToPlaylistSheet(tracks) {
  openSheet((close) => [
    h('h3', null, 'Добавить в плейлист'),
    h('button', { class: 'list-row', onclick: () => {
      close();
      promptSheet('Новый плейлист', '', 'Создать', (name) => {
        const p = library.createPlaylist(name, tracks);
        toast(`Создан плейлист «${p.name}»`);
      });
    } },
      h('div', { class: 'badge', style: { background: 'var(--accent)' } }, icon('plus')),
      h('div', { class: 'meta' }, h('div', { class: 't', style: { fontWeight: 650 } }, 'Новый плейлист'))),
    library.playlists.map((p) => h('button', { class: 'list-row', onclick: () => {
      close();
      const n = library.addToPlaylist(tracks, p.id);
      toast(n > 0 ? `Добавлено в «${p.name}»` : `Уже есть в «${p.name}»`);
    } },
      mosaic(p.tracks, Genre.hue(p.name), 'note', 48, 8),
      h('div', { class: 'meta' }, h('div', { class: 't' }, p.name), h('div', { class: 's' }, plural(p.tracks.length, 'трек', 'трека', 'треков'))))),
  ]);
}

export function sleepSheet() {
  openSheet((close) => [
    h('h3', null, 'Таймер сна'),
    [15, 30, 45, 60, 90].map((m) => action('moon', `Через ${m} минут`, () => { close(); player.setSleepTimer(m); toast(`Музыка выключится через ${m} мин`); })),
    action('close', 'Выключить таймер', () => { close(); player.setSleepTimer(null); }),
  ]);
}
