/*
 * Spotify Soloist's local events, for the hub (Soloist plan, step 2).
 *
 * Soloist (soloist/soloist.sh) plays Spotify on the Pi as the speaker
 * "Home Hub". It has a small WebSocket on 127.0.0.1 (SOLOIST_WS_PORT, default
 * 8099) that says at once when a song starts, pauses or changes, and what
 * comes next. The hub's container uses the host network, so it can reach it.
 *
 * This file keeps one connection open (and tries again, slower and slower,
 * when Soloist is not there) and boils the events down to:
 *   { connected, loggedIn, active, status, uri, title, artist, upcoming }
 *   status    'idle' | 'playing' | 'paused' | 'buffering' ('' when unknown)
 *   uri       the song's Spotify URI ('' when none)
 *   upcoming  the next songs, at most 3: [{ title, artist }]
 * and calls o.changed(state, what) with what = 'status' | 'song' | 'queue'
 * | 'connect' | 'disconnect' | 'login' (signed in or out).
 *
 * The WebSocket has no password, so this only ever talks to 127.0.0.1. Logs
 * plain lines only: connected or not, never a song.
 *
 * Node 22 (its built-in WebSocket), no npm packages. o.WebSocket replaces
 * it in tests.
 */
'use strict';

const MAX_UPCOMING = 3;
const RETRY_MS = [2000, 5000, 15000, 30000, 60000];
const STATUSES = ['idle', 'playing', 'paused', 'buffering'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');

function cleanText(v, max) {
  const t = str(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return Array.from(t).slice(0, max).join('');
}

// SOLOIST_WS_PORT from pi/.env (the same setting soloist.sh reads), else 8099.
// SOLOIST_EVENTS=off turns the link off.
function configFromEnv(env) {
  const e = env || {};
  const p = Number(str(e.SOLOIST_WS_PORT).trim() || 8099);
  const port = Number.isInteger(p) && p > 0 && p < 65536 ? p : 8099;
  return { enabled: str(e.SOLOIST_EVENTS).trim().toLowerCase() !== 'off', url: 'ws://127.0.0.1:' + port };
}

// A Soloist entity (track, episode...) as { uri, title, artist }.
function readItem(item) {
  if (!isObj(item)) return { uri: '', title: '', artist: '' };
  const d = isObj(item.decorations) ? item.decorations : {};
  const name = isObj(d.identity) ? d.identity.name : '';
  let artist = (Array.isArray(d.creators) ? d.creators : [])
    .map((c) => c && isObj(c.decorations) && isObj(c.decorations.identity) ? cleanText(c.decorations.identity.name, 80) : '')
    .filter(Boolean).join(', ');
  if (!artist && isObj(d.parent) && isObj(d.parent.entity)) {
    // An episode names its show as the parent.
    const pd = d.parent.entity.decorations;
    artist = isObj(pd) && isObj(pd.identity) ? cleanText(pd.identity.name, 120) : '';
  }
  const uri = str(item.uri);
  return { uri: /^spotify:[a-z]+:[A-Za-z0-9]{1,64}$/.test(uri) ? uri : '', title: cleanText(name, 200), artist: cleanText(artist, 120) };
}

function readUpcoming(list) {
  return (Array.isArray(list) ? list : []).map((q) => readItem(isObj(q) ? q.item : null))
    .filter((x) => x.title).slice(0, MAX_UPCOMING).map((x) => ({ title: x.title, artist: x.artist }));
}

function blank() {
  return { connected: false, loggedIn: false, active: false, status: '', uri: '', title: '', artist: '', upcoming: [] };
}

function createLink(opt) {
  const o = opt || {};
  const cfg = o.config || configFromEnv({});
  const log = o.log || (() => {});
  const changed = o.changed || (() => {});
  const WS = o.WebSocket || (typeof WebSocket === 'function' ? WebSocket : null);
  const retry = o.retryMs || RETRY_MS;
  let st = blank();
  let ws = null;
  let timer = null;
  let tries = 0;
  let closed = false;
  let everConnected = false;
  let lostLogged = false;

  function emit(what) { try { changed(state(), what); } catch (e) { /* the hub logs its own trouble */ } }

  function setSong(item) {
    const it = readItem(item);
    if (it.uri === st.uri && it.title === st.title && it.artist === st.artist) return false;
    st.uri = it.uri; st.title = it.title; st.artist = it.artist;
    return true;
  }

  function setStatus(s) {
    const v = STATUSES.indexOf(s) >= 0 ? s : '';
    if (v === st.status) return false;
    st.status = v;
    return true;
  }

  function send(msg) {
    try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); } catch (e) { /* closed under us */ }
  }

  function askQueue() { send({ type: 'command', command: 'get_queue', limit: MAX_UPCOMING }); }

  function ask() {
    send({ type: 'command', command: 'get_state' });
    askQueue();
  }

  function onMessage(text) {
    let m;
    try { m = JSON.parse(String(text)); } catch (e) { return; }
    if (!isObj(m)) return;
    switch (m.type) {
      case 'auth_state': {
        const was = st.loggedIn;
        st.loggedIn = m.logged_in === true;
        const wasActive = st.active;
        st.active = m.is_active === true;
        if (st.loggedIn && !was) ask();
        if (!st.loggedIn) { setStatus(''); setSong(null); st.upcoming = []; }
        if (st.loggedIn !== was) emit('login');
        // Home Hub taking over a song already playing is a start here too.
        else if (st.loggedIn && st.active !== wasActive) emit('status');
        return;
      }
      case 'playback_state': {
        const wasActive = st.active;
        if (typeof m.is_active === 'boolean') st.active = m.is_active;
        const song = setSong(m.item);
        const status = setStatus(m.status);
        if (song) { emit('song'); askQueue(); }
        if (status || st.active !== wasActive) emit('status');
        return;
      }
      case 'track_changed':
        // The queue may not be pushed on a song change: ask, so Up next is
        // never the song now playing.
        if (setSong(m.item)) { emit('song'); askQueue(); }
        return;
      case 'playback_changed':
        if (setStatus(m.status)) emit('status');
        return;
      case 'device_changed':
        if (typeof m.is_active === 'boolean' && m.is_active !== st.active) { st.active = m.is_active; emit('status'); }
        return;
      case 'queue_changed': {
        const up = readUpcoming(m.upcoming);
        if (JSON.stringify(up) === JSON.stringify(st.upcoming)) return;
        st.upcoming = up;
        emit('queue');
        return;
      }
      default:
        // position_sync, volume_changed, command_result, error...: not needed yet
    }
  }

  function connect() {
    timer = null;
    if (closed || !WS) return;
    let sock;
    try { sock = new WS(cfg.url); } catch (e) { return later(); }
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      tries = 0;
      st.connected = true;
      lostLogged = false;
      log('soloist: connected to its local events');
      everConnected = true;
      emit('connect');
    };
    sock.onmessage = (ev) => { if (ws === sock) onMessage(ev && ev.data); };
    sock.onerror = () => { /* onclose follows */ };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      const was = st.connected;
      st = blank();
      if (was) { log('soloist: events link closed, trying again'); emit('disconnect'); }
      else if (!everConnected && !lostLogged) { log('soloist: no local events yet (is the soloist service running?), trying again'); lostLogged = true; }
      later();
    };
  }

  function later() {
    if (closed || timer) return;
    const ms = retry[Math.min(tries, retry.length - 1)];
    tries += 1;
    timer = setTimeout(connect, ms);
    if (timer.unref) timer.unref();
  }

  function state() {
    return { connected: st.connected, loggedIn: st.loggedIn, active: st.active, status: st.status, uri: st.uri, title: st.title, artist: st.artist, upcoming: st.upcoming.slice() };
  }

  return {
    start() {
      if (!cfg.enabled) { log('soloist: events link off (SOLOIST_EVENTS=off)'); return; }
      if (!WS) { log('soloist: this Node has no WebSocket; events link off'); return; }
      connect();
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      const s = ws;
      ws = null;
      try { if (s) s.close(); } catch (e) { /* already closed */ }
    },
    state: state,
    // Is Home Hub the speaker playing (or paused on) this Spotify song id?
    plays(trackId) {
      if (!st.connected || !st.loggedIn || !st.active || !st.uri) return false;
      if (st.status !== 'playing' && st.status !== 'paused' && st.status !== 'buffering') return false;
      const id = str(trackId);
      return !!id && (st.uri === id || st.uri.split(':').pop() === id);
    },
    // Asks Soloist to pause (the Pi's speaker went away). True when the
    // command was sent: connected, signed in, Home Hub the active speaker,
    // and playing or about to. Soloist mirrors the account's playback on
    // other speakers too (Echo, phone, browser): those are never paused.
    pause() {
      if (!st.connected || !st.loggedIn || !st.active || (st.status !== 'playing' && st.status !== 'buffering')) return false;
      if (!ws || ws.readyState !== 1) return false;
      send({ type: 'command', command: 'pause' });
      return true;
    },
    _message: onMessage
  };
}

module.exports = { configFromEnv: configFromEnv, readItem: readItem, readUpcoming: readUpcoming, createLink: createLink, MAX_UPCOMING: MAX_UPCOMING };
