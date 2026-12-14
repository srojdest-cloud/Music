// Screens. Each view returns a DOM element; async data fills in place.
import { h, icon, plural, gradient, toast, Genre, bus, copyText, formatTime, put } from './util.js';
import { library, settings, saveSettings } from './store.js';
import { api, auth } from './sc.js';
import { engine, MOODS } from './reco.js';
import { player } from './player.js';
import { clearLyricsCache } from './lyrics.js';
import {
  nav, routes, art, trackArt, mosaic, trackRow, trackList, collectionHead, topbar, largeTitle,
  sectionHead, banner, loading, promptSheet, confirmSheet, sleepSheet,
} from './ui.js';

export const GENRES = [
  ['Hip-hop', 'hip-hop'], ['Электроника', 'electronic'], ['House', 'house'], ['Techno', 'techno'],
  ['Drum & Bass', 'drum & bass'], ['Lo-fi', 'lofi'], ['Pop', 'pop'], ['R&B', 'r&b'],
  ['Rock', 'rock'], ['Indie', 'indie'], ['Phonk', 'phonk'], ['Ambient', 'ambient'],
  ['Trap', 'trap'], ['Deep House', 'deep house'], ['Dubstep', 'dubstep'], ['Jazz', 'jazz'],
  ['Soul', 'soul'], ['Classical', 'classical'], ['Metal', 'metal'], ['Reggaeton', 'reggaeton'],
];

const dateSuffix = () => new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });

function savePlaylistAction(name, tracks) {
  return () => {
    const p = library.createPlaylist(name, tracks);
    toast(`Сохранено: «${p.name}»`);
  };
}

/** Appends "load more" behaviour to a track list when the user scrolls near its end. */
function infiniteTracks(container, state, source) {
  const render = () => {
    put(container, trackList(state.tracks, source));
    if (state.next) {
      const sentinel = h('div', { style: { height: '1px' } });
      container.append(sentinel);
      const io = new IntersectionObserver(async (entries) => {
        if (!entries[0].isIntersecting || state.busy || !state.next) return;
        state.busy = true;
        io.disconnect();
        container.append(loading());
        try {
          const page = await api.nextTracks(state.next);
          const known = new Set(state.tracks.map((t) => t.id));
          state.tracks = [...state.tracks, ...page.tracks.filter((t) => !known.has(t.id))];
          state.next = page.tracks.length ? page.next : null;
        } catch {
          state.next = null;
        }
        state.busy = false;
        render();
      }, { rootMargin: '600px' });
      io.observe(sentinel);
    }
  };
  render();
}

// ---------- Home ----------

export function HomeView() {
  const root = h('div');
  const greet = () => {
    const hr = new Date().getHours();
    return hr >= 5 && hr < 12 ? 'Доброе утро' : hr < 18 && hr >= 12 ? 'Добрый день' : hr >= 18 && hr < 23 ? 'Добрый вечер' : 'Доброй ночи';
  };

  const render = () => {
    const recent = library.recentTracks();
    put(root, 
      largeTitle('Главная', [
        h('button', { class: 'icon-btn', 'aria-label': 'Обновить', onclick: () => engine.refresh(true) }, engine.loading ? h('div', { class: 'spinner', style: { width: '20px', height: '20px' } }) : icon('repeat')),
        h('button', { class: 'icon-btn', 'aria-label': 'Настройки', onclick: () => nav.go('#/settings') }, icon('gear')),
      ]),
      h('div', { class: 'subtitle' }, greet() + (engine.me ? ', ' + engine.me.name : '') + ' · подборки обновляются каждый день'),
      engine.error ? banner(engine.error) : null,

      h('div', { class: 'section' }, sectionHead('Миксы дня'),
        engine.mixes.length
          ? h('div', { class: 'hscroll' }, engine.mixes.map((m) => h('button', { class: 'mix-card', onclick: () => nav.go(routes.mix(m.id)) },
              h('div', { class: 'cover', style: { background: gradient(m.hue) } },
                mosaic(m.tracks, m.hue, m.icon, 168, 16), h('div', { class: 'shade' }),
                h('div', { class: 'label' }, icon(m.icon), h('span', null, m.title))),
              h('div', { class: 'sub' }, m.subtitle))))
          : engine.loading ? loading('Анализирую твой вкус…') : h('div', { class: 'hint' }, 'Лайкай треки — и здесь появятся персональные миксы.')),

      h('div', { class: 'section' }, sectionHead('Под настроение'),
        h('div', { class: 'grid2rows' }, MOODS.map((m) => h('button', { class: 'mood-card', style: { background: gradient(m.hue) }, onclick: () => nav.go(routes.mood(m.id)) },
          h('div', { class: 'glyph' }, icon(m.icon)), h('span', null, m.title))))),

      engine.recommendations.length ? h('div', { class: 'section' },
        sectionHead('Рекомендации для тебя', () => nav.openTracks('Рекомендации', engine.recommendations)),
        h('div', { class: 'rows' }, engine.recommendations.slice(0, 6).map((t, i) => trackRow(t, () => player.play(engine.recommendations, i, 'Рекомендации'))))) : null,

      recent.length ? h('div', { class: 'section' },
        sectionHead('Недавно слушал', () => nav.go('#/history')),
        h('div', { class: 'hscroll' }, recent.slice(0, 15).map((t, i) => h('button', { class: 'tile', onclick: () => player.play(recent.slice(0, 50), i, 'Недавнее') },
          art(trackArt(t, true), 136, 12), h('div', { class: 't' }, t.title), h('div', { class: 'a' }, t.artist))))) : null,

      engine.feed.length ? h('div', { class: 'section' },
        sectionHead('Новое от подписок', () => nav.openTracks('Подписки', engine.feed)),
        h('div', { class: 'rows' }, engine.feed.slice(0, 6).map((t, i) => trackRow(t, () => player.play(engine.feed, i, 'Подписки'))))) : null,
    );
  };
  render();
  const off = bus.on('engine', render);
  root.cleanup = off;
  if ((!engine.mixes.length && !engine.recommendations.length) || !engine.me) engine.refresh(false);
  return root;
}

// ---------- Search ----------

const searchState = { text: '', scope: 0, tracks: [], next: null, users: [], playlists: [] };

export function SearchView() {
  const root = h('div');
  const results = h('div');
  let timer;
  let seq = 0;

  const input = h('input', { class: 'input', type: 'text', inputmode: 'search', enterkeyhint: 'search', placeholder: 'Треки, исполнители, плейлисты', value: searchState.text, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const clear = h('button', { class: 'icon-btn small muted clear', 'aria-label': 'Очистить', onclick: () => { input.value = ''; searchState.text = ''; renderResults(); input.focus(); } }, icon('close'));

  const seg = h('div', { class: 'segmented' });
  const renderSeg = () => put(seg, ...['Треки', 'Исполнители', 'Плейлисты'].map((l, i) =>
    h('button', { class: searchState.scope === i ? 'on' : '', onclick: () => { searchState.scope = i; renderSeg(); run(); } }, l)));

  const renderResults = () => {
    clear.style.display = searchState.text ? '' : 'none';
    if (!searchState.text.trim()) {
      seg.style.display = 'none';
      put(results, 
        h('div', { class: 'section', style: { marginTop: '18px' } }, sectionHead('Жанры'),
          h('div', { class: 'genre-grid' }, GENRES.map(([title, q]) =>
            h('button', { class: 'genre-card', style: { background: gradient(Genre.hue(q)) }, onclick: () => nav.go(routes.genre(q)) }, h('span', null, title))))));
      return;
    }
    seg.style.display = '';
    if (searchState.scope === 0) {
      const box = h('div');
      infiniteTracks(box, searchState, 'Поиск: ' + searchState.text);
      put(results, searchState.tracks.length ? box : h('div', { class: 'empty' }, 'Ничего не найдено'));
    } else if (searchState.scope === 1) {
      put(results, searchState.users.length ? h('div', null, searchState.users.map((u) =>
        h('button', { class: 'list-row', onclick: () => nav.go(routes.artist(u.key, u.name)) },
          art(u.avatar ? u.avatar.replace('-large.', '-t300x300.') : null, 52, 26),
          h('div', { class: 'meta' }, h('div', { class: 't' }, u.name),
            h('div', { class: 's' }, [u.city, u.followers != null ? plural(u.followers, 'подписчик', 'подписчика', 'подписчиков') : null].filter(Boolean).join(' · ')))))) : h('div', { class: 'empty' }, 'Ничего не найдено'));
    } else {
      put(results, searchState.playlists.length ? h('div', null, searchState.playlists.map((p) =>
        h('button', { class: 'list-row', onclick: () => nav.go(routes.scPlaylist(p.key, p.name)) },
          art(p.artwork, 52),
          h('div', { class: 'meta' }, h('div', { class: 't' }, p.name),
            h('div', { class: 's' }, [p.userName, p.trackCount != null ? plural(p.trackCount, 'трек', 'трека', 'треков') : null].filter(Boolean).join(' · ')))))) : h('div', { class: 'empty' }, 'Ничего не найдено'));
    }
  };

  const run = async () => {
    const q = searchState.text.trim();
    if (!q) { renderResults(); return; }
    const my = ++seq;
    put(results, loading());
    try {
      if (searchState.scope === 0) {
        const page = await api.searchTracks(q, null, 40);
        if (my !== seq) return;
        searchState.tracks = page.tracks;
        searchState.next = page.next;
      } else if (searchState.scope === 1) {
        const users = await api.searchUsers(q);
        if (my !== seq) return;
        searchState.users = users;
      } else {
        const pls = await api.searchPlaylists(q);
        if (my !== seq) return;
        searchState.playlists = pls;
      }
      renderResults();
    } catch (e) {
      if (my === seq) put(results, banner(e.message));
    }
  };

  input.addEventListener('input', () => {
    searchState.text = input.value;
    clearTimeout(timer);
    if (!input.value.trim()) { renderResults(); return; }
    timer = setTimeout(run, 380);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); input.blur(); run(); } });

  renderSeg();
  root.append(largeTitle('Поиск'), h('div', { class: 'search-box' }, icon('search'), input, clear), seg, results);
  renderResults();
  return root;
}

// ---------- Library ----------

export function LibraryView() {
  const root = h('div');
  let scPlaylists = [];
  const render = () => {
    put(root, 
      largeTitle('Медиатека', [h('button', { class: 'icon-btn', 'aria-label': 'Настройки', onclick: () => nav.go('#/settings') }, icon('gear'))]),
      libRow('heartFill', 0.95, 'Мне нравится', plural(library.likes.length, 'трек', 'трека', 'треков'), '#/likes'),
      libRow('download', 0.38, 'Офлайн — мои файлы', plural(library.localFiles.length, 'файл', 'файла', 'файлов'), '#/local'),
      libRow('clock', 0.58, 'История', 'Недавно прослушанное', '#/history'),
      libRow('chart', 0.75, 'Твой вкус', 'Жанры, исполнители, статистика', '#/taste'),
      h('div', { class: 'section' }, sectionHead('Мои плейлисты'),
        h('button', { class: 'list-row', onclick: () => promptSheet('Новый плейлист', '', 'Создать', (n) => library.createPlaylist(n)) },
          h('div', { class: 'badge', style: { background: gradient(0.72), width: '56px', height: '56px' } }, icon('plus')),
          h('div', { class: 'meta' }, h('div', { class: 't', style: { fontWeight: 650 } }, 'Новый плейлист'))),
        library.playlists.map((p) => h('button', { class: 'list-row', onclick: () => nav.go(routes.playlist(p.id)) },
          mosaic(p.tracks, Genre.hue(p.name), 'note', 56, 8),
          h('div', { class: 'meta' }, h('div', { class: 't' }, p.name), h('div', { class: 's' }, plural(p.tracks.length, 'трек', 'трека', 'треков'))),
          icon('chev', 'chev')))),
      scPlaylists.length ? h('div', { class: 'section' }, sectionHead('Плейлисты SoundCloud'),
        scPlaylists.map((p) => h('button', { class: 'list-row', onclick: () => nav.go(routes.scPlaylist(p.key, p.name)) },
          art(p.artwork, 56),
          h('div', { class: 'meta' }, h('div', { class: 't' }, p.name), h('div', { class: 's' }, p.trackCount != null ? plural(p.trackCount, 'трек', 'трека', 'треков') : '')),
          icon('chev', 'chev')))) : null,
    );
  };
  render();
  const offs = [bus.on('playlists', render), bus.on('likes', render), bus.on('local', render)];
  root.cleanup = () => offs.forEach((f) => f());
  api.myPlaylists().then((l) => { scPlaylists = l; render(); }).catch(() => {});
  return root;
}

function libRow(ic, hue, title, sub, hash) {
  return h('button', { class: 'list-row', onclick: () => nav.go(hash) },
    h('div', { class: 'badge', style: { background: gradient(hue) } }, icon(ic)),
    h('div', { class: 'meta' }, h('div', { class: 't' }, title), h('div', { class: 's' }, sub)),
    icon('chev', 'chev'));
}

// ---------- Collections ----------

export function LikesView() {
  const root = h('div');
  let filter = '';
  const list = h('div');
  const renderList = () => {
    const q = filter.trim().toLowerCase();
    const shown = q ? library.likes.filter((t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q)) : library.likes;
    put(list, 
      library.likes.length ? trackList(shown, 'Мне нравится') : h('div', { class: 'empty' }, 'Ставь ♡ трекам — они появятся здесь и в твоём аккаунте SoundCloud.'));
  };
  const input = h('input', { class: 'input', type: 'search', placeholder: 'Найти в любимых', oninput: (e) => { filter = e.target.value; renderList(); } });
  const render = () => {
    put(root, 
      topbar('Мне нравится', [h('button', { class: 'icon-btn', 'aria-label': 'Обновить', onclick: sync }, icon('repeat'))]),
      collectionHead({ title: 'Мне нравится', tracks: library.likes, hue: 0.95, glyph: 'heartFill' }),
      h('div', { style: { padding: '6px 16px' } }, input),
      list);
    renderList();
  };
  const sync = async () => {
    toast('Синхронизирую лайки…');
    try { await library.syncLikes(); engine.rebuildProfile(); toast('Готово'); } catch (e) { toast(e.message); }
  };
  render();
  root.cleanup = bus.on('likes', render);
  return root;
}

export function HistoryView() {
  const tracks = library.recentTracks();
  return h('div', null, topbar('История'),
    tracks.length ? trackList(tracks, 'История') : h('div', { class: 'empty' }, 'Здесь появятся треки, которые ты слушал.'));
}

export function TracksView(key) {
  const entry = nav.tempLists.get(key);
  const title = entry?.title || 'Треки';
  const tracks = entry?.tracks || [];
  return h('div', null, topbar(title),
    collectionHead({ title, tracks, hue: Genre.hue(title), onSave: savePlaylistAction(title, tracks) }),
    trackList(tracks, title));
}

export function MixView(id) {
  const mix = engine.mixes.find((m) => m.id === id);
  if (!mix) return h('div', null, topbar('Микс'), h('div', { class: 'empty' }, 'Микс обновился — вернись на главную.'));
  return h('div', null, topbar(mix.title),
    collectionHead({ title: mix.title, subtitle: mix.subtitle, tracks: mix.tracks, hue: mix.hue, glyph: mix.icon, onSave: savePlaylistAction(`${mix.title} · ${dateSuffix()}`, mix.tracks) }),
    trackList(mix.tracks, mix.title));
}

export function MoodView(id) {
  const mood = MOODS.find((m) => m.id === id);
  const root = h('div');
  if (!mood) return root;
  let tracks = engine.moodTracks[mood.id] || [];
  let busy = false;
  const render = () => put(root, 
    topbar(mood.title, [h('button', { class: 'icon-btn', 'aria-label': 'Другая подборка', onclick: () => load(true) }, icon('repeat'))]),
    collectionHead({ title: mood.title, subtitle: mood.subtitle, tracks, hue: mood.hue, glyph: mood.icon, source: 'Настроение: ' + mood.title, onSave: savePlaylistAction(`${mood.title} · ${dateSuffix()}`, tracks) }),
    busy && !tracks.length ? loading('Подбираю треки…') : trackList(tracks, mood.title));
  const load = async (force) => {
    busy = true;
    if (force) toast('Собираю новую подборку…');
    render();
    tracks = await engine.tracksForMood(mood, force);
    busy = false;
    render();
  };
  render();
  if (!tracks.length) load(false);
  return root;
}

export function GenreView(genre) {
  const title = GENRES.find(([, q]) => q === genre)?.[0] || Genre.display(genre);
  const root = h('div');
  const state = { tracks: [], next: null };
  const list = h('div', null, loading());
  const head = h('div');
  root.append(topbar(title), head, list);
  head.append(collectionHead({ title, subtitle: 'Популярное в жанре', tracks: [], hue: Genre.hue(genre) }));
  api.searchTracks(genre, genre, 50).then((page) => {
    state.tracks = page.tracks.sort((a, b) => (b.playbackCount || 0) - (a.playbackCount || 0));
    state.next = page.next;
    put(head, collectionHead({ title, subtitle: 'Популярное в жанре', tracks: state.tracks, hue: Genre.hue(genre) }));
    infiniteTracks(list, state, title);
  }).catch((e) => put(list, banner(e.message)));
  return root;
}

export function ArtistView(key, name) {
  const root = h('div');
  const state = { tracks: [], next: null };
  let user = null;
  const head = h('div');
  const list = h('div', null, loading());
  const renderHead = () => {
    const display = user?.name || name;
    put(head, h('div', { class: 'collection-head' },
      art(user?.avatar ? user.avatar.replace('-large.', '-t500x500.') : null, 150, 75),
      h('h2', null, display),
      user?.followers != null ? h('div', { class: 'sub' }, plural(user.followers, 'подписчик', 'подписчика', 'подписчиков')) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', disabled: !state.tracks.length, onclick: () => player.play(state.tracks, 0, display, false) }, icon('play'), 'Слушать'),
        h('button', { class: 'btn', disabled: !state.tracks.length, onclick: async () => {
          const seed = state.tracks[0];
          toast('Собираю радио…');
          const similar = await engine.radio(seed);
          player.play([seed, ...similar], 0, 'Радио: ' + display, false);
        } }, icon('radio'), 'Радио')),
      user?.description ? h('div', { class: 'info', style: { marginTop: '12px', maxHeight: '5.2em', overflow: 'hidden' } }, user.description) : null,
      user?.permalink ? h('a', { class: 'text-btn', href: user.permalink, target: '_blank', rel: 'noopener', style: { marginTop: '6px' } }, 'Открыть в SoundCloud') : null));
  };
  root.append(topbar(name), head, list);
  renderHead();
  api.user(key).then((u) => { user = u; renderHead(); }).catch(() => {});
  api.userTracks(key).then((page) => {
    state.tracks = page.tracks;
    state.next = page.next;
    renderHead();
    infiniteTracks(list, state, name);
  }).catch((e) => put(list, banner(e.message)));
  return root;
}

export function ScPlaylistView(key, title) {
  const root = h('div');
  const body = h('div', null, loading());
  root.append(topbar(title), body);
  (async () => {
    try {
      let page = await api.playlistTracks(key);
      const all = [...page.tracks];
      while (all.length < 500 && page.next) {
        page = await api.nextTracks(page.next);
        if (!page.tracks.length) break;
        all.push(...page.tracks);
      }
      put(body, 
        collectionHead({ title, subtitle: 'Плейлист SoundCloud', tracks: all, hue: Genre.hue(title), onSave: savePlaylistAction(title, all) }),
        trackList(all, title));
    } catch (e) {
      put(body, banner(e.message));
    }
  })();
  return root;
}

export function UserPlaylistView(id) {
  const root = h('div');
  let editing = false;
  const render = () => {
    const p = library.playlist(id);
    if (!p) { put(root, topbar('Плейлист'), h('div', { class: 'empty' }, 'Плейлист удалён')); return; }
    const rows = editing
      ? h('div', null, p.tracks.map((t, i) => h('div', { class: 'row' },
          art(trackArt(t), 44),
          h('div', { class: 'meta' }, h('div', { class: 't' }, t.title), h('div', { class: 'a' }, h('span', null, t.artist))),
          h('button', { class: 'icon-btn small', disabled: i === 0, onclick: () => library.moveInPlaylist(id, i, i - 1) }, icon('up')),
          h('button', { class: 'icon-btn small', disabled: i === p.tracks.length - 1, onclick: () => library.moveInPlaylist(id, i, i + 1) }, icon('down')),
          h('button', { class: 'icon-btn small', style: { color: '#FF6B6B' }, onclick: () => library.removeFromPlaylist(id, i) }, icon('trash')))))
      : (p.tracks.length ? trackList(p.tracks, p.name) : h('div', { class: 'empty' }, 'Добавляй треки через ··· → «Добавить в плейлист».'));
    put(root, 
      topbar(p.name, [
        h('button', { class: 'text-btn', onclick: () => { editing = !editing; render(); } }, editing ? 'Готово' : 'Изменить'),
      ]),
      collectionHead({ title: p.name, tracks: p.tracks, hue: Genre.hue(p.name) }),
      h('div', { class: 'btn-row', style: { padding: '0 16px', marginTop: '4px' } },
        h('button', { class: 'btn ghost', onclick: () => promptSheet('Название плейлиста', p.name, 'Сохранить', (n) => library.renamePlaylist(id, n)) }, icon('edit'), 'Переименовать'),
        h('button', { class: 'btn ghost', onclick: () => confirmSheet(`Удалить «${p.name}»?`, 'Удалить плейлист', () => { library.deletePlaylist(id); nav.back(); }) }, icon('trash'), 'Удалить')),
      h('div', { style: { height: '10px' } }),
      rows);
  };
  render();
  root.cleanup = bus.on('playlists', render);
  return root;
}

// ---------- Offline files ----------

export function LocalFilesView() {
  const root = h('div');
  const fileInput = h('input', { type: 'file', accept: 'audio/*', multiple: true, style: { display: 'none' } });
  let busy = false;
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    if (!files.length) return;
    busy = true;
    render();
    const n = await library.importFiles(files);
    busy = false;
    render();
    toast(n ? 'Добавлено: ' + plural(n, 'файл', 'файла', 'файлов') : 'Не удалось импортировать файлы');
  });
  const render = () => {
    const files = library.localFiles;
    const mb = (library.localBytes() / 1048576).toFixed(1);
    put(root, 
      topbar('Офлайн'),
      h('div', { class: 'card', style: { marginTop: '8px' } },
        h('div', { style: { fontWeight: 700, fontSize: '17px' } }, 'Свои аудиофайлы — без интернета'),
        h('div', { class: 'info', style: { color: 'var(--muted)', fontSize: '14px', margin: '6px 0 14px' } },
          'Импортируй mp3, m4a, wav и другие файлы из «Файлов» или iCloud Drive. Они хранятся внутри Drift и играют офлайн, их можно добавлять в плейлисты, а тексты подтянутся автоматически.'),
        h('button', { class: 'btn primary block', disabled: busy, onclick: () => fileInput.click() }, busy ? h('div', { class: 'spinner', style: { width: '18px', height: '18px' } }) : icon('plus'), busy ? 'Импортирую…' : 'Импортировать файлы')),
      fileInput,
      files.length ? h('div', { class: 'section', style: { marginTop: '18px' } },
        h('div', { class: 'btn-row', style: { padding: '0 16px', marginTop: '0' } },
          h('button', { class: 'btn', onclick: () => player.play(files, 0, 'Мои файлы', false) }, icon('play'), 'Слушать'),
          h('button', { class: 'btn', onclick: () => player.play(files, 0, 'Мои файлы', true) }, icon('shuffle'), 'Перемешать')),
        h('div', { class: 'hint', style: { margin: '14px 0 4px' } }, `${plural(files.length, 'файл', 'файла', 'файлов')} · ${mb} МБ`),
        h('div', { class: 'rows' }, files.map((t, i) => {
          const row = trackRow(t, () => player.play(files, i, 'Мои файлы'));
          row.insertBefore(h('button', { class: 'icon-btn small muted', 'aria-label': 'Удалить', onclick: (e) => {
            e.stopPropagation();
            confirmSheet(`Удалить «${t.title}» с устройства?`, 'Удалить файл', () => library.deleteLocal(t));
          } }, icon('trash')), row.lastChild);
          return row;
        }))) : null,
    );
  };
  render();
  root.cleanup = bus.on('local', render);
  return root;
}

// ---------- Taste ----------

export function TasteView() {
  engine.rebuildProfile();
  const p = engine.profile;
  const genres = p.topGenres.slice(0, 8);
  const maxG = genres[0]?.[1] || 0;
  const artists = p.topArtists.slice(0, 10);
  const tags = p.topTags.slice(0, 24);
  const stat = (value, label, ic, hue) => h('div', { class: 'stat', style: { background: gradient(hue) } }, icon(ic), h('b', null, value), h('span', null, label));
  return h('div', null, topbar('Твой вкус'),
    h('div', { class: 'stats', style: { marginTop: '8px' } },
      stat(String(library.likes.length), 'лайков', 'heartFill', 0.95),
      stat(String(p.playCount), 'прослушиваний', 'play', 0.58),
      stat((p.totalListen / 3600).toFixed(1), 'часов музыки', 'clock', 0.38),
      stat(String([...p.artists.values()].filter((v) => v > 0).length), 'исполнителей', 'group', 0.75)),
    p.isEmpty ? h('div', { class: 'hint', style: { marginTop: '18px' } }, 'Пока мало данных. Слушай музыку и ставь лайки — здесь появится твой музыкальный портрет.') : null,
    maxG > 0 ? h('div', { class: 'section' }, sectionHead('Любимые жанры'),
      genres.map(([g, w]) => h('button', { class: 'bar-row', onclick: () => nav.go(routes.genre(g)) },
        h('div', { class: 'l' }, h('span', null, Genre.display(g)), h('span', null, Math.round((w / maxG) * 100) + '%')),
        h('div', { class: 'bar', style: { width: Math.max(4, (w / maxG) * 100) + '%', background: gradient(Genre.hue(g)) } })))) : null,
    artists.length ? h('div', { class: 'section' }, sectionHead('Любимые исполнители'),
      artists.map((a, i) => h('button', { class: 'list-row', onclick: () => { if (a.key.startsWith('id:')) nav.go(routes.artist(a.key.slice(3), a.name)); } },
        h('b', { style: { width: '26px', color: 'var(--muted)' } }, String(i + 1)), h('div', { class: 'meta' }, h('div', { class: 't' }, a.name))))) : null,
    tags.length ? h('div', { class: 'section' }, sectionHead('Теги, которые тебе близки'),
      h('div', { class: 'chips', style: { padding: '0 16px' } }, tags.map(([t]) => h('span', { class: 'chip' }, '#' + t)))) : null,
    p.averageBpm ? h('div', { class: 'hint', style: { marginTop: '20px' } }, `Средний темп твоей музыки — ${Math.round(p.averageBpm)} BPM`) : null,
    h('div', { class: 'card', style: { marginTop: '22px', color: 'var(--muted)', fontSize: '13.5px' } },
      h('div', { style: { color: 'var(--text)', fontWeight: 650, marginBottom: '6px' } }, 'Как работают рекомендации'),
      'Drift строит профиль вкуса прямо на телефоне: лайки дают самый сильный сигнал, дослушанные треки — средний, пропущенные в первые 30 секунд — отрицательный. Свежие действия весят больше старых. Кандидатов приложение берёт из «похожих треков» SoundCloud для твоих любимых песен и из любимых жанров, а затем ранжирует по совпадению жанров, тегов, исполнителей, темпа и тому, сколько раз трек всплывал у разных источников. Одного исполнителя в подборке не больше двух треков.'));
}

// ---------- Settings & onboarding ----------

function credentialsForm(onSaved) {
  const id = h('input', { class: 'input', value: settings.clientId, placeholder: 'Client ID', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const secret = h('input', { class: 'input', type: 'password', value: settings.clientSecret, placeholder: 'Client Secret', autocomplete: 'off' });
  const proxy = h('input', { class: 'input', value: settings.proxy, placeholder: 'https://drift-proxy.твой-логин.workers.dev', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const redirect = auth.redirectUri();
  return h('div', { class: 'steps' },
    h('div', { style: { fontWeight: 700, fontSize: '17px' } }, 'Ключ SoundCloud API'),
    h('div', { class: 'step' }, h('b', null, '1'), h('span', null, 'Открой soundcloud.com/you/apps и зарегистрируй приложение (или открой уже созданное).')),
    h('div', { class: 'step' }, h('b', null, '2'), h('span', null, 'В поле Redirect URI укажи адрес этой страницы:')),
    h('div', { class: 'copy-box' }, h('span', { class: 'mono' }, redirect),
      h('button', { class: 'text-btn', onclick: async () => { await copyText(redirect); toast('Скопировано'); } }, 'Копировать')),
    h('div', { class: 'step' }, h('b', null, '3'), h('span', null, 'Вставь Client ID и Client Secret:')),
    id, secret,
    h('details', null, h('summary', null, 'Прокси (если вход или поиск не работают)'),
      h('div', { class: 'field', style: { marginTop: '10px' } },
        h('label', null, 'Адрес своего Cloudflare Worker из README. Оставь пустым, если всё работает.'), proxy)),
    h('button', { class: 'btn primary block', onclick: () => {
      const newId = id.value.trim(), newSecret = secret.value.trim();
      if (!newId || !newSecret) { toast('Нужны Client ID и Client Secret'); return; }
      if (newId !== settings.clientId || newSecret !== settings.clientSecret) auth.logout();
      saveSettings({ clientId: newId, clientSecret: newSecret, proxy: proxy.value.trim() });
      toast('Сохранено');
      onSaved?.();
    } }, 'Сохранить'),
    h('div', { class: 'info', style: { color: 'var(--dim)', fontSize: '12.5px' } }, 'Ключи хранятся только на этом устройстве.'));
}

export async function startLogin() {
  try {
    const url = await auth.authorizeUrl();
    location.href = url;
  } catch (e) {
    toast(e.message);
  }
}

/** Accepts "code|state" or a full redirect URL copied from the login window. */
export async function completeFromPaste(text) {
  const raw = (text || '').trim();
  let code, state;
  if (raw.includes('code=')) {
    const q = new URLSearchParams(raw.slice(raw.indexOf('?') + 1));
    code = q.get('code');
    state = q.get('state');
  } else if (raw.includes('|')) {
    [code, state] = raw.split('|');
  }
  if (!code || !state) { toast('Не похоже на код входа'); return; }
  try {
    await auth.completeLogin(code.trim(), state.trim());
    toast('Вход выполнен');
  } catch (e) {
    toast(e.message);
  }
}

export function OnboardingView(error) {
  const root = h('div', { class: 'onboard' });
  const render = () => {
    const paste = h('input', { class: 'input', placeholder: 'Код входа', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    put(root, 
      h('img', { class: 'logo', src: 'icons/icon-192.png', alt: '' }),
      h('div', null, h('h1', null, 'Drift'), h('p', null, 'Вся музыка SoundCloud, миксы дня, подборки под настроение и тексты песен.')),
      error ? banner(error) : null,
      auth.configured ? h('div', { class: 'steps' },
        h('div', null, 'Ключи сохранены. Осталось войти в свой аккаунт SoundCloud.'),
        h('button', { class: 'btn primary block', onclick: startLogin }, 'Войти через SoundCloud'),
        h('details', null, h('summary', null, 'После входа открылось окно с кодом?'),
          h('div', { class: 'field', style: { marginTop: '10px' } },
            h('label', null, 'Скопируй код в том окне, закрой его и вставь сюда.'),
            paste,
            h('div', { class: 'btn-row', style: { marginTop: '4px' } },
              h('button', { class: 'btn', onclick: async () => { try { paste.value = await navigator.clipboard.readText(); } catch { toast('Вставь код вручную'); } } }, icon('paste'), 'Из буфера'),
              h('button', { class: 'btn primary', onclick: () => completeFromPaste(paste.value) }, 'Войти'))))) : null,
      h('div', { class: 'card', style: { margin: '0' } }, credentialsForm(render)),
      !isStandalone() ? h('div', { class: 'card', style: { margin: '0', color: 'var(--muted)', fontSize: '14px' } },
        h('div', { style: { color: 'var(--text)', fontWeight: 650, marginBottom: '6px' } }, 'Установка на iPhone'),
        'В Safari нажми «Поделиться» → «На экран Домой». Drift откроется как обычное приложение, без адресной строки.') : null,
    );
  };
  render();
  root.cleanup = bus.on('settings', render);
  return root;
}

export function CodeView(code, state) {
  const value = code + '|' + state;
  return h('div', { class: 'onboard' },
    h('img', { class: 'logo', src: 'icons/icon-192.png', alt: '' }),
    h('div', null, h('h1', null, 'Почти готово'),
      h('p', null, 'Это окно не видит данные приложения. Скопируй код, закрой окно, вернись в Drift и вставь код на экране входа.')),
    h('div', { class: 'copy-box' }, h('span', { class: 'mono' }, value.slice(0, 18) + '…')),
    h('button', { class: 'btn primary block', onclick: async () => { await copyText(value); toast('Код скопирован'); } }, icon('copy'), 'Скопировать код'),
    h('div', { class: 'info', style: { color: 'var(--dim)', fontSize: '13px' } }, 'Код действует несколько минут.'));
}

export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export function SettingsView() {
  const root = h('div');
  const render = () => {
    const me = engine.me;
    put(root, 
      topbar('Настройки'),
      me ? h('div', { class: 'list-row', style: { marginTop: '6px' } },
        art(me.avatar ? me.avatar.replace('-large.', '-t300x300.') : null, 52, 26),
        h('div', { class: 'meta' }, h('div', { class: 't', style: { fontWeight: 650 } }, me.name),
          me.followers != null ? h('div', { class: 's' }, plural(me.followers, 'подписчик', 'подписчика', 'подписчиков')) : null)) : null,
      h('button', { class: 'action danger', onclick: () => confirmSheet('Выйти из аккаунта SoundCloud?', 'Выйти', () => { player.pause(); auth.logout(); }) }, icon('close'), 'Выйти из SoundCloud'),
      h('div', { class: 'divider' }),
      h('div', { class: 'setting' },
        h('div', { class: 'meta' }, h('div', null, 'Автоплей похожих треков'), h('div', { class: 's' }, 'Когда очередь закончится, музыка продолжится')),
        h('button', { class: 'switch' + (settings.autoplay ? ' on' : ''), 'aria-label': 'Автоплей', onclick: () => { saveSettings({ autoplay: !settings.autoplay }); render(); } })),
      h('button', { class: 'setting', style: { width: '100%', textAlign: 'left' }, onclick: sleepSheet },
        h('div', { class: 'meta' }, 'Таймер сна'),
        h('span', { style: { color: 'var(--muted)' } }, player.sleepEnd ? 'до ' + new Date(player.sleepEnd).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : 'Выкл')),
      h('div', { class: 'divider' }),
      h('button', { class: 'action', onclick: () => confirmSheet('Очистить историю прослушиваний?', 'Очистить', () => { library.clearHistory(); engine.rebuildProfile(); toast('История очищена'); }) }, icon('clock'), 'Очистить историю'),
      h('button', { class: 'action', onclick: async () => { await clearLyricsCache(); toast('Кэш текстов очищен'); } }, icon('quote'), 'Очистить кэш текстов'),
      h('div', { class: 'hint', style: { margin: '4px 0 12px' } }, 'История используется для рекомендаций: дослушанные треки усиливают вкус, пропущенные — ослабляют.'),
      h('div', { class: 'card' }, credentialsForm()),
      h('div', { class: 'hint', style: { marginTop: '18px', fontSize: '12.5px' } },
        'Музыка и данные о треках предоставлены SoundCloud. Каждый трек принадлежит его автору — ссылка на оригинал есть в меню трека. Тексты песен — LRCLIB.'),
    );
  };
  render();
  const offs = [bus.on('player', () => {}), bus.on('engine', render)];
  root.cleanup = () => offs.forEach((f) => f());
  return root;
}

export { formatTime };
