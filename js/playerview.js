// Mini player, full-screen player, karaoke lyrics and queue.
import { h, icon, formatTime, Genre, bus, toast, put } from './util.js';
import { library } from './store.js';
import { artistKey, sourceName } from './catalog.js';
import { player } from './player.js';
import { getLyrics } from './lyrics.js';
import { art, trackArt, nav, routes, toggleLike, startRadio, addToPlaylistSheet, sleepSheet, openSheet } from './ui.js';

let mode = 'artwork'; // artwork | lyrics | queue
let lastTrackId = null;
const el = {};

export function initPlayerView() {
  el.mini = document.getElementById('mini');
  el.player = document.getElementById('player');
  player.closeView = closePlayer;
  buildMini();
  bus.on('player', update);
  bus.on('likes', update);
  bus.on('seek', () => syncLyrics(true));
  setInterval(tick, 250);
  // swipe down on the player header closes it
  let sy = null;
  el.player.addEventListener('touchstart', (e) => {
    const inScrollable = e.target.closest('.lyrics, .queue, .scrub');
    sy = inScrollable ? null : e.touches[0].clientY;
  }, { passive: true });
  el.player.addEventListener('touchmove', (e) => {
    if (sy == null) return;
    const dy = e.touches[0].clientY - sy;
    if (dy > 0) { el.player.style.transition = 'none'; el.player.style.transform = `translateY(${dy}px)`; }
  }, { passive: true });
  el.player.addEventListener('touchend', (e) => {
    if (sy == null) return;
    const dy = e.changedTouches[0].clientY - sy;
    el.player.style.transition = '';
    el.player.style.transform = '';
    sy = null;
    if (dy > 120) closePlayer();
  });
  update();
}

export function openPlayer() {
  if (!player.current) return;
  el.player.classList.add('open');
  el.player.setAttribute('aria-hidden', 'false');
  renderPlayer();
}

export function closePlayer() {
  el.player.classList.remove('open');
  el.player.setAttribute('aria-hidden', 'true');
}

const isOpen = () => el.player.classList.contains('open');

// ---------- Mini player ----------

function buildMini() {
  el.miniArt = h('div');
  el.miniT = h('div', { class: 't' });
  el.miniA = h('div', { class: 'a' });
  el.miniPP = h('button', { class: 'icon-btn', 'aria-label': 'Пауза', onclick: (e) => { e.stopPropagation(); player.toggle(); } });
  el.miniFill = h('i');
  el.mini.append(h('div', { class: 'inner', onclick: openPlayer },
    el.miniArt, h('div', { class: 'meta' }, el.miniT, el.miniA), el.miniPP,
    h('button', { class: 'icon-btn', 'aria-label': 'Дальше', onclick: (e) => { e.stopPropagation(); player.next(); } }, icon('next'))),
    h('div', { class: 'progress' }, el.miniFill));
  let sx = null, sy = null;
  el.mini.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  el.mini.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (dy < -30 && Math.abs(dy) > Math.abs(dx)) openPlayer();
    else if (dx < -60 && Math.abs(dx) > Math.abs(dy)) player.next();
    else if (dx > 60 && Math.abs(dx) > Math.abs(dy)) player.previous();
  });
}

function update() {
  const t = player.current;
  document.body.classList.toggle('has-mini', !!t);
  if (!t) { closePlayer(); return; }
  if (t.id !== lastTrackId) {
    put(el.miniArt, art(trackArt(t), 44));
    el.miniT.textContent = t.title;
    el.miniA.textContent = t.artist;
  }
  put(el.miniPP, player.buffering && player.playing ? h('div', { class: 'spinner', style: { width: '20px', height: '20px' } }) : icon(player.playing ? 'pause' : 'play'));
  if (isOpen()) {
    if (t.id !== lastTrackId) renderPlayer(); else updateControls();
  }
  lastTrackId = t.id;
}

function tick() {
  const t = player.current;
  if (!t) return;
  const d = player.duration;
  const pos = player.position;
  el.miniFill.style.width = d > 0 ? Math.min(100, (pos / d) * 100) + '%' : '0';
  if (isOpen()) {
    if (!el.dragging && el.scrubFill) {
      el.scrubFill.style.width = d > 0 ? Math.min(100, (pos / d) * 100) + '%' : '0';
      el.tCur.textContent = formatTime(pos);
      el.tLeft.textContent = '-' + formatTime(Math.max(0, d - pos));
    }
    if (mode === 'lyrics') syncLyrics(false);
  }
}

// ---------- Full player ----------

function renderPlayer() {
  const t = player.current;
  if (!t) return;
  const liked = library.likedIds.has(t.id);
  el.bg = h('div', { class: 'bg' });
  applyBackground(t);

  const head = h('div', { class: 'head' },
    h('button', { class: 'icon-btn', 'aria-label': 'Свернуть', onclick: closePlayer }, icon('down')),
    h('div', { class: 'src' }, player.source || 'Сейчас играет'),
    h('button', { class: 'icon-btn', 'aria-label': 'Меню', onclick: () => playerMenu(t) }, icon('more')));

  const likeBtn = (size) => h('button', { class: 'icon-btn like' + (liked ? ' on' : ''), 'aria-label': 'Нравится', onclick: () => toggleLike(t) },
    icon(liked ? 'heartFill' : 'heart'));

  let stage;
  if (mode === 'artwork') {
    const big = art(trackArt(t, true));
    big.classList.add('big-art');
    attachArtworkGestures(big, t);
    stage = h('div', { class: 'stage' },
      h('div', { class: 'big-art-wrap' }, big),
      h('div', { class: 'title-row' },
        h('div', { class: 'meta' },
          h('div', { class: 't' }, t.title),
          h('div', { class: 'a', onclick: () => { const k = artistKey(t); if (k) { closePlayer(); nav.go(routes.artist(k, t.artist)); } } }, t.artist),
          t.permalink ? h('a', { class: 'sc', href: t.permalink, target: '_blank', rel: 'noopener' }, 'на ' + sourceName(t) + ' ↗') : null),
        likeBtn()));
  } else {
    const compact = h('div', { class: 'compact' },
      h('div', { onclick: () => { mode = 'artwork'; renderPlayer(); } }, art(trackArt(t), 56)),
      h('div', { class: 'meta' }, h('div', { class: 't' }, t.title), h('div', { class: 'a' }, t.artist)),
      likeBtn());
    stage = h('div', { class: 'stage' }, compact, mode === 'lyrics' ? lyricsPanel(t) : queuePanel());
  }

  el.scrubFill = h('div', { class: 'fill' });
  el.tCur = h('span', null, '0:00');
  el.tLeft = h('span', null, '-0:00');
  const scrub = h('div', { class: 'scrub' }, h('div', { class: 'track' }, el.scrubFill), h('div', { class: 'times' }, el.tCur, el.tLeft));
  attachScrub(scrub);

  el.controls = h('div', { class: 'controls' });
  el.bottom = h('div', { class: 'player-bottom' });

  el.player.classList.toggle('paused', !player.playing);
  put(el.player, el.bg, h('div', { class: 'wrap' }, head, stage, scrub, el.controls, el.bottom));
  updateControls();
  tick();
}

function updateControls() {
  if (!el.controls) return;
  el.player.classList.toggle('paused', !player.playing);
  put(el.controls, 
    h('button', { class: 'icon-btn side' + (player.shuffle ? ' on' : ''), 'aria-label': 'Перемешать', onclick: () => player.toggleShuffle() }, icon('shuffle')),
    h('button', { class: 'icon-btn skip', 'aria-label': 'Назад', onclick: () => player.previous() }, icon('prev')),
    h('button', { class: 'pp', 'aria-label': player.playing ? 'Пауза' : 'Играть', onclick: () => player.toggle() },
      player.buffering && player.playing ? h('div', { class: 'spinner' }) : icon(player.playing ? 'pause' : 'play')),
    h('button', { class: 'icon-btn skip', 'aria-label': 'Дальше', onclick: () => player.next() }, icon('next')),
    h('button', { class: 'icon-btn side' + (player.repeat !== 'off' ? ' on' : ''), 'aria-label': 'Повтор', onclick: () => player.cycleRepeat() }, icon(player.repeat === 'one' ? 'repeatOne' : 'repeat')));
  put(el.bottom, 
    h('button', { class: 'icon-btn' + (mode === 'lyrics' ? ' on' : ''), 'aria-label': 'Текст', onclick: () => { mode = mode === 'lyrics' ? 'artwork' : 'lyrics'; renderPlayer(); } }, icon('quote')),
    h('button', { class: 'icon-btn' + (player.sleepEnd ? ' on' : ''), 'aria-label': 'Таймер сна', onclick: sleepSheet }, icon('moon')),
    h('button', { class: 'icon-btn' + (mode === 'queue' ? ' on' : ''), 'aria-label': 'Очередь', onclick: () => { mode = mode === 'queue' ? 'artwork' : 'queue'; renderPlayer(); } }, icon('list')));
  if (mode === 'queue' && el.queueBox) renderQueue();
}

function playerMenu(t) {
  openSheet((close) => {
    const run = (fn) => () => { close(); fn(); };
    const items = [
      h('button', { class: 'action', onclick: run(() => addToPlaylistSheet([t])) }, icon('playlistAdd'), 'Добавить в плейлист'),
      h('button', { class: 'action', onclick: run(() => startRadio(t)) }, icon('radio'), 'Радио по треку'),
    ];
    const k = artistKey(t);
    if (t.source !== 'local' && k) items.push(h('button', { class: 'action', onclick: run(() => { closePlayer(); nav.go(routes.artist(k, t.artist)); }) }, icon('user'), 'К исполнителю'));
    items.push(h('button', { class: 'action', onclick: run(sleepSheet) }, icon('moon'), player.sleepEnd ? 'Таймер сна: включён' : 'Таймер сна'));
    if (t.permalink) {
      items.push(h('button', { class: 'action', onclick: run(async () => {
        if (navigator.share) { try { await navigator.share({ title: t.title, url: t.permalink }); } catch { /* ignore */ } }
        else { try { await navigator.clipboard.writeText(t.permalink); toast('Ссылка скопирована'); } catch { /* ignore */ } }
      }) }, icon('share'), 'Поделиться'));
      items.push(h('button', { class: 'action', onclick: run(() => window.open(t.permalink, '_blank')) }, icon('external'), 'Открыть на ' + sourceName(t)));
    }
    return items;
  });
}

function attachArtworkGestures(big, t) {
  let sx = null, dx = 0, lastTap = 0;
  big.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; dx = 0; big.style.transition = 'none'; }, { passive: true });
  big.addEventListener('touchmove', (e) => {
    if (sx == null) return;
    dx = e.touches[0].clientX - sx;
    big.style.transform = `translateX(${dx * 0.6}px)`;
  }, { passive: true });
  big.addEventListener('touchend', () => {
    big.style.transition = '';
    big.style.transform = '';
    if (dx < -90) player.next();
    else if (dx > 90) player.previous();
    else {
      const now = Date.now();
      if (now - lastTap < 300) toggleLike(t);
      lastTap = now;
    }
    sx = null;
  });
}

function attachScrub(scrub) {
  const track = scrub.querySelector('.track');
  let value = 0;
  const at = (x) => {
    const r = track.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - r.left) / r.width));
  };
  const show = () => {
    const d = player.duration;
    el.scrubFill.style.width = value * 100 + '%';
    el.tCur.textContent = formatTime(value * d);
    el.tLeft.textContent = '-' + formatTime(Math.max(0, d - value * d));
  };
  scrub.addEventListener('pointerdown', (e) => {
    el.dragging = true;
    scrub.classList.add('drag');
    scrub.setPointerCapture(e.pointerId);
    value = at(e.clientX);
    show();
  });
  scrub.addEventListener('pointermove', (e) => { if (el.dragging) { value = at(e.clientX); show(); } });
  const end = () => {
    if (!el.dragging) return;
    el.dragging = false;
    scrub.classList.remove('drag');
    player.seek(value * player.duration);
  };
  scrub.addEventListener('pointerup', end);
  scrub.addEventListener('pointercancel', end);
}

/** Average artwork colour → dark gradient background (falls back to a hue from the title). */
function applyBackground(t) {
  const fallback = () => {
    const hue = Math.round(Genre.hue(t.artist + t.title) * 360);
    setBg(`hsl(${hue} 45% 28%)`);
  };
  const setBg = (c) => { if (el.bg) el.bg.style.background = `linear-gradient(180deg, ${c} 0%, ${c} 35%, #000 100%)`; };
  fallback();
  const url = trackArt(t, false);
  if (!url) return;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 16, 16);
      const d = ctx.getImageData(0, 0, 16, 16).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4;
      const [hh, s, l] = rgbToHsl(r / n, g / n, b / n);
      const sat = s < 0.08 ? s : Math.min(0.75, Math.max(0.3, s * 1.2));
      const light = Math.min(0.4, Math.max(0.16, l * 0.8));
      if (player.current?.id === t.id) setBg(`hsl(${Math.round(hh * 360)} ${Math.round(sat * 100)}% ${Math.round(light * 100)}%)`);
    } catch { /* tainted canvas: keep fallback */ }
  };
  img.src = url;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let hh = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    hh = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hh /= 6;
  }
  return [hh, s, l];
}

// ---------- Lyrics ----------

let ly = null; // { trackId, lines, nodes, box, active, userUntil }

function lyricsPanel(t) {
  const box = h('div', { class: 'center-msg' }, h('div', { class: 'spinner' }), 'Ищу текст…');
  const holder = h('div', { style: { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column' } }, box);
  ly = null;
  getLyrics(t).then((r) => {
    if (player.current?.id !== t.id || mode !== 'lyrics') return;
    if (r.type === 'synced') put(holder, syncedView(t, r.lines));
    else if (r.type === 'plain') put(holder, h('div', { class: 'lyrics-plain' }, h('div', { class: 'lyrics-note' }, 'Текст без синхронизации'), r.text));
    else if (r.type === 'instrumental') put(holder, h('div', { class: 'center-msg' }, h('b', null, 'Инструментал'), 'В этом треке нет слов — просто слушай.'));
    else put(holder, h('div', { class: 'center-msg' }, h('b', null, 'Текст не найден'), 'Для этого трека пока нет текста в базе LRCLIB.'));
  });
  return holder;
}

function syncedView(t, lines) {
  const box = h('div', { class: 'lyrics' });
  const nodes = lines.map((line) => {
    const n = line.text
      ? h('p', { class: 'ly' }, line.text)
      : h('p', { class: 'ly gap' }, h('i'), h('i'), h('i'));
    n.addEventListener('click', () => {
      player.seek(line.time);
      if (!player.playing) player.resume();
      ly.userUntil = 0;
      box.classList.remove('free');
      syncLyrics(true);
    });
    return n;
  });
  box.append(h('div', { class: 'pad-top' }), ...nodes, h('div', { class: 'pad-bottom' }));
  ly = { trackId: t.id, lines, nodes, box, active: -2, userUntil: 0 };
  const userScroll = () => { ly.userUntil = Date.now() + 3000; box.classList.add('free'); };
  box.addEventListener('touchstart', userScroll, { passive: true });
  box.addEventListener('wheel', userScroll, { passive: true });
  requestAnimationFrame(() => syncLyrics(true));
  return box;
}

function syncLyrics(force) {
  if (!ly || !ly.box.isConnected || player.current?.id !== ly.trackId) return;
  const pos = player.position;
  let active = -1;
  for (let i = 0; i < ly.lines.length; i++) { if (ly.lines[i].time <= pos + 0.25) active = i; else break; }
  const userScrolling = Date.now() < ly.userUntil;
  if (!userScrolling && ly.box.classList.contains('free')) { ly.box.classList.remove('free'); force = true; }

  // breathing dots in instrumental gaps
  const cur = ly.lines[active];
  if (cur && !cur.text) {
    const next = ly.lines[active + 1]?.time ?? cur.time + 5;
    const p = Math.min(1, Math.max(0, (pos - cur.time) / Math.max(0.1, next - cur.time)));
    const pulse = 1 + 0.06 * Math.sin(p * Math.PI * 8);
    const dots = ly.nodes[active];
    dots.style.transform = `scale(${pulse})`;
    [...dots.children].forEach((d, i) => {
      const f = Math.min(1, Math.max(0, p * 3 - i));
      d.style.opacity = 0.3 + 0.7 * f;
      d.style.transform = `scale(${0.85 + 0.3 * f})`;
    });
  }

  if (active === ly.active && !force) return;
  ly.active = active;
  ly.nodes.forEach((n, i) => {
    const dist = i - active;
    n.classList.toggle('active', i === active);
    n.classList.toggle('past', dist < 0);
    n.style.setProperty('--b', active < 0 ? '0px' : Math.min(Math.abs(dist) * 0.8, 3) + 'px');
    if (i !== active && n.classList.contains('gap')) {
      n.style.transform = '';
      [...n.children].forEach((d) => { d.style.opacity = ''; d.style.transform = ''; });
    }
  });
  if (!userScrolling && active >= 0) {
    const node = ly.nodes[active];
    const target = node.offsetTop - ly.box.clientHeight * 0.22;
    ly.box.scrollTo({ top: Math.max(0, target), behavior: force ? 'auto' : 'smooth' });
  }
}

// ---------- Queue ----------

function queuePanel() {
  el.queueBox = h('div', { class: 'queue' });
  renderQueue();
  return el.queueBox;
}

function renderQueue() {
  const up = player.upcoming;
  put(el.queueBox, 
    h('h3', null, 'Далее ', player.source ? h('small', null, '· ' + player.source) : null),
    up.length ? null : h('div', { style: { color: 'rgba(255,255,255,.6)' } }, 'Дальше включатся похожие треки'),
    up.map((t, i) => h('div', { class: 'q-row' },
      h('div', { onclick: () => player.jumpToUpcoming(i) }, art(trackArt(t), 44, 6)),
      h('div', { class: 'meta', onclick: () => player.jumpToUpcoming(i) }, h('div', { class: 't' }, t.title), h('div', { class: 'a' }, t.artist)),
      i > 0 ? h('button', { class: 'icon-btn small', 'aria-label': 'Выше', onclick: () => player.moveUpcoming(i, -1) }, icon('up')) : h('span', { style: { width: '44px' } }),
      h('button', { class: 'icon-btn small', 'aria-label': 'Убрать', onclick: () => player.removeUpcoming(i) }, icon('close')))));
}
