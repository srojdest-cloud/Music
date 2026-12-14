// Boot, routing, tabs.
import { h, icon, bus, toast, put } from './util.js';
import { library } from './store.js';
import { api, auth } from './sc.js';
import { engine } from './reco.js';
import { player } from './player.js';
import { initPlayerView } from './playerview.js';
import {
  HomeView, SearchView, LibraryView, LikesView, HistoryView, TracksView, MixView, MoodView, GenreView,
  ArtistView, ScPlaylistView, UserPlaylistView, LocalFilesView, TasteView, SettingsView, OnboardingView, CodeView,
} from './views.js';

library.api = api;
player.radioProvider = (t) => engine.radio(t);

const view = document.getElementById('view');
const tabsEl = document.getElementById('tabs');
const scrollPos = new Map();
let current = null;
let currentHash = null;
let activeTab = 'home';
let loginError = null;

const TABS = [
  { id: 'home', label: 'Главная', icon: 'home' },
  { id: 'search', label: 'Поиск', icon: 'search' },
  { id: 'library', label: 'Медиатека', icon: 'library' },
];

function renderTabs() {
  put(tabsEl, ...TABS.map((t) => h('button', {
    class: 'tab' + (activeTab === t.id ? ' active' : ''),
    onclick: () => {
      if (location.hash === '#/' + t.id) window.scrollTo({ top: 0, behavior: 'smooth' });
      activeTab = t.id;
      location.hash = '#/' + t.id;
    },
  }, icon(t.icon), t.label)));
}

function parseRoute() {
  const parts = (location.hash.replace(/^#\/?/, '') || 'home').split('/').map((p) => decodeURIComponent(p));
  return parts;
}

function build(parts) {
  const [name, a, b] = parts;
  switch (name) {
    case 'home': return HomeView();
    case 'search': return SearchView();
    case 'library': return LibraryView();
    case 'likes': return LikesView();
    case 'history': return HistoryView();
    case 'local': return LocalFilesView();
    case 'taste': return TasteView();
    case 'settings': return SettingsView();
    case 'tracks': return TracksView(a);
    case 'mix': return MixView(a);
    case 'mood': return MoodView(a);
    case 'genre': return GenreView(a);
    case 'artist': return ArtistView(a, b || '');
    case 'scplaylist': return ScPlaylistView(a, b || '');
    case 'playlist': return UserPlaylistView(a);
    default: return HomeView();
  }
}

function render() {
  if (currentHash) scrollPos.set(currentHash, window.scrollY);
  current?.cleanup?.();

  if (!auth.configured || !auth.loggedIn) {
    document.body.classList.add('no-tabs');
    current = OnboardingView(loginError);
    put(view, current);
    currentHash = null;
    return;
  }
  document.body.classList.remove('no-tabs');
  const parts = parseRoute();
  if (TABS.some((t) => t.id === parts[0])) activeTab = parts[0];
  renderTabs();
  current = build(parts);
  put(view, current);
  currentHash = location.hash;
  const y = scrollPos.get(currentHash) || 0;
  window.scrollTo(0, y);
}

async function handleLoginRedirect() {
  const q = new URLSearchParams(location.search);
  const clean = () => history.replaceState(null, '', location.pathname + (location.hash || '#/home'));
  if (q.get('error')) {
    loginError = 'SoundCloud отклонил вход: ' + (q.get('error_description') || q.get('error'));
    clean();
    return true;
  }
  const code = q.get('code');
  const state = q.get('state');
  if (!code || !state) return true;
  if (auth.canComplete(state)) {
    try {
      await auth.completeLogin(code, state);
      toast('Вход выполнен');
    } catch (e) {
      loginError = e.message;
    }
    clean();
    return true;
  }
  // Opened in a separate browser window that cannot see the app's storage: hand the code over manually.
  document.body.classList.add('no-tabs');
  put(view, CodeView(code, state));
  return false;
}

async function boot() {
  player.init();
  initPlayerView();
  bus.on('message', (m) => toast(m));
  bus.on('auth', () => { loginError = null; render(); if (auth.loggedIn) engine.refresh(false); });
  library.loadLocalArt();
  const proceed = await handleLoginRedirect();
  if (!proceed) return;
  window.addEventListener('hashchange', render);
  if (!location.hash) history.replaceState(null, '', location.pathname + '#/home');
  render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
