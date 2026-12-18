// Queue-based player on one <audio> element with lock-screen controls (Media Session).
import { library, idb, settings } from './store.js';
import { catalog, isPlayable, artworkUrl } from './catalog.js';
import { bus, shuffled } from './util.js';

const HLS_JS = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.15/dist/hls.min.js';
const URL_TTL = 8 * 60 * 1000;

// 0.1 s of silence, used to unlock audio on iOS within a tap.
const SILENT_WAV = (() => {
  const n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, str) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  let bin = '';
  new Uint8Array(buf).forEach((b) => { bin += String.fromCharCode(b); });
  return 'data:audio/wav;base64,' + btoa(bin);
})();

let hlsLoader = null;
function loadHlsJs() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsLoader) {
    hlsLoader = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = HLS_JS;
      s.onload = () => resolve(window.Hls);
      s.onerror = () => reject(new Error('hls.js не загрузился'));
      document.head.append(s);
    });
  }
  return hlsLoader;
}

export const player = {
  audio: null,
  queue: [],
  index: 0,
  playing: false,
  buffering: false,
  shuffle: false,
  repeat: 'off', // off | all | one
  source: '',
  sleepEnd: null,
  radioProvider: null,

  _hls: null,
  _objectUrl: null,
  _token: 0,
  _loading: false,
  _extending: false,
  _failures: 0,
  _listened: 0,
  _lastPos: null,
  _unshuffled: [],
  _urls: new Map(),
  _sleepTimer: null,

  _unlocked: false,

  get current() { return this.queue[this.index] || null; },
  get upcoming() { return this.queue.slice(this.index + 1); },
  get position() { return this.audio && Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0; },
  get duration() {
    const d = this.audio?.duration;
    return Number.isFinite(d) && d > 0 ? d : this.current?.durationSec || 0;
  },

  init() {
    const a = new Audio();
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    document.body.append(a);
    this.audio = a;

    a.addEventListener('playing', () => { if (a.src === SILENT_WAV) return; this.buffering = false; this.playing = true; this.changed(); this.updatePosition(); });
    a.addEventListener('pause', () => { if (!this._loading && !this._extending && a.src !== SILENT_WAV) { this.playing = false; this.changed(); } });
    a.addEventListener('waiting', () => { this.buffering = true; this.changed(); });
    a.addEventListener('loadedmetadata', () => { this.changed(); this.updatePosition(); });
    a.addEventListener('ended', () => { if (a.src !== SILENT_WAV) this.onEnded(); });
    a.addEventListener('error', () => {
      if (this._loading || !this.current || !a.src || a.src === SILENT_WAV) return;
      this.fail(this.current, 'ошибка воспроизведения');
    });
    a.addEventListener('timeupdate', () => {
      const pos = a.currentTime;
      if (!a.paused && this._lastPos != null) {
        const d = pos - this._lastPos;
        if (d > 0 && d < 2) this._listened += d;
      }
      this._lastPos = pos;
      // Resolve the next stream URL ahead of time so the switch is instant (needed in the background on iOS).
      if (pos > 5 && this.queue[this.index + 1]) this.prefetch(this.queue[this.index + 1]);
    });

    const ms = navigator.mediaSession;
    if (ms) {
      const on = (action, fn) => { try { ms.setActionHandler(action, fn); } catch { /* unsupported */ } };
      on('play', () => this.resume());
      on('pause', () => this.pause());
      on('previoustrack', () => this.previous());
      on('nexttrack', () => this.next());
      on('seekto', (e) => this.seek(e.seekTime));
      on('seekbackward', null);
      on('seekforward', null);
    }
  },

  changed() {
    document.body.classList.toggle('is-playing', this.playing);
    bus.emit('player');
  },

  /**
   * iOS only lets an <audio> element start after a tap. Stream URLs are resolved asynchronously,
   * so the element is "unlocked" with a silent clip inside the tap itself.
   */
  unlock() {
    if (this._unlocked) return;
    this._unlocked = true;
    const a = this.audio;
    if (a.src) return;
    a.src = SILENT_WAV;
    const p = a.play();
    if (p && p.catch) p.then(() => { if (a.src === SILENT_WAV) a.pause(); }).catch(() => { this._unlocked = false; });
  },

  // ---------- public controls ----------

  /** shuffled: true → shuffle on, random start; false → shuffle off; null → keep mode. */
  play(tracks, startAt = 0, source = '', shuffledMode = null) {
    const playable = tracks.filter(isPlayable);
    if (!playable.length) { bus.emit('message', 'Эти треки недоступны для воспроизведения.'); return; }
    this.unlock();
    const tapped = tracks[startAt];
    let start = tapped ? Math.max(0, playable.findIndex((t) => t.id === tapped.id)) : 0;
    this.recordListen();
    this._unshuffled = playable;
    if (shuffledMode !== null) this.shuffle = shuffledMode;
    if (this.shuffle) {
      const rest = playable.slice();
      if (shuffledMode === true) start = Math.floor(Math.random() * rest.length);
      const [first] = rest.splice(start, 1);
      this.queue = [first, ...shuffled(rest)];
      this.index = 0;
    } else {
      this.queue = playable;
      this.index = start;
    }
    this.source = source;
    this._failures = 0;
    this.load(true);
  },

  toggle() { this.playing ? this.pause() : this.resume(); },

  resume() {
    if (!this.current) return;
    this.unlock();
    if ((!this.audio.src || this.audio.src === SILENT_WAV) && !this._loading) { this.load(true, this.position); return; }
    this.playing = true;
    this.audio.play().catch(() => { this.playing = false; this.changed(); });
    this.changed();
  },

  pause() {
    this.audio.pause();
    this.playing = false;
    this.changed();
  },

  next() { this.advance(false); },

  previous() {
    if (this.position > 3 || this.index === 0) { this.seek(0); return; }
    this.recordListen();
    this.index--;
    this.load(true);
  },

  seek(sec) {
    if (!Number.isFinite(sec)) return;
    this._lastPos = null;
    try { this.audio.currentTime = Math.max(0, sec); } catch { /* not seekable yet */ }
    this.updatePosition();
    bus.emit('seek');
  },

  toggleShuffle() {
    const cur = this.current;
    this.shuffle = !this.shuffle;
    if (cur) {
      if (this.shuffle) {
        const others = this.queue.filter((_, i) => i !== this.index);
        this.queue = [cur, ...shuffled(others)];
        this.index = 0;
      } else {
        const base = this._unshuffled.length ? this._unshuffled : this.queue;
        const i = base.findIndex((t) => t.id === cur.id);
        if (i >= 0) { this.queue = base.slice(); this.index = i; } else { this.queue = [cur, ...base]; this.index = 0; }
      }
    }
    this.changed();
  },

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this.changed();
  },

  playNext(t) {
    if (!isPlayable(t)) return;
    if (!this.current) { this.play([t]); return; }
    this.queue.splice(this.index + 1, 0, t);
    this._unshuffled.push(t);
    this.changed();
  },

  addToQueue(t) {
    if (!isPlayable(t)) return;
    if (!this.current) { this.play([t]); return; }
    this.queue.push(t);
    this._unshuffled.push(t);
    this.changed();
  },

  jumpToUpcoming(offset) {
    const target = this.index + 1 + offset;
    if (!this.queue[target]) return;
    this.recordListen();
    this.index = target;
    this.load(true);
  },

  removeUpcoming(offset) {
    const target = this.index + 1 + offset;
    if (!this.queue[target]) return;
    this.queue.splice(target, 1);
    this.changed();
  },

  moveUpcoming(offset, delta) {
    const from = this.index + 1 + offset;
    const to = from + delta;
    if (!this.queue[from] || !this.queue[to] || to <= this.index) return;
    const [item] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, item);
    this.changed();
  },

  setSleepTimer(minutes) {
    clearTimeout(this._sleepTimer);
    if (!minutes) { this.sleepEnd = null; this.changed(); return; }
    this.sleepEnd = Date.now() + minutes * 60000;
    this._sleepTimer = setTimeout(() => { this.pause(); this.sleepEnd = null; this.changed(); }, minutes * 60000);
    this.changed();
  },

  // ---------- loading ----------

  async prefetch(t) {
    if (!t || t.source === 'local') return;
    const c = this._urls.get(t.id);
    if (c && (c.pending || Date.now() - c.at < URL_TTL)) return;
    this._urls.set(t.id, { pending: true, at: Date.now() });
    try {
      const info = catalog.streamUrl(t);
      this._urls.set(t.id, { ...info, at: Date.now() });
    } catch {
      this._urls.delete(t.id);
    }
  },

  async resolve(t) {
    const c = this._urls.get(t.id);
    if (c && !c.pending && Date.now() - c.at < URL_TTL) return c;
    const info = catalog.streamUrl(t);
    this._urls.set(t.id, { ...info, at: Date.now() });
    return info;
  },

  detachSource() {
    if (this._hls) { this._hls.destroy(); this._hls = null; }
    if (this._objectUrl) { URL.revokeObjectURL(this._objectUrl); this._objectUrl = null; }
  },

  async load(autoplay, startSec = 0) {
    const t = this.current;
    if (!t) return;
    const token = ++this._token;
    this._loading = true;
    this._listened = 0;
    this._lastPos = null;
    this.buffering = true;
    if (autoplay) this.playing = true;
    this.updateMetadata();
    this.changed();
    try {
      let src;
      let hls = false;
      if (t.source === 'local') {
        const blob = await idb.get('files', t.localKey);
        if (!blob) throw new Error('файл не найден');
        if (token !== this._token) return;
        this.detachSource();
        this._objectUrl = URL.createObjectURL(blob);
        src = this._objectUrl;
      } else {
        const info = await this.resolve(t);
        if (token !== this._token) return;
        this.detachSource();
        src = info.url;
        hls = info.hls;
      }
      const a = this.audio;
      const nativeHls = a.canPlayType('application/vnd.apple.mpegurl') !== '';
      if (hls && !nativeHls) {
        const Hls = await loadHlsJs();
        if (token !== this._token) return;
        if (Hls && Hls.isSupported()) {
          this._hls = new Hls();
          this._hls.attachMedia(a);
          this._hls.loadSource(src);
          this._hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal && token === this._token) this.fail(t, 'ошибка потока'); });
        } else {
          a.src = src;
        }
      } else {
        a.src = src;
      }
      if (startSec > 0) {
        a.addEventListener('loadedmetadata', () => { try { a.currentTime = startSec; } catch { /* ignore */ } }, { once: true });
      }
      this._loading = false;
      this._failures = 0;
      if (autoplay) {
        await a.play().catch((e) => {
          if (token !== this._token) return;
          // iOS blocks autoplay without a tap: show the play button instead of an error.
          if (e && e.name === 'NotAllowedError') { this.playing = false; this.buffering = false; this.changed(); }
          else throw e;
        });
      } else {
        this.buffering = false;
        this.changed();
      }
    } catch (e) {
      if (token === this._token) this.fail(t, e?.message || 'ошибка');
    }
  },

  fail(t, reason) {
    this._loading = false;
    this._failures++;
    this._urls.delete(t.id);
    bus.emit('message', `Не удалось включить «${t.title}». ${reason}`);
    if (this._failures < 4 && this.index + 1 < this.queue.length) {
      this.index++;
      this.load(true);
    } else {
      this.playing = false;
      this.buffering = false;
      this.changed();
    }
  },

  onEnded() {
    if (this.repeat === 'one') {
      this.recordListen();
      this.audio.currentTime = 0;
      this.audio.play().catch(() => {});
      return;
    }
    this.advance(true);
  },

  advance(automatic) {
    this.recordListen();
    if (this.index + 1 < this.queue.length) {
      this.index++;
      this.load(true);
    } else if (this.repeat === 'all' && this.queue.length) {
      this.index = 0;
      this.load(true);
    } else if (settings.autoplay && this.current) {
      this.extendWithRadio(this.current);
    } else if (automatic) {
      this.pause();
      this.seek(0);
    }
  },

  /** Endless listening: when the queue runs out, continue with similar tracks. */
  async extendWithRadio(from) {
    if (this._extending || !this.radioProvider) { this.pause(); return; }
    this._extending = true;
    this.buffering = true;
    this.changed();
    let more = [];
    try { more = await this.radioProvider(from); } catch { more = []; }
    this._extending = false;
    const existing = new Set(this.queue.map((t) => t.id));
    const fresh = more.filter((t) => isPlayable(t) && !existing.has(t.id)).slice(0, 25);
    if (!fresh.length) { this.buffering = false; this.pause(); return; }
    this.queue.push(...fresh);
    this._unshuffled.push(...fresh);
    if (!this.source.startsWith('Радио')) this.source = 'Радио: похожие треки';
    this.index++;
    this.load(true);
  },

  recordListen() {
    const t = this.current;
    if (t && this._listened >= 1) library.recordPlay(t, this._listened, this.duration);
    this._listened = 0;
  },

  // ---------- lock screen ----------

  updateMetadata() {
    const t = this.current;
    const ms = navigator.mediaSession;
    if (!ms || !t || typeof MediaMetadata === 'undefined') return;
    const art = artworkUrl(t, true, library.localArtUrls);
    ms.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist,
      album: this.source || 'Drift',
      artwork: art ? [{ src: art, sizes: '500x500', type: 'image/jpeg' }] : [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  },

  updatePosition() {
    const ms = navigator.mediaSession;
    if (!ms || !ms.setPositionState) return;
    const d = this.duration;
    if (!(d > 0)) return;
    try { ms.setPositionState({ duration: d, position: Math.min(this.position, d), playbackRate: 1 }); } catch { /* ignore */ }
  },
};
