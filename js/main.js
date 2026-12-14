import { HostSession, ClientSession } from './host.js';
import { joinRoom } from './net.js';
import { BUY_WINDOW_MS } from './engine.js';
import { SUITS, SUIT_SYMBOL, RANK_LABEL, cardLabel, isRed, wildTest } from './cards.js';
import { buildSet, buildRun, addCards, swapCards, wildSlotFor, fitsAnyMeld, couldBeSet, couldBeRun, arrangeRun, runValue, runPlaces, layoutRun, wildSpots } from './melds.js';
import { browserTracker, plainError } from './telemetry.js';
import { gameAwards, playerFacts } from './awards.js';
import { handPlan } from './bot.js';
import { MAX_TOUR_PLAYERS, tableRange, moveCount, movesFrom } from './tournament.js';
import { REACT_EMOJI, REACT_MORE, CHAT_MAX, CHAT_EMOJI, CHAT_SAYINGS, CHAT_IDEAS, QUICK_COUNT, SAYING_MAX, cleanChat, cleanSaying, isEmojiOnly, oneEmoji, quickEmoji,
  quickSayings } from './chat.js';
import { ROUNDS, roundCfg, contractText, DEFAULT_OPTIONS, MAX_PLAYERS, SET_MIN, RUN_MIN, MIN_DECKS, MAX_DECKS, decksFor, BOT_LEVELS, botLevelFor,
  DEALS, callsOn, PRESETS, rulesOf, rulesIn, rulesChanged, cleanRules, cleanRulesName, RULES_NAME_MAX } from './rules.js';

const $app = document.getElementById('app');
const $toasts = document.getElementById('toasts');
// The feedback relay (a Google Apps Script web app; see relay/README.md). Changing it here points the form elsewhere.
const FEEDBACK_URL = 'https://script.google.com/macros/s/AKfycbyIxTgLEeY2Z56joKHSOuLphUA7TJJlJ2DYlxmQAgKAFojiI6bwOuPIHpoEMhBYmPN8/exec';
const FEEDBACK_PHOTOS = 3;
// The release this page is, stamped in by the deploy step (scripts/stamp.mjs); absent when served straight from the repo
const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || null;
const APP_RELEASED = document.querySelector('meta[name="app-released"]')?.content || null;
// an update reload arrives with ?v=<release> on the address (see reloadIfIdle); tidy it away
if (new URLSearchParams(location.search).has('v')) {
  const u = new URL(location.href);
  u.searchParams.delete('v');
  history.replaceState(null, '', u);
}

// ---------- local storage helpers ----------
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem('shanghai.' + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('shanghai.' + k, JSON.stringify(v));
    } catch {}
  },
};
let clientId = store.get('clientId');
if (!clientId) store.set('clientId', (clientId = Math.random().toString(36).slice(2) + Date.now().toString(36)));

// Anonymous usage stats (js/telemetry.js, TELEMETRY.md). ?notrack on the address turns them off on this device for
// good (the owner's own phones), ?track turns them back on. Never sent from a local copy or with ?debug.
{
  const q = new URLSearchParams(location.search);
  if (q.has('notrack')) store.set('noTrack', true);
  if (q.has('track')) store.set('noTrack', false);
}
const stats = browserTracker({ version: APP_VERSION, off: store.get('noTrack', false) || new URLSearchParams(location.search).has('debug') });

const ui = {
  session: null,
  snap: null,
  name: store.get('name', ''),
  joinCode: (new URLSearchParams(location.search).get('join') || '').toUpperCase(),
  selected: new Set(),
  order: [],
  fresh: new Set(),
  myTurn: false, // whether it was your turn at the last snapshot
  staged: [],
  armed: false,
  modal: null,
  wildPrompt: null,
  handRound: null,
  lastSeq: null,
  lastTurnKey: null,
  lastErrSeq: null,
  homeError: null,
  sound: store.get('sound', true),
  cardBack: store.get('cardBack', 'purple'),
  sortDesc: store.get('sortDesc', false),
  drag: null,
  pendingRender: false,
  swiping: false, // the hand is being swiped down (redraws wait, like during a drag)
  tour: null, // the step of the first-game tour being shown
  tip: null, // the one-time tip being shown (a key of TIPS)
  fbPhotos: [], // feedback photos, shrunk to JPEG data URLs
  crop: null, // the photo being fitted to the card back: { src, w, h, s, x, y } (see cropSheet)
  swallowClick: false, // set when a drag ends, so the click the browser sends after it isn't taken as a tap
  drawTo: null, // where in the hand a card being drawn by dragging should go
  afterDraw: null, // a discard dragged onto a group or pile, to play once it's in your hand
  chatOpen: false, // the chat sheet (#chat-sheet) is showing
  chatDraft: '', // what was in the chat's text box when it closed
  chatPopups: store.get('chatPopups', true), // Settings › Chat pop-ups: messages pop up under the sender's tile
  chatPops: [], // messages popped up right now: { m, until, open }
  chatMore: 0, // messages that didn't fit as pop-ups (more than two at once), shown as "+3 more"
  chatTipAt: 0, // when someone else's message last arrived, for the one-time chat tip
  quickEmoji: quickEmoji(store.get('quickEmoji')), // your quick reactions in the chat (Settings › Quick reactions)
  quickSayings: quickSayings(store.get('quickSayings')),
  chatNote: null, // a line in the chat only you see, when a message of yours didn't go: { text, after: message id }
  rulesEdit: null, // the lobby's saved rules, in their own sheet (#rules-sheet): { kind: 'save' }, { kind: 'rename', key } or { kind: 'remove', key }
  quickEdit: null, // changing one in its own sheet (#quick-sheet): { kind: 'emoji', i }, { kind: 'saying', i } or { kind: 'saying' } to add
  sayingDrag: null, // moving a saying in Settings by its dots (startSayingDrag)
  revealQuick: false, // Settings opened from the chat's Edit: scroll to the quick reactions
  chatTab: 'table', // Tables (BETA): the chat tab you're on, 'table' or 'all' (pop-ups follow it)
  moveSeat: null, // Tables (BETA): the lobby seat the host is moving to another table
  nextTab: 'tables', // Tables (BETA): between rounds, 'mine' (your table's round), 'tables' (next round's) or 'standings'
  nextFor: null, // the round nextTab was last picked for
  tableSeen: null, // the round whose results you saw at your own table while others played on
};

// card back colors you can pick in Settings (the CSS for each lives in style.css)
const CARD_BACKS = [
  ['purple', 'Purple'],
  ['red', 'Red'],
  ['blue', 'Blue'],
  ['green', 'Green'],
  ['yellow', 'Yellow'],
  ['black', 'Black'],
];
// 'photo' is your own picture (Settings › New photo), kept on this device only and never sent to other players
function applyCardBack() {
  const photo = ui.cardBack === 'photo' && store.get('cardPhoto');
  document.documentElement.dataset.back = photo ? 'photo' : ui.cardBack === 'photo' ? 'purple' : ui.cardBack;
  if (photo) document.documentElement.style.setProperty('--back-photo', `url("${photo}")`);
  else document.documentElement.style.removeProperty('--back-photo');
}
applyCardBack();

// ---------- add to home screen ----------
// Opened from a home screen icon, the game gets its own storage that phones don't clear after a week away.
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// the room the clock and battery take at the top of an iPhone home screen app, where the page runs up behind them
// (0 in a browser tab and held sideways); things placed by hand keep below it
let safeProbe;
function safeTop() {
  if (!safeProbe) {
    safeProbe = document.createElement('div');
    safeProbe.style.cssText = 'position: fixed; top: 0; height: var(--safe-top); visibility: hidden; pointer-events: none';
    document.body.appendChild(safeProbe);
  }
  return safeProbe.offsetHeight;
}
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(navigator.userAgent);
let installPrompt = null; // Chrome on Android hands us its own install prompt
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  render();
});
const canAddToHome = () => !isStandalone() && (isIOS || isAndroid || !!installPrompt);

async function addToHome() {
  if (!installPrompt) {
    ui.modal = 'install';
    return render();
  }
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => null);
  installPrompt = null;
  render();
}

function installModal() {
  const steps = isIOS
    ? `<ol><li>Tap the <b>Share</b> button (the square with an arrow). In Safari it's at the bottom of the screen.</li>
        <li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>.</li></ol>`
    : `<ol><li>Tap the browser menu (<b>⋮</b> at the top right in Chrome).</li>
        <li>Tap <b>Add to Home screen</b> or <b>Install app</b>.</li><li>Tap <b>Add</b> or <b>Install</b>.</li></ol>`;
  return wrapModal(
    'Add to your home screen',
    `<div class="rules"><p>Then Shanghai opens like an app, full screen, and your phone keeps your settings and your saved game.</p>${steps}
    <p class="muted">From then on, open the game from the new icon.${isIOS ? " The first time, you'll type your name again." : ''}</p></div>`
  );
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- sound ----------
let audio;
function beep(freqs, dur = 0.12) {
  if (!ui.sound) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    let t = audio.currentTime;
    for (const f of freqs) {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      o.type = 'triangle';
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + dur);
      t += dur * 0.8;
    }
  } catch {}
}

// ---------- toasts ----------
// During a game, messages show briefly in the activity box under the deck; elsewhere they float.
// loud: shown even over "Your turn" (like who just bought the card you let go)
// longer messages stay up long enough to read
function toast(text, bad = false, ms = Math.max(3000, String(text).length * 45), loud = false) {
  if (ui.snap && ui.snap.view) {
    if (bad) trackRefused(text);
    ui.flash = { text, bad, loud, until: Date.now() + ms };
    clearTimeout(ui.flashTimer);
    ui.flashTimer = setTimeout(render, ms + 30);
    render();
    return;
  }
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = text;
  $toasts.appendChild(el);
  while ($toasts.children.length > 2) $toasts.firstChild.remove();
  setTimeout(() => el.remove(), ms);
}
function shout(text) {
  const el = document.createElement('div');
  el.className = 'shout';
  el.innerHTML = `<span>${esc(text)}</span>`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1700);
}

// ---------- cards ----------
function cardHTML(c, { sm = false, cls = '', attrs = '', isWild } = {}) {
  const size = sm ? ' sm' : '';
  if (c.r === 0)
    return `<div class="card joker${size} ${cls}" ${attrs}><span class="tl">★</span><span class="mid">JOKER</span></div>`;
  const wild = isWild && isWild(c) ? '<span class="wildmark">WILD</span>' : '';
  return `<div class="card${isRed(c) ? ' red' : ''}${size} ${cls}" ${attrs}><span class="tl">${RANK_LABEL[c.r]}<small>${SUIT_SYMBOL[c.s]}</small></span><span class="mid">${SUIT_SYMBOL[c.s]}</span>${wild}</div>`;
}

// ---------- loader ----------
// A card in your own card back that keeps flipping over to a random card. loaderHTML() goes anywhere something is
// waiting; each time the card's back comes round again, the animationiteration listener below deals a new face.
function loaderCard(prev) {
  let c;
  do {
    const r = Math.floor(Math.random() * 14); // 0 is a joker, now and then
    c = { r, s: r ? SUITS[Math.floor(Math.random() * 4)] : 'J' };
  } while (prev && c.r === prev.r && c.s === prev.s);
  return c;
}

function loaderFaceHTML(c) {
  return cardHTML(c, { cls: 'loader-side loader-face', attrs: `data-card="${c.r}${c.s}"` });
}

// Every loader flips in step with the clock, so one that's drawn again picks up where the last one was.
const LOADER_FLIP_MS = 1800;
const LOADER_RE = /<!--loader-->.*?<!--\/loader-->/g;

function loaderHTML(label = 'Waiting…') {
  const delay = -(Date.now() % LOADER_FLIP_MS);
  return `<!--loader--><div class="loader" role="img" aria-label="${esc(label)}"><div class="loader-flip" style="animation-delay:${delay}ms"><div class="card-back loader-side"></div>${loaderFaceHTML(loaderCard())}</div></div><!--/loader-->`;
}

document.addEventListener('animationiteration', (e) => {
  if (e.animationName !== 'loader-flip') return;
  const face = e.target.querySelector('.loader-face');
  const [, r, s] = (face?.dataset.card || '').match(/^(\d+)(\w)$/) || [];
  face?.insertAdjacentHTML('afterend', loaderFaceHTML(loaderCard(r && { r: +r, s })));
  face?.remove();
});

// ---------- session ----------
function startSession(session) {
  if (ui.session) ui.session.close();
  ui.allGames = false;
  ui.session = session;
  ui.snap = null;
  ui.lastSeq = null;
  ui.handRound = null;
  ui.modal = null;
  ui.flash = null;
  ui.chatOpen = false;
  ui.chatNote = null;
  ui.chatDraft = '';
  ui.chatPops = [];
  ui.chatMore = 0;
  session.subscribe(onSnapshot);
  session.subscribeChat(onChat);
}

// Games other people host that you've joined, so the home screen can take you back in. The host's browser has the
// real game; this only remembers the room code and who was playing, as of the last time you were in it.
function joinedGames() {
  const list = store.get('joinedGames', []);
  return Array.isArray(list) ? list : [];
}

function forgetJoined(code) {
  store.set('joinedGames', joinedGames().filter((g) => g.code !== code));
}

function rememberJoined(snap) {
  const code = snap.lobby && snap.lobby.code;
  if (!code) return;
  if (snap.view && snap.view.phase === 'gameOver') return forgetJoined(code);
  const seats = snap.lobby.seats;
  const host = seats.find((s) => s.isHost);
  const entry = {
    code,
    host: host ? host.name : '',
    others: seats.filter((s, i) => !s.isHost && i !== snap.seat).map((s) => s.name),
    round: snap.view ? snap.view.round : null,
    skill: skillLabel(snap.lobby.options, seats),
    seenAt: Date.now(),
  };
  store.set('joinedGames', [entry, ...joinedGames().filter((g) => g.code !== code)]);
}

function onSnapshot(snap) {
  const prev = ui.snap;
  ui.snap = snap;
  if (ui.session instanceof ClientSession) {
    if (snap.status === 'connected') rememberJoined(snap);
    else if (snap.status === 'kicked') forgetJoined(ui.session.code);
  }
  // the host is back (or we're back in touch with them)
  if (prev && prev.view && !snap.isHost && snap.status === 'connected' && !snap.hostLeft && (prev.hostLeft || prev.status !== 'connected'))
    toast(prev.hostLeft ? `${hostName(snap)} is back` : `Back in touch with ${hostName(snap)}`);
  if (snap.toastError && snap.errSeq !== ui.lastErrSeq) {
    ui.lastErrSeq = snap.errSeq;
    toast(snap.toastError, true);
  }
  trackSnapshot(snap);
  const v = snap.view;
  // Tables (BETA): watching another table, or a new round at a new one, is a different game: its log and piles start afresh
  const t = snap.tour;
  const viewKey = t ? `${t.phase === 'tiebreak' ? 'tb' : t.round}:${t.watching ?? t.table}:${['tieVote', 'gameOver'].includes(t.phase)}` : '';
  const sameView = viewKey === ui.viewKey;
  if (!sameView) Object.assign(ui, { viewKey, lastSeq: null, meldSig: null, recentBuy: null, flyFrom: null, flyBuy: null, flights: new Map() });
  if (v) {
    syncHand(v);
    // a discard dragged onto a group or pile: play it as soon as it's in your hand
    const take = ui.afterDraw;
    if (take && v.hand.some((c) => c.id === take.id)) {
      ui.afterDraw = null;
      setTimeout(() => finishTake(take));
    }
    ui.playSeat = null;
    processLog(v);
    const added = trackMeldChanges(v);
    if (added.length && ui.playSeat != null && ui.playSeat !== v.you) queueFlights(ui.playSeat, added);
    if (sameView && prev && prev.view) noticeGoingOut(prev.view, v);
    if (t && prev && prev.tour) noticeTablesDone(prev.tour, snap);
    // a tie's draw at your table counts down the same way (Tables, BETA)
    const tie = t && t.phase === 'playing' && t.table >= 0 ? t.tables[t.table].tie : null;
    const tieLeft = tie && !tie.done && tie.seats.includes(snap.seat) && !tie.tries[tie.tries.length - 1][snap.seat] ? tie.msLeft : null;
    ui.windowDeadline = v.buyWindow ? Date.now() + v.buyWindow.msLeft : tieLeft != null ? Date.now() + tieLeft : null;
    const turnKey = `${v.round}:${v.turn}:${v.phase}`;
    if (turnKey !== ui.lastTurnKey) {
      if (v.turn !== (prev && prev.view && prev.view.turn)) ui.armed = false;
      // pick your cards back up when it's your turn or a new round is dealt
      if ((v.turn === v.you && v.phase === 'draw') || v.phase === 'ready') ui.dockCollapsed = false;
      if (v.turn === v.you && v.phase === 'draw' && ui.lastTurnKey) beep([660, 880]);
      ui.lastTurnKey = turnKey;
      ui.revealTurn = true;
    }
  }
  render();
}

// Piles that just changed (laid down, added to, joker swapped) get a short highlight.
const JUST_PLAYED_MS = 2500;
function trackMeldChanges(v) {
  const sig = new Map(v.melds.map((m) => [m.id, m.cards.map((c) => c.id).join()]));
  const prev = ui.meldSig;
  ui.meldSig = sig;
  if (!prev || prev.round !== v.round) {
    sig.round = v.round;
    return [];
  }
  sig.round = v.round;
  const changed = v.melds.filter((m) => prev.get(m.id) !== sig.get(m.id)).map((m) => m.id);
  if (!changed.length) return [];
  ui.justPlayed = { ids: new Set(changed), until: Date.now() + JUST_PLAYED_MS };
  setTimeout(render, JUST_PLAYED_MS + 50);
  // the cards that weren't on the table before, in the order the piles and their cards are in
  const before = new Set([...prev.values()].flatMap((x) => (x ? x.split(',') : [])));
  return v.melds.flatMap((m) => m.cards.map((c) => c.id)).filter((id) => !before.has(String(id)));
}

const RECENT_BUY_MS = 5000;
const recentBuy = () => (ui.recentBuy && ui.recentBuy.until > Date.now() ? ui.recentBuy.entry : null);
// Right after a buy the next card's Buy / No come up where the last ones were, so a tap meant for the card that just went
// would land on the new one: they stay off for a moment first. Only after someone else's buy (you know when you bought).
const BUY_LOCK_MS = 2000;
const buyLocked = () =>
  !!ui.recentBuy && ui.recentBuy.entry.seat !== (ui.snap && ui.snap.view && ui.snap.view.you) && Date.now() < ui.recentBuy.until - RECENT_BUY_MS + BUY_LOCK_MS;

function processLog(v) {
  if (ui.lastSeq == null || ui.lastSeq > v.seq) {
    ui.lastSeq = v.seq;
    return;
  }
  for (const e of v.log) {
    if (e.seq <= ui.lastSeq) continue;
    // someone else's discard flies from their tile to the pile (yours you just put there yourself)
    if (DISCARD_KINDS.includes(e.kind) && e.seat !== v.you) ui.flyFrom = e.seat;
    // someone's lay down, play or joker swap: their new cards fly from their tile to the piles (see onSnapshot)
    if (['laydown', 'play', 'swap'].includes(e.kind)) ui.playSeat = e.seat;
    // someone else's buy flies the other way: the card from the pile, then the extra cards from the deck, to their tile
    if (e.kind === 'buy' && e.seat !== v.you && e.card) ui.flyBuy = { seat: e.seat, card: e.card, extra: e.extra || 0 };
    // who bought stays on their tile, and leads the next card's buy question, for a few seconds
    if (e.kind === 'buy') {
      ui.recentBuy = { entry: e, until: Date.now() + RECENT_BUY_MS };
      ui.revealBuy = true;
      setTimeout(render, BUY_LOCK_MS + 30);
      setTimeout(render, RECENT_BUY_MS + 30);
    }
    if (e.kind === 'shanghai') {
      shout('SHANGHAI!');
      toast(e.text, true, 5000);
      beep([880, 660, 440], 0.16);
    } else if (e.kind === 'falsecall') {
      // the caller hears why; everyone else just hears that it missed
      toast(e.seat === v.you && e.why ? `That wasn't a Shanghai. ${e.why}` : e.text, true, 5000);
      beep([220, 180], 0.2);
    } else if (e.kind === 'latecall') {
      if (e.seat === v.you) toast(e.why, true, 5000);
    } else if (e.kind === 'win') {
      beep([523, 659, 784]);
    } else if (e.kind === 'notshanghai') {
      if (e.seat === v.you) toast(e.note, false, 5000);
    } else if (e.kind === 'buy' && e.seat === v.you) {
      // an early Buy can win the card the moment buying is allowed, so say so
      toast(e.text.replace(v.players[v.you].name, 'You'), false, 5000, true);
    } else if (['buy', 'buyreq', 'laydown', 'dead', 'swap', 'tievote'].includes(e.kind)) {
      // you already know what you just did (and "letting others buy" isn't news: the buy question or countdown says it)
      if (e.seat === v.you) continue;
      // who bought what stays up a little longer
      toast(e.text, false, e.kind === 'buy' ? 5000 : 3000, e.kind === 'buy');
    }
  }
  ui.lastSeq = v.seq;
}

function syncHand(v) {
  const ids = v.hand.map((c) => c.id);
  const idSet = new Set(ids);
  if (ui.handRound !== v.round) {
    ui.handRound = v.round;
    ui.selected.clear();
    ui.fresh.clear();
    // back in a round you left (or the phone closed the page): your hand order and staged groups as you left them
    const saved = savedHand(v.round);
    if (saved) {
      ui.sortMode = saved.sortMode || 'rank';
      ui.sortBy = saved.sortBy || (ui.sortMode === 'suit' ? 'suit' : 'rank');
      const order = saved.order.filter((id) => idSet.has(id));
      ui.order = ui.sortMode === 'manual' ? order.concat(ids.filter((id) => !order.includes(id))) : sortIds(v.hand, ui.sortMode);
      ui.staged = v.you != null && v.players[v.you].laid ? [] : saved.staged.map((g) => ({ ...g, ids: g.ids.filter((id) => idSet.has(id)) })).filter((g) => g.ids.length);
      return;
    }
    ui.sortMode = ui.sortMode || 'rank';
    ui.order = sortIds(v.hand, ui.sortMode === 'manual' ? 'rank' : ui.sortMode);
    ui.staged = [];
    return;
  }
  const known = new Set(ui.order);
  const added = ids.filter((id) => !known.has(id));
  ui.order = ui.order.filter((id) => idSet.has(id)).concat(added);
  // a card dragged in from the deck or discard pile goes where it was dropped
  if (added.length === 1 && ui.drawTo && Date.now() < ui.drawTo.until) {
    const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
    const order = ui.order.filter((id) => id !== added[0]);
    const before = order.filter((id) => !stagedIds.has(id))[ui.drawTo.index];
    order.splice(before == null ? order.length : order.indexOf(before), 0, added[0]);
    ui.order = order;
  }
  // in a hand you've arranged yourself, every other new card goes beside the cards it belongs with (by the last sort)
  const dropped = added.length === 1 && ui.drawTo && Date.now() < ui.drawTo.until;
  if (added.length && !dropped && ui.sortMode === 'manual') {
    const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
    let order = ui.order.filter((id) => !added.includes(id));
    for (const id of added) order = placeNewCard(order, id, v.hand, stagedIds);
    ui.order = order;
  }
  if (added.length) ui.drawTo = null;
  // keep the hand in the chosen order as cards come and go (unless you've arranged it by hand)
  if (ui.sortMode !== 'manual') ui.order = sortIds(v.hand, ui.sortMode);
  // the outline on the card you just got goes once your turn ends (or when you tap a card)
  const myTurn = v.you != null && v.turn === v.you && (v.phase === 'draw' || v.phase === 'play');
  if (ui.myTurn && !myTurn) ui.fresh.clear();
  ui.myTurn = myTurn;
  if (added.length) {
    ui.fresh = new Set(added);
  }
  for (const id of [...ui.selected]) if (!idSet.has(id)) ui.selected.delete(id);
  ui.staged = ui.staged.map((g) => ({ ...g, ids: g.ids.filter((id) => idSet.has(id)) })).filter((g) => g.ids.length);
  if (v.you != null && v.players[v.you].laid) ui.staged = [];
}

// Playing alone against the computer, these pop-ups pause the game (HostSession.setPaused): the computers wait and the
// buy countdown stops, so changing a setting can't cost you a buy. Games with other people never pause. In Tables (BETA)
// only your own table waits (the computers' tables play on), and watching another table pauses nothing.
const PAUSING_MODALS = ['menu', 'settings', 'scores', 'rules', 'log', 'feedback', 'cropPhoto', 'install'];
function gamePaused() {
  const s = ui.session;
  const v = ui.snap && ui.snap.view;
  const watching = ui.snap && ui.snap.tour && ui.snap.tour.watching != null;
  return !!(
    s && s.setPaused && s.canPause() && v && !watching && (v.phase === 'draw' || v.phase === 'play') && PAUSING_MODALS.includes(ui.modal)
  );
}
function syncPause() {
  const s = ui.session;
  if (!s || !s.setPaused) return;
  const on = gamePaused();
  // after this render: resuming sends a new snapshot, which renders again
  if (on !== !!s.pausedAt) queueMicrotask(() => ui.session === s && s.setPaused(gamePaused()));
}

// Your hand order and staged groups are kept on this device for each game (the host's game id, or the room code of a
// game someone else hosts), so leaving and coming back, or the phone closing the page, doesn't undo them
const HANDS_KEPT = 10;
function handGameKey() {
  return ui.session && (ui.session.gameId || ui.session.code);
}
function savedHand(round) {
  const h = store.get('hands', {})[handGameKey()];
  return h && h.round === round ? h : null;
}
function saveHand() {
  const key = handGameKey();
  const v = ui.snap && ui.snap.view;
  if (!key || !v || v.you == null || ui.handRound !== v.round) return;
  const h = { round: v.round, order: ui.order, staged: ui.staged, sortMode: ui.sortMode, sortBy: ui.sortBy };
  const json = JSON.stringify(h);
  if (json === ui.savedHandJson) return;
  ui.savedHandJson = json;
  const hands = store.get('hands', {});
  hands[key] = { ...h, at: Date.now() };
  // only the most recent games
  const keep = Object.entries(hands).sort((a, b) => b[1].at - a[1].at).slice(0, HANDS_KEPT);
  store.set('hands', Object.fromEntries(keep));
}

// Where a new card goes in a hand you've arranged: right after the nearest card of its group below it (its number when
// you last sorted by rank, its suit when by suit), else just before the nearest one above it, or between the two when
// they sit side by side; with none of its group, the same among all your cards. A joker goes beside your jokers, else at
// the right end. Low to high / high to low is followed.
function placeNewCard(order, id, hand, stagedIds) {
  const byId = new Map(hand.map((c) => [c.id, c]));
  const card = byId.get(id);
  const out = [...order];
  if (!card) return out.concat(id);
  if (card.r === 0) {
    // beside the jokers you have, else at the right end
    const jokers = out.filter((o) => byId.get(o) && byId.get(o).r === 0 && !stagedIds.has(o));
    out.splice(jokers.length ? out.indexOf(jokers[jokers.length - 1]) + 1 : out.length, 0, id);
    return out;
  }
  const how = ui.sortBy === 'suit' ? 'suit' : 'rank';
  const suitOrder = { S: 0, H: 1, C: 2, D: 3 };
  const rank = (c) => (c.r === 1 ? 14 : c.r) * (ui.sortDesc ? -1 : 1);
  const key = (c) => (how === 'rank' ? rank(c) * 10 + suitOrder[c.s] : suitOrder[c.s] * 100 + rank(c));
  const group = (c) => (how === 'rank' ? c.r : c.s);
  const others = out.filter((o) => !stagedIds.has(o)).map((o) => byId.get(o)).filter((c) => c && c.r !== 0);
  const same = others.filter((c) => group(c) === group(card));
  const list = same.length ? same : others;
  const below = list.filter((c) => key(c) <= key(card)).sort((a, b) => key(b) - key(a))[0];
  const above = list.filter((c) => key(c) > key(card)).sort((a, b) => key(a) - key(b))[0];
  if (below || above) {
    const ib = below ? out.indexOf(below.id) : -1;
    const ia = above ? out.indexOf(above.id) : -1;
    // its neighbours side by side (either way round, so a hand laid out high to low works too): between them
    const at = below && above && Math.abs(ib - ia) === 1 ? Math.max(ib, ia) : below ? ib + 1 : ia;
    out.splice(at, 0, id);
    return out;
  }
  // nothing to sit beside: before any jokers at the end
  const firstJoker = out.findIndex((o) => byId.get(o) && byId.get(o).r === 0 && !stagedIds.has(o));
  out.splice(firstJoker < 0 ? out.length : firstJoker, 0, id);
  return out;
}

function sortIds(hand, how) {
  const suitOrder = { S: 0, H: 1, C: 2, D: 3, J: 4 };
  // jokers stay at the right end either way
  const dir = ui.sortDesc ? -1 : 1;
  const byRank = (a, b) => (a.r === 0) - (b.r === 0) || dir * ((a.r === 1 ? 14 : a.r) - (b.r === 1 ? 14 : b.r));
  const cards = [...hand];
  if (how === 'rank') cards.sort((a, b) => byRank(a, b) || suitOrder[a.s] - suitOrder[b.s]);
  else cards.sort((a, b) => suitOrder[a.s] - suitOrder[b.s] || byRank(a, b));
  return cards.map((c) => c.id);
}

function send(action) {
  const res = ui.session.send(action);
  if (res && !res.ok && !res.pending) toast(res.error, true);
  return res;
}

// ---------- rendering ----------
function render() {
  if (ui.drag || ui.swiping || ui.sayingDrag) {
    ui.pendingRender = true;
    return;
  }
  // re-rendering replaces the table and pop-ups, so carry their scroll positions over
  const oldPlayers = $app.querySelector('.players');
  const playersLeft = oldPlayers ? oldPlayers.scrollLeft : null;
  const oldStaged = $app.querySelector('.staged-row');
  const stagedLeft = oldStaged ? oldStaged.scrollLeft : null;
  const oldTable = $app.querySelector('.table');
  const tableTop = oldTable ? oldTable.scrollTop : null;
  const oldChips = $app.querySelector('.rule-chips');
  const chipsLeft = oldChips ? oldChips.scrollLeft : null;
  const oldLobby = $app.querySelector('.lobby-body');
  const lobbyTop = oldLobby ? oldLobby.scrollTop : null;
  const oldModalBody = $app.querySelector('.modal-body');
  const modalTop = oldModalBody && ui.renderedModal === ui.modal ? oldModalBody.scrollTop : null;
  ui.renderedModal = ui.modal;
  const snap = ui.snap;
  let html;
  if (!ui.session || !snap) html = ui.allGames ? allGamesHTML() : homeHTML();
  else if (snap.status === 'kicked') html = messageHTML('The host removed you from the game.');
  else if (!snap.lobby) html = connectingHTML(snap);
  else if (!snap.lobby.started || !snap.view) html = lobbyHTML(snap);
  else html = gameHTML(snap);
  // a screen with a loader redraws on every retry while it waits; when only the loader would change, leave it be so the
  // card keeps flipping (and dealing new cards) instead of starting over
  const still = html.includes('<!--loader-->') ? html.replace(LOADER_RE, '') : null;
  if (still == null || still !== ui.loaderScreen || !$app.querySelector('.loader')) $app.innerHTML = html;
  ui.loaderScreen = still;
  syncFeedbackSheet();
  syncCropSheet();
  syncChatSheet();
  syncQuickSheet();
  syncRulesSheet();
  saveHand();
  syncPause();
  layoutHand();
  markTableOverflow();
  fitHomeGames();
  celebrateWin();
  const players = $app.querySelector('.players');
  if (players) {
    if (playersLeft != null) players.scrollLeft = playersLeft;
    if (ui.revealTurn) revealTurn(players, playersLeft != null);
    // whoever just bought: their tile says so, so bring it into view (at once, so the bought card flies to it)
    if (ui.revealBuy) revealTurn(players, false, '.chip.just-bought');
    ui.revealTurn = ui.revealBuy = false;
    markEdgeFade(players);
  }
  // after the tiles are scrolled back where they were, so the cards fly to and from the right place
  flyDiscard();
  flyBuy();
  flyPlays();
  burstOut();
  const staged = $app.querySelector('.staged-row');
  if (staged) {
    if (stagedLeft != null) staged.scrollLeft = stagedLeft;
    // a group you just made goes on the end; bring it into view
    if (ui.revealStaged) staged.scrollLeft = staged.scrollWidth;
    markEdgeFade(staged);
  }
  ui.revealStaged = false;
  // after the staged row's scroll is back, since the tap spots may scroll it to make room
  placeTapSpots();
  const modalBody = $app.querySelector('.modal-body');
  if (modalBody && modalTop != null) modalBody.scrollTop = modalTop;
  if (ui.revealQuick && modalBody) {
    const quick = modalBody.querySelector('#quick-chat');
    if (quick) modalBody.scrollTop = quick.offsetTop - modalBody.offsetTop - 8;
  }
  ui.revealQuick = false;
  const table = $app.querySelector('.table');
  if (table && tableTop != null) table.scrollTop = tableTop;
  const lobbyBody = $app.querySelector('.lobby-body');
  if (lobbyBody && lobbyTop != null) lobbyBody.scrollTop = lobbyTop;
  const chips = $app.querySelector('.rule-chips');
  if (chips) {
    if (chipsLeft != null) chips.scrollLeft = chipsLeft;
    markEdgeFade(chips);
  }
  markLobbyEdges();
  placePeekBar();
  placeChatPops();
  placeGuide();
}

// A faint line under the lobby's title and over its footer, only while there's more to scroll that way.
function markLobbyEdges() {
  const body = $app.querySelector('.lobby-body');
  if (!body) return;
  $app.querySelector('.lobby-head').classList.toggle('edge', body.scrollTop > 0);
  $app.querySelector('.lobby-foot').classList.toggle('edge', body.scrollTop + body.clientHeight < body.scrollHeight - 1);
}
document.addEventListener('scroll', (e) => e.target.classList?.contains('lobby-body') && markLobbyEdges(), true);
addEventListener('resize', markLobbyEdges);

// The row of player tiles scrolls sideways when it doesn't fit; bring whoever's turn it is into view.
function revealTurn(players, smooth, which = '.chip.turn') {
  const chip = players.querySelector(which);
  if (!chip) return;
  const pad = 32; // clear of the edge fade
  const left = chip.offsetLeft - pad;
  const right = chip.offsetLeft + chip.offsetWidth + pad - players.clientWidth;
  const to = left < players.scrollLeft ? left : right > players.scrollLeft ? right : null;
  if (to != null) players.scrollTo({ left: Math.max(0, to), behavior: smooth ? 'smooth' : 'auto' });
}

// sideways-scrolling rows (player tiles, staged groups) fade whichever edge has more past it
function markEdgeFade(row) {
  const max = row.scrollWidth - row.clientWidth;
  row.classList.toggle('more-left', row.scrollLeft > 1);
  row.classList.toggle('more-right', row.scrollLeft < max - 1);
}

// when the piles on the table don't all fit, shade the top edge of the deck row so it's clear there's more above it
function markTableOverflow() {
  const table = $app.querySelector('.table');
  const bottom = $app.querySelector('.bottom');
  if (table && bottom) bottom.classList.toggle('raised', table.scrollHeight > table.clientHeight + 1);
}

// "Hard" for a game with a computer seated (stand-ins too), else null: shown in the ☰ menu and on the home screen's games
function skillLabel(options, seats) {
  if (!seats || !seats.some((s) => s.bot)) return null;
  return BOT_LEVELS.find(([k]) => k === botLevelFor(options || {}))[1];
}

function namesText(names) {
  return names.length ? 'with ' + names.map(esc).join(', ') : 'no one else yet';
}

function roundText(round) {
  return round == null ? 'Not started yet' : `Round ${round + 1} of ${roundsIn(round)}`;
}

// 7, or more for a game saved when there were 11 rounds that's still in one past round 7 (it ends after that one)
function roundsIn(round) {
  return Math.max(ROUNDS.length, (round ?? 0) + 1);
}

// every game you can go back to: the ones saved on this device (yours) and the ones you joined, newest first
function yourGameRows() {
  const skill = (label) => (label ? ` · Computers: ${esc(label)}` : '');
  const hosted = HostSession.savedGames().map((s) => ({
    at: s.savedAt || 0,
    html: `<button class="ghost game-pick" data-act="resume" data-id="${esc(s.id)}">
      <b>${s.solo ? 'Against the computer' : `Room ${esc(s.lobby.code)} · you're hosting${s.tour ? ' · Tables' : ''}`}</b>
      <span>${roundText((s.tour || s.game).round)} · ${namesText(s.lobby.seats.slice(1).map((p) => p.name))}${skill(skillLabel(s.lobby.options, s.lobby.seats))}</span></button>
      <button class="ghost small game-forget" data-act="forgetGame" data-id="${esc(s.id)}" aria-label="Remove">✕</button>`,
  }));
  const joined = joinedGames().map((g) => ({
    at: g.seenAt || 0,
    html: `<button class="ghost game-pick" data-act="rejoin" data-code="${esc(g.code)}">
      <b>Room ${esc(g.code)} · ${esc(g.host)}'s game</b>
      <span>${roundText(g.round)} · ${namesText(g.others)}${skill(g.skill)}</span></button>
      <button class="ghost small game-forget" data-act="forgetJoined" data-code="${esc(g.code)}" aria-label="Remove">✕</button>`,
  }));
  return [...hosted, ...joined].sort((a, b) => b.at - a.at).map((g) => `<div class="game-row">${g.html}</div>`);
}

// On the home screen the list may be cut short (see fitHomeGames) so joining by code stays on screen
function yourGamesHTML() {
  const rows = yourGameRows();
  if (!rows.length) return '';
  return `<div class="divider">— your games —</div><div class="your-games">${rows.join('')}</div>
    <button class="ghost small view-all" data-act="viewAllGames" hidden>View all your games (${rows.length})</button>`;
}

function allGamesHTML() {
  const rows = yourGameRows();
  // removed the last one: nothing left to list
  if (!rows.length) {
    ui.allGames = false;
    return homeHTML();
  }
  return `<div class="center-screen home"><div class="panel">
    <div class="panel-head"><button class="ghost small" data-act="homeBack">‹ Back</button><b>Your games</b></div>
    <div class="your-games">${rows.join('')}</div>
  </div></div>`;
}

// Hide games from the end of the home list until the whole card fits on screen, so the home screen never scrolls.
// Your latest game always stays.
function fitHomeGames() {
  const screen = $app.querySelector('.center-screen.home');
  const list = $app.querySelector('.your-games');
  const viewAll = $app.querySelector('.view-all');
  if (!screen || !list || !viewAll) return;
  const rows = [...list.children];
  rows.forEach((r) => (r.hidden = false));
  viewAll.hidden = true;
  // the card's bottom edge, with its own padding, above the screen's bottom padding (and the iPhone's home bar)
  const room = () => screen.getBoundingClientRect().bottom - parseFloat(getComputedStyle(screen).paddingBottom);
  const card = screen.querySelector('.panel');
  const fits = () => card.getBoundingClientRect().bottom <= room() + 0.5;
  if (fits()) return;
  viewAll.hidden = false;
  for (let n = rows.length - 1; n >= 1 && !fits(); n--) rows[n].hidden = true;
  if (rows.every((r) => !r.hidden)) viewAll.hidden = true;
}

function homeHTML() {
  return `<div class="center-screen home"><div class="panel">
    <div class="title">Shanghai</div>
    <div class="title-suits">♠<span class="r">♥</span>♣<span class="r">♦</span></div>
    <div class="subtitle">Family rummy, house rules</div>
    <label class="field">Your name<input data-field="name" maxlength="20" placeholder="e.g. Grandma" value="${esc(ui.name)}" autocomplete="nickname"></label>
    ${ui.homeError ? `<div class="err">${esc(ui.homeError)}</div>` : ''}
    <button class="primary" data-act="host">Host a game for friends &amp; family</button>
    <button class="ghost" data-act="solo">Play against the computer</button>
    <div class="divider">— or join someone else's game —</div>
    <div class="row"><input data-field="joinCode" placeholder="ROOM CODE" maxlength="5" style="text-transform:uppercase;letter-spacing:3px" value="${esc(ui.joinCode)}"><button data-act="join" style="flex:none">Join</button></div>
    ${yourGamesHTML()}
    <div class="row home-links"><button class="ghost small" data-act="rules">How to play</button><button class="ghost small" data-act="modal" data-m="settings">Settings</button><button class="ghost small" data-act="modal" data-m="feedback">Feedback</button></div>
    ${canAddToHome() ? '<button class="ghost small" data-act="addToHome">Add Shanghai to your home screen</button>' : ''}
  </div></div>${ui.modal === 'rules' ? rulesModal(DEFAULT_OPTIONS) : ui.modal === 'settings' ? settingsModal() : ui.modal === 'install' ? installModal() : ''}`;
}

function messageHTML(text) {
  return `<div class="center-screen"><div class="panel"><p>${esc(text)}</p><button data-act="leave">Back to start</button></div></div>`;
}

function connectingHTML(snap) {
  const code = snap.code || ui.joinCode;
  // a game you've played in before isn't a wrong code: the host just hasn't opened it again yet
  const known = joinedGames().find((g) => g.code === code);
  const waitingForHost = snap.status === 'no-host' && known;
  const msg = waitingForHost
    ? `${esc(known.host)} needs to open this game. You'll join as soon as they do.`
    : snap.status === 'no-host'
      ? `Can't find game ${esc(code)} yet. Check the code; the host has to keep their page open. Still trying…`
      : snap.status === 'error'
        ? `Connection problem: ${esc(snap.error || '')}. Retrying…`
        : snap.status === 'slow'
          ? `Can't reach the host yet. If you're on mobile data, try Wi-Fi, or ask the host to check their connection. Still trying…`
          : 'Connecting to the game…';
  const title = waitingForHost ? `Waiting for ${esc(known.host)}…` : 'Joining…';
  return `<div class="center-screen"><div class="panel">${loaderHTML(waitingForHost ? `Waiting for ${known.host}` : 'Joining')}<div class="title" style="font-size:30px">${title}</div>${code ? `<p class="room-line">Room ${esc(code)}</p>` : ''}<p class="muted">${msg}</p><button class="ghost" data-act="leave">Cancel</button></div></div>`;
}

function optionRow(label, key, choices, opts, isHost) {
  const val = opts[key];
  if (!isHost) {
    const ch = choices.find((c) => c[0] === val);
    return `<span>${label}</span><b>${esc(ch ? ch[1] : val)}</b>`;
  }
  return `<span>${label}</span><select data-opt="${key}">${choices
    .map(([v, t]) => `<option value='${JSON.stringify(v)}' ${v === val ? 'selected' : ''}>${esc(t)}</option>`)
    .join('')}</select>`;
}

// Only shown once a computer player is seated.
function botOptionsHTML(o, isHost) {
  const level = BOT_LEVELS.find(([k]) => k === botLevelFor(o));
  return `${optionRow('Computer speed', 'botSpeed', [[0.5, 'Fast'], [1, 'Normal'], [2, 'Slow']], o, isHost)}
      ${optionRow('Computer skill', 'botLevel', BOT_LEVELS.map(([k, label]) => [k, label]), { ...o, botLevel: level[0] }, isHost)}
      <span class="muted opt-note">${esc(level[2])}</span>`;
}

const nCards = (n) => `${n} card${n === 1 ? '' : 's'}`;
// The house rules folded up in the lobby: one line with what's set, so nobody has to open them to check.
function rulesSummary(o, info) {
  const parts = [`${decksFor(o)} decks`];
  if (info) parts.unshift(info.changed ? `${info.name}, changed` : `${info.id === 'saved' ? '★ ' : ''}${info.name}`);
  if (o.deal === '10-12') parts.push('10 cards, then 12');
  parts.push(o.buyLimit ? `${o.buyLimit} buy${o.buyLimit === 1 ? '' : 's'} a round` : 'No buying');
  if (o.buyLimit) parts.push(o.buyPenalty ? `${o.buyPenalty} extra card${o.buyPenalty === 1 ? '' : 's'} a buy` : 'no extra cards a buy');
  parts.push(callsOn(o) ? `Shanghai costs ${nCards(o.shanghaiPenalty)}` : 'no Shanghai calls');
  if (o.twoClubsWild) parts.push('2♣ wild');
  if (callsOn(o) && o.falseCallPenalty) parts.push(`wrong call costs ${nCards(o.falseCallPenalty)}`);
  return parts.join(' · ');
}

// ---------- rule sets: presets and your saved rules ----------
// The lobby's House rules open with a row of chips: the presets (PRESETS in rules.js) and the rules this host saved
// on their device (`savedRules` in store, newest first). Picking one sets every rule; changing a rule after that
// makes it "Your own", which can be saved under a name. The host keeps which set the rules started from
// (lobby.rules: id, key, name, and how many rules were changed since).
const SAVED_RULES_MAX = 12;

function savedRules() {
  const list = store.get('savedRules', []);
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && typeof r.key === 'string' && cleanRulesName(r.name) && r.rules)
    .map((r) => ({ key: r.key, name: cleanRulesName(r.name), rules: cleanRules(r.rules) }))
    .slice(0, SAVED_RULES_MAX);
}

// What the lobby's rules started from, as rules: the preset for this many players, or the saved set
function lobbyBaseRules(lobby) {
  const info = lobby.rules || { id: 'default' };
  if (info.id === 'saved') return savedRules().find((r) => r.key === info.key)?.rules || rulesIn(lobby.options);
  const players = lobby.mode === 'tables' && lobby.tableCount ? Math.ceil(lobby.seats.length / lobby.tableCount) : lobby.seats.length;
  return rulesOf(PRESETS.find((p) => p.id === info.id) || PRESETS[0], players);
}

function ruleSetsHTML(lobby, isHost) {
  const info = lobby.rules || { id: 'default', name: 'Default', changed: 0 };
  const own = info.changed > 0;
  const mine = savedRules();
  const savedHere = info.id === 'saved' ? mine.find((r) => r.key === info.key) : null;
  const based = `${esc(info.name)}, with ${info.changed} change${info.changed === 1 ? '' : 's'}.`;
  if (!isHost) return `<div class="rules-from muted">${own ? based : `${info.id === 'saved' ? '★ ' : ''}${esc(info.name)}`}</div>`;
  const chip = (on, attrs, label) => `<button class="rule-chip${on ? ' on' : ''}" ${attrs} aria-pressed="${!!on}">${label}</button>`;
  const chips = [
    own ? chip(true, 'data-act="noop"', 'Your own') : '',
    // rules from a set that's no longer saved here still show what they're called
    info.id === 'saved' && !savedHere && !own ? chip(true, 'data-act="noop"', `★ ${esc(info.name)}`) : '',
    ...mine.map((r) => chip(!own && savedHere === r, `data-act="pickRules" data-key="${esc(r.key)}"`, `★ ${esc(r.name)}`)),
    ...PRESETS.map((p) => chip(!own && info.id === p.id, `data-act="pickRules" data-id="${p.id}"`, esc(p.name))),
  ].join('');
  const preset = PRESETS.find((p) => p.id === info.id);
  const note = own
    ? `<span class="muted">${based}</span>`
    : savedHere
      ? `<span class="muted">Your saved rules.</span><button class="ghost small" data-act="rulesRename" data-key="${esc(savedHere.key)}">Rename</button><button class="ghost small" data-act="rulesRemove" data-key="${esc(savedHere.key)}">Remove</button>`
      : `<span class="muted">${esc(preset ? preset.about : 'Saved rules.')}</span>`;
  return `<div class="rule-chips hscroll">${chips}</div><div class="rules-note">${note}</div>`;
}

// Under the rows: save rules you've changed (or, for a saved set you changed, update it or save a new one)
function ruleSaveHTML(lobby) {
  const info = lobby.rules || { changed: 0 };
  const savedHere = info.id === 'saved' ? savedRules().find((r) => r.key === info.key) : null;
  if (!info.changed && !(info.id === 'saved' && !savedHere)) return '';
  if (savedHere)
    return `<div class="rules-save two"><button class="ghost" data-act="rulesUpdate" data-key="${esc(savedHere.key)}">Update ${esc(savedHere.name)}</button><button class="ghost" data-act="rulesSave">★ Save as new</button></div>`;
  return '<div class="rules-save"><button class="ghost" data-act="rulesSave">★ Save these rules</button></div>';
}

function useSavedRules(r) {
  return send({ type: 'setRules', key: r.key, name: r.name, rules: r.rules });
}

// Save the lobby's rules under a name. Says why when it can't; a name already in use asks once, then replaces it.
function saveRulesAs(text) {
  const name = cleanRulesName(text);
  const list = savedRules();
  if (!name) return 'Give them a name first.';
  const same = list.find((r) => r.name.toLowerCase() === name.toLowerCase());
  const edit = ui.rulesEdit || {};
  if (edit.kind === 'rename') {
    if (same && same.key !== edit.key) return `You already have ${same.name}.`;
    const r = list.find((x) => x.key === edit.key);
    if (!r) return 'Those rules are gone.';
    r.name = name;
    store.set('savedRules', list);
    if (ui.snap?.lobby?.rules?.key === r.key) useSavedRules(r);
  } else {
    if (same && edit.replace !== same.key) {
      edit.replace = same.key;
      return `You already have ${same.name}. Tap Save again to replace it.`;
    }
    if (!same && list.length >= SAVED_RULES_MAX) return `You can keep ${SAVED_RULES_MAX}. Remove one to save another.`;
    const r = { key: same ? same.key : Math.random().toString(36).slice(2, 10), name, rules: rulesIn(ui.snap.lobby.options) };
    store.set('savedRules', [r, ...list.filter((x) => x.key !== r.key)]);
    useSavedRules(r);
  }
  ui.rulesEdit = null;
  render();
  return '';
}

function removeSavedRules(key) {
  const list = savedRules();
  store.set('savedRules', list.filter((x) => x.key !== key));
  if (ui.snap?.lobby?.rules?.key === key) send({ type: 'clearRules' });
  ui.rulesEdit = null;
  render();
}

// The name box and the Remove question live in their own sheet outside #app (like the quick reactions'), so a
// lobby update can't take the text box away mid-word
function syncRulesSheet() {
  let sheet = document.getElementById('rules-sheet');
  const lobby = ui.snap && ui.snap.lobby;
  const q = lobby && !lobby.started && ui.snap.isHost ? ui.rulesEdit : null;
  if (!q) {
    ui.rulesEdit = null;
    if (sheet) sheet.remove();
    return;
  }
  if (sheet && sheet.edit === q) return;
  if (sheet) sheet.remove();
  sheet = document.createElement('div');
  sheet.id = 'rules-sheet';
  sheet.edit = q;
  const now = q.key ? savedRules().find((r) => r.key === q.key) : null;
  const box = (value) => `<div class="quick-own"><input class="quick-input" data-field="rulesName" maxlength="${RULES_NAME_MAX}" autocomplete="off" enterkeyhint="done"
    value="${esc(value)}" placeholder="Grandma's rules" aria-label="Name"><span class="quick-count muted">${Array.from(value).length}/${RULES_NAME_MAX}</span></div>`;
  let title, body, actions;
  if (q.kind === 'remove') {
    title = `Remove ${esc(now ? now.name : 'these rules')}?`;
    body = "<p>It comes off your saved rules. Games you've already started keep their rules.</p>";
    actions = `<button class="ghost" data-act="rulesCancel">Keep</button><button class="danger" data-act="rulesRemoveYes" data-key="${esc(q.key)}">Remove</button>`;
  } else if (q.kind === 'rename') {
    title = 'Rename your rules';
    body = box(now ? now.name : '');
    actions = '<button class="ghost" data-act="rulesCancel">Cancel</button><button class="primary" data-act="rulesSaveYes">Save</button>';
  } else {
    title = 'Save these rules';
    body = `<p>Give them a name. They'll be here in every game you start on this device.</p>${box('')}`;
    actions = '<button class="ghost" data-act="rulesCancel">Cancel</button><button class="primary" data-act="rulesSaveYes">Save</button>';
  }
  sheet.innerHTML = `<div class="overlay" data-act="rulesCancel"><div class="modal framed quick-modal" data-stop>
    <h2>${title}</h2><div class="modal-body">${body}<p class="quick-msg" role="status"></p></div>
    <div class="actions">${actions}</div></div></div>`;
  const msg = (text) => (sheet.querySelector('.quick-msg').textContent = text);
  sheet.say = msg;
  sheet.addEventListener('click', onClick);
  sheet.addEventListener('input', (e) => {
    if (e.target.dataset.field !== 'rulesName') return;
    sheet.querySelector('.quick-count').textContent = `${Array.from(e.target.value).length}/${RULES_NAME_MAX}`;
    msg('');
  });
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset.field === 'rulesName') {
      e.preventDefault();
      msg(saveRulesAs(e.target.value));
    }
  });
  document.body.appendChild(sheet);
  const input = sheet.querySelector('input');
  if (input) {
    // straight away, inside the tap, so phones bring up the keyboard
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

// A new lobby starts on the rules this host played last (`lastRules` in store, kept when a game starts): the same
// preset or saved set, with the same rules changed
function rememberRules(lobby) {
  const info = lobby.rules;
  if (!info) return;
  const now = rulesIn(lobby.options);
  const changed = rulesChanged(lobbyBaseRules(lobby), now);
  store.set('lastRules', { id: info.id, key: info.key, changed: Object.fromEntries(changed.map((k) => [k, now[k]])) });
}

function applyLastRules() {
  const last = store.get('lastRules');
  if (!last || typeof last !== 'object') return;
  const mine = last.id === 'saved' ? savedRules().find((r) => r.key === last.key) : null;
  if (mine) useSavedRules(mine);
  else if (PRESETS.some((p) => p.id === last.id)) send({ type: 'setRules', id: last.id });
  else return;
  for (const [key, value] of Object.entries(last.changed || {})) send({ type: 'setOption', key, value });
}

function lobbyHTML(snap) {
  const { lobby, isHost, seat, solo } = snap;
  const o = lobby.options;
  const tables = lobby.mode === 'tables';
  const seats = lobby.seats
    .map(
      (s, i) => `<div class="seat"><span class="name">${esc(s.name)}</span>
      ${s.isHost ? '<span class="tag gold">host</span>' : ''}${s.bot ? '<span class="tag">computer</span>' : ''}${i === seat ? '<span class="tag">you</span>' : ''}
      ${!s.connected ? '<span class="tag red">offline</span>' : ''}
      ${isHost && i !== 0 ? `<button class="ghost small" data-act="removeSeat" data-seat="${i}">✕</button>` : ''}</div>`
    )
    .join('');
  // the title (and room code) stay at the top and Start game at the bottom; only the middle scrolls
  return `<div class="lobby-screen"><div class="lobby-head"><div class="lobby-in">
    <h2>${solo ? 'Game vs computer' : 'Game lobby'}</h2>
    ${
      lobby.code
        ? `<div class="lobby-code">Room <b>${lobby.code}</b>${isHost ? '<button class="ghost small" data-act="share">Share invite</button>' : ''}</div>`
        : ''
    }
    </div></div>
    <div class="lobby-body"><div class="lobby-in">
    ${snap.status === 'starting' ? '<div class="muted">Opening the room…</div>' : ''}
    ${snap.status === 'error' ? `<div class="err">${esc(snap.error)}</div>` : ''}
    ${hostAwayText(snap) ? `<div class="err">${hostAwayText(snap)}</div>` : ''}
    ${solo ? '' : modeSwitchHTML(lobby, isHost)}
    ${tables ? tablesLobbyHTML(snap) : `<div class="seat-list">${seats}</div>`}
    ${isHost ? `<button class="ghost" data-act="addBot" ${lobby.seats.length >= (tables ? MAX_TOUR_PLAYERS : MAX_PLAYERS) ? 'disabled' : ''}>+ Add a computer player</button>` : ''}
    ${lobby.seats.some((s) => s.bot) ? `<div class="options">${botOptionsHTML(o, isHost)}</div>` : ''}
    <div class="house-rules${ui.rulesOpen ? ' open' : ''}">
    <button class="rules-head" data-act="toggleRules" aria-expanded="${!!ui.rulesOpen}"><span class="rules-title">House rules</span><span class="rules-arrow" aria-hidden="true"><svg viewBox="0 0 12 12" width="20" height="20"><path d="M3 1.5 L10 6 L3 10.5 Z" fill="currentColor"/></svg></span>
      ${ui.rulesOpen ? '' : `<span class="rules-sum">${esc(rulesSummary(o, lobby.rules))}</span>`}</button>
    ${ui.rulesOpen ? `${ruleSetsHTML(lobby, isHost)}<div class="options">
      ${optionRow('Decks', 'decks', Array.from({ length: MAX_DECKS - MIN_DECKS + 1 }, (_, i) => [MIN_DECKS + i, `${MIN_DECKS + i} (${(MIN_DECKS + i) * 2} jokers)`]), o, isHost)}
      ${optionRow('Cards dealt', 'deal', DEALS, o, isHost)}
      ${optionRow('Buys per round', 'buyLimit', [[0, 'None'], [1, '1'], [2, '2'], [3, '3'], [4, '4']], o, isHost)}
      ${optionRow('Extra cards per buy', 'buyPenalty', [[0, 'None'], [1, '1'], [2, '2'], [3, '3']], o, isHost)}
      ${optionRow('2♣ wild', 'twoClubsWild', [[false, 'No (jokers only)'], [true, 'Yes']], o, isHost)}
      ${optionRow('Shanghai calls', 'shanghaiCalls', [[true, 'On'], [false, 'Off']], { ...o, shanghaiCalls: callsOn(o) }, isHost)}
      ${callsOn(o) ? `${optionRow('Shanghai penalty', 'shanghaiPenalty', [[2, '2 cards'], [3, '3 cards'], [4, '4 cards']], o, isHost)}
      ${optionRow('Wrong Shanghai call', 'falseCallPenalty', [[0, 'No penalty'], [1, '1 card'], [2, '2 cards'], [3, '3 cards']], o, isHost)}` : ''}
    </div>${isHost ? ruleSaveHTML(lobby) : ''}` : ''}
    </div>
    </div></div>
    <div class="lobby-foot"><div class="lobby-in">
      ${
        isHost
          ? `<button class="primary" data-act="start" ${lobby.seats.length < 2 || (tables && !tableRange(lobby.seats.length)) ? 'disabled' : ''}>Start game</button>`
          : `<div class="muted" style="text-align:center">Waiting for ${esc(lobby.seats[0]?.name || 'the host')} to start…</div>`
      }
      <div class="row"><button class="ghost small" data-act="rules">How to play</button><button class="ghost small" data-act="leave">Leave</button></div>
    </div></div>
  </div>${ui.modal === 'rules' ? rulesModal(o, lobby.seats.some((s) => s.bot)) : ui.modal === 'moveSeat' && isHost ? moveSeatModal(snap) : ''}`;
}

// ---------- Tables (BETA) ----------
// A big group plays at several tables at once and moves between them after each round (see tournament.js). The host's
// phone runs every table; each player sees their own (snap.tour says where everyone is), or one they're watching.

const tableName = (k, n) => `Table ${k + 1}${k === 0 ? " · Winners' table" : k === n - 1 ? " · Losers' table" : ''}`;
// the lobby seat of a player in the view (in a Tables game the view is one table, whose players are numbered apart)
function lobbySeatOf(i) {
  const t = ui.snap && ui.snap.tour;
  return t ? t.viewSeats[i] : i;
}
// the table someone sits at this round
function tableOfSeat(t, seat) {
  return t.tables.findIndex((x) => x.seats.includes(seat));
}

function modeSwitchHTML(lobby, isHost) {
  const tables = lobby.mode === 'tables';
  const beta = '<span class="beta">(BETA)</span>';
  const note = tables
    ? "Several tables play at once. After each round the best at each table move up a table, and the worst at the winners' table drop to the losers' table. Lowest total after 7 rounds wins."
    : '';
  if (!isHost) return tables ? `<div class="mode-note"><b>Tables</b> ${beta} ${note}</div>` : '';
  return `<div class="mode-switch" role="radiogroup" aria-label="How to play">
      <button role="radio" aria-checked="${!tables}" class="${tables ? '' : 'on'}" data-act="setMode" data-mode="one">One table</button>
      <button role="radio" aria-checked="${tables}" class="${tables ? 'on' : ''}" data-act="setMode" data-mode="tables">Tables ${beta}</button>
    </div>${note ? `<p class="muted mode-note">${note}</p>` : ''}`;
}

function seatPill(s, i, me, act = '', marked = i === me) {
  const tags = `${s.isHost ? '<span class="tag gold">host</span>' : ''}${s.bot ? '<span class="tag">computer</span>' : ''}${!s.connected ? '<span class="tag red">offline</span>' : ''}`;
  const name = `${esc(s.name)}${i === me ? ' (you)' : ''}`;
  return act ? `<button class="pill ${marked ? 'me' : ''}" ${act}>${name}${tags}</button>` : `<span class="pill ${marked ? 'me' : ''}">${name}${tags}</span>`;
}

function tablesLobbyHTML(snap) {
  const { lobby, isHost, seat } = snap;
  const n = lobby.seats.length;
  const r = tableRange(n);
  const k = lobby.tableCount;
  const groups = Array.from({ length: k }, (_, t) => lobby.seats.map((s, i) => [s, i]).filter(([s]) => s.table === t));
  const sizes = groups.map((g) => g.length);
  const even = sizes.every((x) => x === sizes[0]) ? `${k} tables of ${sizes[0]}` : `${k} tables (${sizes.join(', ')})`;
  const count = r
    ? `<b>${n} players · ${even}</b><span class="muted">Up to ${MAX_TOUR_PLAYERS} players, 3 to 8 at a table</span>`
    : `<b>${n} player${n === 1 ? '' : 's'}</b><span class="muted">Tables needs at least 6. Add computer players to fill seats.</span>`;
  const stepper =
    isHost && r
      ? `<button class="ghost step" data-act="setTables" data-count="${k - 1}" aria-label="Fewer tables" ${k <= r.min ? 'disabled' : ''}>−</button>
        <button class="ghost step" data-act="setTables" data-count="${k + 1}" aria-label="More tables" ${k >= r.max ? 'disabled' : ''}>+</button>`
      : '';
  const list = groups
    .map((g, t) => `<div class="lobby-table ${t === 0 ? 'top' : ''}"><div class="lobby-table-head">${tableName(t, k)}</div><div class="pills">${g
      .map(([s, i]) => seatPill(s, i, seat, isHost ? `data-act="moveSeat" data-seat="${i}"` : ''))
      .join('')}</div></div>`)
    .join('');
  return `<div class="table-count"><span class="txt">${count}</span>${stepper}</div>
    <div class="lobby-tables">${list}</div>
    ${isHost ? `<p class="muted">Tap someone to move them to another table.</p><button class="ghost" data-act="shuffleTables">Shuffle tables</button>` : ''}`;
}

// The host moving someone: to another table, or swapping places with someone there
function moveSeatModal(snap) {
  const { lobby } = snap;
  const i = ui.moveSeat;
  const s = lobby.seats[i];
  if (!s) return '';
  const k = lobby.tableCount;
  const body = Array.from({ length: k }, (_, t) => {
    const at = lobby.seats.map((x, j) => [x, j]).filter(([x]) => x.table === t);
    const here = t === s.table;
    const head = here
      ? `<div class="move-head"><b>${tableName(t, k)}</b><span class="muted">${esc(s.name)} is here</span></div>`
      : `<button class="move-head" data-act="moveTo" data-table="${t}"><b>${tableName(t, k)}</b><span>Move here · ${at.length} player${at.length === 1 ? '' : 's'}</span></button>`;
    const pills = at
      .map(([x, j]) => (here ? seatPill(x, j, snap.seat, '', j === i) : seatPill(x, j, snap.seat, `data-act="swapWith" data-seat="${j}" aria-label="Swap places with ${esc(x.name)}"`)))
      .join('');
    return `<div class="move-table ${here ? 'here' : ''}">${head}<div class="pills">${pills}</div></div>`;
  }).join('');
  const remove = i !== 0 ? `<button class="danger" data-act="removeSeat" data-seat="${i}">Remove ${esc(s.name)}</button>` : '';
  return wrapModal(`Move ${esc(s.name)}`, `<p class="muted">Pick a table to move ${esc(s.name)} to, or tap someone there to swap places.</p>${body}`, remove);
}

// Standings across every table: lowest total first
function standingsHTML(snap) {
  const t = snap.tour;
  const seats = snap.lobby.seats;
  const order = seats.map((_, i) => i).sort((a, b) => t.totals[a] - t.totals[b]);
  const rows = order
    .map((i) => {
      const place = 1 + order.filter((j) => t.totals[j] < t.totals[i]).length;
      const k = (t.next ? t.next.findIndex((x) => x.includes(i)) : tableOfSeat(t, i));
      return `<div class="stand-row ${i === snap.seat ? 'me' : ''}"><span class="pl">${place}</span><span class="n">${i === snap.seat ? 'You' : esc(seats[i].name)}</span><span class="t">Table ${k + 1}</span><span class="tot">${t.totals[i]}</span></div>`;
    })
    .join('');
  return `<div class="stand-head"><b>Standings</b><span class="muted">Lowest total wins${t.next ? ' · table next round' : ''}</span></div><div class="standings">${rows}</div>`;
}

// Where each person at a finished table goes next (from that table's ranking): seat -> 'up' | 'down' | 'stay', and the table
function tableMoves(t, k) {
  const ranked = t.tables[k].ranked;
  if (!ranked) return {};
  const to = movesFrom(ranked, k, t.tables.length, moveCount(t.tables.map((x) => x.seats)));
  return Object.fromEntries(Object.entries(to).map(([s, d]) => [s, { to: d, how: d < k ? 'up' : d > k ? 'down' : 'stay' }]));
}

// "Lou", "Lou and Ann", "Lou, Ann and You"
function andList(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// A tie at table k that decides who moves (tieAtLine in tournament.js): everyone in it draws a card, high card loses.
// You tap your face-down card; a card is drawn for you when the countdown runs out.
function tieDrawHTML(snap, k) {
  const t = snap.tour;
  const tie = t.tables[k].tie;
  if (!tie) return '';
  const isWild = wildTest(snap.view.options);
  const me = snap.seat;
  const name = (s) => (s === me ? 'You' : esc(snap.lobby.seats[s].name));
  const goal = k === 0 ? 'stay at table 1' : `move up to table ${k}`;
  const s0 = tie.all[0];
  const level = t.totals[s0] === t.points[s0] ? `${t.points[s0]} points` : `${t.points[s0]} points and ${t.totals[s0]} in all`;
  const intro = `${andList(tie.all.map(name))} tied with ${level}. Only ${tie.places} can ${goal}, so each draws a card: high card loses.`;
  const cards = tie.tries[tie.tries.length - 1];
  const rows = tie.tries
    .map((drawn, i) => {
      const last = i === tie.tries.length - 1;
      const who = last && !tie.done ? tie.seats : Object.keys(drawn).map(Number);
      const cells = who
        .map((s) => {
          const c = drawn[s];
          const face = c
            ? cardHTML(c, { sm: true, isWild })
            : s === me
              ? '<button class="tie-pick" data-act="tieDraw" aria-label="Draw a card"><span class="card-back">Tap</span></button>'
              : '<span class="card-back"></span>';
          return `<span class="tie-seat ${s === me ? 'me' : ''}">${face}<small>${name(s)}</small></span>`;
        })
        .join('');
      return `<div class="tie-cards ${last ? '' : 'earlier'}">${cells}</div>`;
    })
    .join('');
  let status;
  if (tie.done) {
    const one = tie.good.length === 1 && tie.good[0] !== me;
    status = `<b>${andList(tie.good.map(name))} ${k === 0 ? (one ? 'stays' : 'stay') : one ? 'moves up' : 'move up'}.</b>`;
  } else {
    const again = tie.tries.length > 1 ? `Same number! ${andList(tie.seats.map(name))} draw again. ` : '';
    const waiting = tie.seats.filter((s) => !cards[s]);
    status = waiting.includes(me)
      ? `${again}<b>Tap your card to draw.</b> One is drawn for you in <span class="countdown" data-countdown>${secondsLeft()}</span>`
      : `${again}Waiting for ${andList(waiting.map(name))} to draw…`;
  }
  return `<div class="tie-draw"><b class="tie-head">A tie for who ${k === 0 ? 'stays' : 'moves up'}</b><p class="muted">${intro}</p>${rows}<p class="tie-status">${status}</p></div>`;
}

// The cards someone was left holding when the round ended. Yours are in the order you had them (any staged groups
// first); a computer's are grouped by what it looks to have been going for (handPlan(); there's nothing to guess
// wrong about a computer, and that's the same on every phone); other people's are only sorted by number, never
// grouped, so nobody is shown a plan they didn't have.
function leftoverHTML(v, i, hand, isWild) {
  if (!hand.length) return '';
  const p = v.players[i] || {};
  const byId = new Map(hand.map((c) => [c.id, c]));
  const sameCards = (ids) => ids.length === hand.length && ids.every((id) => byId.has(id));
  let groups = [];
  let rest;
  if (i === v.you && ui.handRound === v.round && sameCards(ui.order)) {
    const staged = p.laid ? [] : ui.staged.map((g) => g.ids.filter((id) => byId.has(id))).filter((ids) => ids.length);
    const inGroup = new Set(staged.flat());
    groups = staged.map((ids) => ids.map((id) => byId.get(id)));
    rest = ui.order.filter((id) => !inGroup.has(id)).map((id) => byId.get(id));
  } else if (p.bot && !p.laid) {
    const plan = handPlan(hand, v.round, isWild);
    groups = plan.groups.map((g) => {
      if (g.type === 'set') return sortIds(g.cards, 'rank').map((id) => byId.get(id));
      const run = layoutRun(g.cards, isWild);
      return ui.sortDesc ? [...run].reverse() : run;
    });
    rest = sortIds(plan.rest, 'rank').map((id) => byId.get(id));
  } else rest = sortIds(hand, 'rank').map((id) => byId.get(id));
  const cards = (list) => list.map((c) => cardHTML(c, { sm: true, isWild })).join('');
  const parts = [...groups.map((g) => `<span class="mini-group">${cards(g)}</span>`), ...(rest.length ? [`<span class="mini-group rest">${cards(rest)}</span>`] : [])];
  return `<div class="mini-hand${groups.length ? ' grouped' : ''}">${parts.join('')}</div>`;
}

// Each person's round at table k (the one in view), best first: points, total, where they go next and the cards
// they were left holding
function tableResultHTML(snap, k) {
  const v = snap.view;
  const t = snap.tour;
  const isWild = wildTest(v.options);
  const rr = v.roundResult;
  const moves = tableMoves(t, k);
  const order = (t.tables[k].ranked || t.tables[k].seats).map((s) => t.tables[k].seats.indexOf(s));
  const rows = order
    .map((i) => {
      const s = lobbySeatOf(i);
      const hand = rr.hands ? rr.hands[i] : [];
      const tie = t.tables[k].tie;
      const mv = tie && !tie.done && tie.all.includes(s) ? { how: 'drawing' } : moves[s];
      const move = mv && mv.how === 'drawing' ? '<span class="move">Drawing cards for it</span>' : mv ? `<span class="move ${mv.how}">${mv.how === 'up' ? 'Up to' : mv.how === 'down' ? 'Down to' : 'Stays at'} table ${mv.to + 1}</span>` : '';
      return `<div class="result-row ${s === snap.seat ? 'mine' : ''}"><div class="top"><span>${s === snap.seat ? 'You' : esc(v.players[i].name)}${rr.winner === i ? ' went out!' : ''}</span><span>+${rr.points[i]} · total ${t.totals[s]}</span></div>${move}
      ${leftoverHTML(v, i, hand, isWild)}</div>`;
    })
    .join('');
  return `${rr.winner == null ? '<p class="muted">Nobody went out this round.</p>' : ''}${rows}`;
}

// Your table (or the one you're watching) has finished the round while others play on
function tableDoneModal(snap) {
  const v = snap.view;
  const t = snap.tour;
  const k = t.watching ?? t.table;
  const n = t.tables.length;
  const rr = v.roundResult;
  if (k === t.table) ui.tableSeen = t.round;
  const others = t.tables.map((x, j) => [x, j]).filter(([, j]) => j !== k);
  const playing = others.filter(([x]) => !x.done);
  const live = others
    .map(([x, j]) => {
      const name = (s) => (s === snap.seat ? 'You' : esc(snap.lobby.seats[s].name));
      const what =
        x.tie && !x.tie.done
          ? 'Drawing cards for a tie'
          : x.done
            ? `Done${x.wentOut != null ? `: ${name(x.wentOut)} went out` : ''}`
            : x.phase === 'ready'
              ? 'Looking over their cards'
              : `${name(x.turn)}'s turn · ${x.laid ? `${x.laid} laid down` : 'nobody has laid down'}`;
      return `<div class="live-table ${x.done ? 'done' : ''}"><span class="what"><b>${tableName(j, n)}</b><small>${what}</small></span>${
        x.done ? '' : `<button data-act="watch" data-table="${j}">Watch</button>`
      }</div>`;
    })
    .join('');
  const back = t.watching != null ? '<button class="ghost" data-act="watch" data-table="">Back to my table</button>' : '';
  return resultSheet(
    modalHead(rr.winner != null ? `${rr.winner === v.you ? 'You' : esc(v.players[rr.winner].name)} went out!` : 'Round over'),
    `<p class="muted result-sub">This round at table ${k + 1}</p>
      ${tieDrawHTML(snap, k)}
      ${tableResultHTML(snap, k)}
      ${playing.length ? `<b class="waiting-head">Waiting for ${playing.length} more table${playing.length === 1 ? '' : 's'}</b>` : ''}
      ${live}`,
    `<button class="ghost" data-act="modal" data-m="scores">Standings</button>${back}`,
    playing.length ? `<p class="sheet-wait">Waiting for ${playing.length} more table${playing.length === 1 ? '' : 's'}</p>` : ''
  );
}

const ARROW_UP = '<svg class="arrow" viewBox="0 0 18 18" role="img" aria-label="moved up"><path d="M9 14V4M4.5 8.5L9 4l4.5 4.5"/></svg>';
const ARROW_DOWN = `<svg class="arrow down" viewBox="0 0 18 18" role="img" aria-label="dropped from the winners' table"><path d="M9 4v10M4.5 9.5L9 14l4.5-4.5"/></svg>`;

// Every table is done: next round's tables (who moved up, who dropped from the winners' table), or the standings
function nextTablesModal(snap) {
  const t = snap.tour;
  const seats = snap.lobby.seats;
  const n = t.next.length;
  // the last table to finish never saw its own round's results, so it opens on them
  if (ui.nextFor !== t.round) {
    ui.nextFor = t.round;
    ui.nextTab = ui.tableSeen === t.round ? 'tables' : 'mine';
  }
  const tab = ui.nextTab;
  const legend = `<div class="legend"><span>${ARROW_UP} Moved up</span><span>${ARROW_DOWN} Dropped from the winners' table</span><span>Numbers are totals</span></div>`;
  const tables = t.next
    .map((at, k) => {
      const mine = at.includes(snap.seat);
      const cells = at
        .map((s) => {
          const mv = t.moves[s];
          const arrow = mv ? (mv.to < mv.from ? ARROW_UP : ARROW_DOWN) : '';
          return `<span class="next-seat ${s === snap.seat ? 'me' : ''}">${arrow}${s === snap.seat ? 'You' : esc(seats[s].name)}<span class="tot">${t.totals[s]}</span></span>`;
        })
        .join('');
      return `<div class="next-table ${k === 0 ? 'top' : ''} ${mine ? 'mine' : ''}"><div class="next-head"><span>${tableName(k, n)}</span>${mine ? "<small>You're here</small>" : ''}</div><div class="next-seats">${cells}</div></div>`;
    })
    .join('');
  const tabs = `<div class="seg three" role="tablist" aria-label="Show">
      <button role="tab" aria-selected="${tab === 'mine'}" class="${tab === 'mine' ? 'on' : ''}" data-act="nextTab" data-tab="mine">Your table</button>
      <button role="tab" aria-selected="${tab === 'tables'}" class="${tab === 'tables' ? 'on' : ''}" data-act="nextTab" data-tab="tables">Next round</button>
      <button role="tab" aria-selected="${tab === 'standings'}" class="${tab === 'standings' ? 'on' : ''}" data-act="nextTab" data-tab="standings">Standings</button></div>`;
  const body =
    tab === 'mine' && snap.view.roundResult
      ? `<p class="muted result-sub">This round at table ${t.table + 1}</p>${tieDrawHTML(snap, t.table)}${tableResultHTML(snap, t.table)}`
      : tab === 'standings'
        ? standingsHTML(snap)
        : legend + tables;
  const action = snap.isHost
    ? '<button class="primary" data-act="nextRound">Deal next round</button>'
    : `<span class="muted">Waiting for ${esc(hostName(snap))} to deal round ${t.round + 2}…</span>`;
  const lowered = snap.isHost ? action : `<p class="sheet-wait">Waiting for ${esc(hostName(snap))} to deal round ${t.round + 2}…</p>`;
  return resultSheet(modalHead(`After round ${t.round + 1} of ${roundsIn(t.round)}`), tabs + body, action, lowered);
}

// While you watch a table, in place of your cards
function watchDockHTML(snap) {
  const t = snap.tour;
  if (t.phase === 'tiebreak') return '<div class="dock"><p class="muted sitting-out">You\'re watching the tiebreaker. Everyone\'s cards stay hidden.</p></div>';
  const n = t.tables.length;
  const others = t.tables.map((x, k) => [x, k]).filter(([x, k]) => !x.done && k !== t.watching && k !== t.table);
  return `<div class="dock watch-dock"><p class="muted">You're watching. Everyone's cards stay hidden, and you can't buy or call Shanghai here.</p>
    <div class="row">${others.map(([, k]) => `<button class="ghost" data-act="watch" data-table="${k}">Watch table ${k + 1}</button>`).join('')}<button class="ghost" data-act="modal" data-m="scores">Standings</button></div></div>`;
}

function inviteLink(code) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('join', code);
  const ps = new URLSearchParams(location.search).get('peerserver');
  if (ps) u.searchParams.set('peerserver', ps);
  return u.toString();
}

function playerChips(v) {
  return v.players
    .map((p, i) => {
      const tags = [];
      if (v.phase === 'ready' && p.ready) tags.push('<span class="tag gold">ready</span>');
      const seat = ui.snap.lobby.seats[lobbySeatOf(i)];
      if (seat && (!seat.connected || (seat.isHost && hostAwayText(ui.snap)))) tags.push('<span class="tag red">offline</span>');
      // one $ per buy left; none once they've laid down, since they can't buy then
      const left = p.laid ? 0 : Math.max(0, v.options.buyLimit - p.buysUsed);
      const buys = left ? `<span class="buys-left" title="${left} buy${left === 1 ? '' : 's'} left">${'$'.repeat(left)}</span>` : '';
      const dealer = i === v.dealer;
      // just bought: the tile says what, for a few seconds
      const bought = recentBuy();
      const stats = bought && bought.seat === i && bought.card
        ? `<span class="bought">bought ${miniCards(esc(cardLabel(bought.card)))}</span>`
        : `<span class="pcards">${cardsText(p.cards + seatInFlight(i))}</span>${buys}`;
      // names longer than 15 characters are cut short; the full name shows on hover
      const short = p.name.length > 15 ? p.name.slice(0, 14).trimEnd() + '…' : p.name;
      const out = wentOutSeat(v) === i;
      // whoever went out won the round: a crown, never anything red that could read as knocked out
      const statsShown = out ? `<span class="won-round">won the ${v.tiebreak && v.tiebreak.points ? 'tiebreaker' : 'round'}</span>` : stats;
      return `<div class="chip ${i === v.turn && !out ? 'turn' : ''} ${i === v.you ? 'me' : ''} ${dealer ? 'dealer' : ''} ${stats.includes('class="bought"') ? 'just-bought' : ''} ${out ? 'went-out' : ''}">
        ${!out && dealer ? '<span class="dealer-badge" title="Dealer">D</span>' : ''}<span class="pname" title="${esc(p.name)}">${out ? '<span class="crown" aria-hidden="true">👑</span>' : ''}${esc(short)}</span>
        <span class="pstats">${p.out ? '<span>sitting out</span>' : statsShown}</span>
        <span class="ptags">${tags.join('')}</span></div>`;
    })
    .join('');
}

function selectedCards(v) {
  return [...ui.selected].map((id) => v.hand.find((c) => c.id === id)).filter(Boolean);
}

function canPlayOn(v) {
  const me = v.you;
  return me != null && v.turn === me && v.phase === 'play' && v.players[me].laid && ui.selected.size > 0;
}

function tableHTML(v, isWild) {
  if (!v.melds.length)
    return `<div class="table-empty"><span class="table-round">${inTiebreaker(v) ? 'Tiebreaker' : `Round ${v.round + 1} of ${roundsIn(v.round)}`}</span><b class="table-contract">${contractText(v.round)}</b></div>`;
  const playable = canPlayOn(v);
  // piles take dragged cards whenever you could play on them, selected or not
  const laid = v.you != null && v.players[v.you].laid;
  const droppable = laid && v.turn === v.you && v.phase === 'play';
  const rows = [];
  v.players.forEach((p, i) => {
    // sets before runs, so everyone's piles line up the same way
    const melds = v.melds.filter((m) => m.owner === i).sort((a, b) => (a.type === b.type ? a.id - b.id : a.type === 'set' ? -1 : 1));
    if (!melds.length) return;
    const html = melds
      .map((m) => {
        // every pile lights up: picking the right one is part of the game
        const ok = playable;
        const fresh = ui.justPlayed && Date.now() < ui.justPlayed.until && ui.justPlayed.ids.has(m.id);
        return `<div class="meld ${ok ? 'target' : ''} ${fresh ? 'just-played' : ''}" ${ok ? 'data-act="playOn"' : ''} ${
          droppable ? 'data-drop="meld"' : ''
        } ${laid ? `data-meld="${m.id}"` : ''} title="${m.type}">
          ${m.cards.map((c) => cardHTML(c, { sm: true, isWild, cls: inFlight(c.id) ? 'landing' : '', attrs: `data-cid="${c.id}"` })).join('')}</div>`;
      })
      .join('');
    rows.push(`<div class="owner-row"><span class="who">${esc(p.name)}${i === v.you ? ' (you)' : ''}</span><div class="melds">${html}</div></div>`);
  });
  return rows.join('');
}

// Log entries that say what someone did on their turn, and the ones that end it with a discard
const TURN_KINDS = ['draw', 'buy', 'laydown', 'play', 'swap', 'undo'];
const DISCARD_KINDS = ['discard', 'dead', 'notshanghai'];

// the latest entry this round that matches (each round's log starts with a 'round' line)
function lastLog(v, test) {
  for (let i = v.log.length - 1; i >= 0; i--) {
    const e = v.log[i];
    if (e.kind === 'round') return null;
    if (test(e)) return e;
  }
  return null;
}

// a log line for the activity box: the player's name in bold, cards drawn as little cards, no full stop
function logHTML(e, v) {
  const name = e.seat != null ? v.players[e.seat].name : '';
  let html = esc(e.text.replace(/\.$/, ''));
  if (name && e.text.startsWith(name)) html = `<b>${e.seat === v.you ? 'You' : esc(name)}</b>` + html.slice(esc(name).length);
  return miniCards(html, playerNames(v));
}

const playerNames = (v) => (v && v.players ? v.players.map((p) => p.name) : []);

// every card named in the activity box and the game log is drawn as a little card
// ("discarded the A♥" reads fine as "discarded A♥" and keeps the line short).
// Players' names (escaped, like the text) are left alone, so "Jolly Joker" stays a name, not a card.
function miniCards(html, names = []) {
  const kept = [];
  const keep = (m) => `\u0001${kept.push(m) - 1}\u0001`;
  const looksLikeCard = (n) => /(10|[2-9AJQK])[♠♥♦♣]|Joker/.test(n);
  for (const n of [...new Set(names.filter((n) => n && looksLikeCard(n)).map(esc))].sort((a, b) => b.length - a.length)) html = html.split(n).join(keep(n));
  return html
    .replace(/\b[Tt]he (?=(10|[2-9AJQK])[♠♥♦♣]|Joker)/g, '')
    .replace(/(10|[2-9AJQK])([♠♥♦♣])|Joker/g, (m, rank, suit) => `<span class="mini-card ${suit === '♥' || suit === '♦' ? 'red' : ''}">${m}</span>`)
    .replace(/\u0001(\d+)\u0001/g, (m, i) => kept[i]);
}

function statusText(v) {
  const me = v.you;
  if (!v.players[v.turn]) return '';
  const turnName = esc(v.players[v.turn].name);
  if (me == null) return `You're watching. It's <b>${turnName}</b>'s turn.`;
  if (v.players[me].out) return `${namesOf(v, v.tiebreak.seats)} are playing a tiebreaker. It's <b>${turnName}</b>'s turn.`;
  const myTurn = v.turn === me;
  if (v.phase === 'ready') return `Sort and plan your hand. <b>${turnName}</b> goes first once everyone is ready.`;
  if (!myTurn) {
    if (v.phase === 'draw') {
      // what happened to the card on top: discarded, bought (the one under it is showing now), or nobody bought it
      const d = lastLog(v, (e) => [...DISCARD_KINDS, 'buy', 'buywindow'].includes(e.kind));
      if (!d) return `Waiting for <b>${turnName}</b> to draw…`;
      const what =
        d.kind === 'buywindow'
          ? miniCards(`Nobody bought ${esc(cardLabel(v.discardTop))}`)
          : d.kind === 'buy'
            ? logHTML({ ...d, text: d.text.replace(/ \(.*\)\.$/, '') }, v)
            : logHTML(d, v);
      return `${what} · <b>${turnName}</b> to draw`;
    }
    // what they've done so far this turn (drew, took the discard, laid down, played on a pile…)
    const did = lastLog(v, (e) => e.seat === v.turn && TURN_KINDS.includes(e.kind));
    return did ? logHTML(did, v) : `<b>${turnName}</b> is playing…`;
  }
  if (v.phase === 'draw') {
    if (v.buyWindow) return 'Waiting while others decide whether to buy…';
    return '<b>Your turn</b>';
  }
  if (v.mustPlay.some((id) => v.hand.some((c) => c.id === id)))
    return '<span class="warn">Play the wild card you swapped out before you discard.</span>';
  if (lastCardStuck(v)) return `<span class="warn">You can't discard your last card. Play it on a pile, or Undo.</span>`;
  // the last card fits a pile, so this is the winning move, not a mistake
  if (v.hand.length === 1) return miniCards(`<b>Last card! Play ${esc(cardLabel(v.hand[0]))} on a pile to win the round.</b>`);
  return '<b>Your turn</b>';
}

// one card left that can't go on any pile: since you can't go out on a discard, all that's left is Undo
function lastCardStuck(v) {
  return v.hand.length === 1 && !fitsAnyMeld(v.hand[0], v.melds, wildTest(v.options));
}

function centerHTML(v, isWild) {
  const me = v.you;
  const myTurn = me != null && v.turn === me;
  const p = me != null ? v.players[me] : null;
  const canDraw = myTurn && v.phase === 'draw' && !v.buyWindow;
  const top = v.discardTop;
  // while others decide whether to buy, you can still take it (allowed buying by mistake), until someone gets it
  const discardClickable = myTurn && v.phase === 'draw' && top && !v.topDead;
  const deckClickable = canDraw && !v.mustDecide;
  // anything you can tap to draw, you can also drag down into your hand
  const deck = `<div class="pile ${deckClickable ? 'clickable' : ''}"><div class="stack" ${deckClickable ? 'data-act="drawDeck" data-drag="deck"' : ''}>${
    v.deckCount ? '<div class="card-back"></div>' : '<div class="empty-pile"></div>'
  }</div><span>Deck</span></div>`;
  // with one card selected on your turn, the discard pile is where you tap to discard it
  const canDiscard = myTurn && v.phase === 'play' && ui.selected.size === 1;
  const pileAct = discardClickable ? 'drawDiscard' : canDiscard ? 'discard' : null;
  // kept to one short line so the discard card doesn't shift; the red glow shows a declared-dead discard
  const pileLabel = canDiscard ? 'Tap to discard' : v.topDead ? 'Dead card' : 'Discard';
  const landing = ui.flyUntil > Date.now() ? 'landing' : '';
  const discard = `<div class="pile discard-pile ${landing} ${pileAct ? 'clickable' : ''} ${canDiscard ? 'discard-target' : ''} ${canDiscard && ui.armed ? 'armed' : ''}"><div class="stack" ${
    pileAct ? `data-act="${pileAct}"` : ''
  } ${discardClickable ? 'data-drag="discard"' : ''} ${myTurn && v.phase === 'play' ? 'data-drop="discard"' : ''}>${top ? cardHTML(top, { isWild }) : '<div class="empty-pile"></div>'}${
    v.topDead ? '<div class="dead-stamp"><span>DEAD</span></div>' : ''
  }</div><span>${pileLabel}</span></div>`;

  const actions = [];
  if (p && !p.out && v.players[v.turn] && callsOn(v.options)) {
    if (myTurn && v.phase === 'play')
      actions.push(
        `<button class="shanghai-btn ${ui.armed ? 'armed' : ''}" data-act="arm">${ui.armed ? 'SHANGHAI! ✓' : 'SHANGHAI!'}</button>`
      );
    else actions.push('<button class="shanghai-btn" data-act="callShanghai">SHANGHAI!</button>');
  }
  // the activity box sits above the deck row: when a prompt makes it taller it grows upward over the table,
  // so the piles and your hand stay put
  return `${activityHTML(v)}<div class="center">${deck}${discard}<div class="center-actions">${actions.join('')}</div>${me != null || (ui.snap.tour && ui.snap.seat != null) ? chatButtonHTML() : ''}</div>`;
}

// One place for everything going on: what you need to do (a prompt), else your turn, else something that just
// happened (shown for a few seconds), else whose turn it is.
// When a buy choice of yours (Buy / No, Change, Take, Let others buy) goes away by itself (someone bought the card, the
// player took it), the bar that takes its place opens the game log when tapped. A tap meant for the buttons that just
// went would open it, so for a moment after they go the box ignores taps (see onClick).
const LOG_HOLD_MS = 500;
function noteBuyChoice(main) {
  const choice = /data-act="(buyAnswer|drawDiscard|allowBuy)"/.test(main);
  if (!choice && ui.buyChoice) ui.logHoldUntil = Date.now() + LOG_HOLD_MS;
  ui.buyChoice = choice;
}
const logHeld = () => Date.now() < (ui.logHoldUntil || 0);

function activityHTML(v) {
  const me = v.you;
  const mine = me != null && v.turn === me && (v.phase === 'draw' || v.phase === 'play');
  const f = ui.flash && ui.flash.until > Date.now() ? ui.flash : null;
  // your own turn beats other people's news (it stays on the line below), but not your own mistakes
  const showFlash = f && (!mine || f.bad || f.loud);
  // prompts keep their own buttons; any other message opens the game log when tapped
  let main = buyBarHTML(v);
  noteBuyChoice(main);
  const log = 'data-act="modal" data-m="log" title="Tap for the game log"';
  const out = wentOutSeat(v);
  if (out != null && !main) {
    const stump = wentOutInOneTurn(v, out);
    return `<div class="activity"><div class="buy-bar out-bar tappable" ${log}><span>🎉 <b>${out === me ? 'You' : esc(v.players[out].name)} went out!</b>${
      stump ? '<small>Laid down and went out in one turn!</small>' : ''
    }</span></div></div>`;
  }
  // the next card's buy question comes straight after a buy, so it starts with who bought the last one
  const bought = main && v.phase === 'draw' && recentBuy();
  if (bought) {
    const lead = `${logHTML({ ...bought, text: bought.text.replace(/ \(.*\)\.$/, '') }, v)}. `;
    // the wide bar says it in its strip (twice once the timer runs: the light words and their dark copy)
    main = main.includes('<span class="say">') ? main.replaceAll('<span class="say">', `<span class="say">${lead}`) : main.replace('<span>', `<span>${lead}`);
  }
  // a mistake of yours (like a Shanghai call that missed) shows above a prompt instead of hiding behind it
  if (main && f && f.bad) main = `<div class="buy-bar flash bad"><span>${miniCards(esc(f.text), playerNames(v))}</span></div>${main}`;
  if (!main && showFlash) main = `<div class="buy-bar flash tappable ${f.bad ? 'bad' : ''}" ${log}><span>${miniCards(esc(f.text), playerNames(v))}</span></div>`;
  if (!main) {
    const warn = mine && v.phase === 'play' && (lastCardStuck(v) || v.mustPlay.some((id) => v.hand.some((c) => c.id === id)));
    main = `<div class="buy-bar tappable ${mine ? 'ask' : ''} ${warn ? 'warn' : ''}" ${log}><span>${statusText(v)}</span></div>`;
  }
  return `<div class="activity">${main}</div>`;
}

function secondsLeft() {
  return ui.windowDeadline ? Math.max(0, Math.ceil((ui.windowDeadline - Date.now()) / 1000)) : 0;
}

// The buying conversation: the current player decides whether to let others buy, then everyone who can buy is asked at once.
function readyBarHTML(v) {
  const me = v.you;
  const waiting = v.players.filter((p) => !p.ready).map((p) => esc(p.name));
  if (me != null && !v.players[me].ready)
    return `<div class="buy-bar ask wide"><span class="buy-actions"><button class="primary" data-act="ready">I'm ready</button></span>
      ${buyStripHTML(`Look over your cards. ${inTiebreaker(v) ? 'Tiebreaker' : `Round ${v.round + 1}`}: <b>${contractText(v.round)}</b>`)}</div>`;
  return `<div class="buy-bar"><span>Waiting for ${waiting.join(', ')} to be ready…</span></div>`;
}

function buyCostText(v) {
  const left = v.options.buyLimit - v.players[v.you].buysUsed;
  const extra = v.options.buyPenalty;
  const cost = extra ? `It costs ${extra} card${extra === 1 ? '' : 's'}.` : 'No extra cards.';
  const buys = `${left} buy${left === 1 ? '' : 's'} left.`;
  // right after a buy the question starts with who bought, so the cost (which never changes) is left out to keep it
  // short, if you'd already seen it in this game before that buy
  const game = handGameKey();
  if (!ui.costSeen || ui.costSeen.game !== game) ui.costSeen = { game, at: Date.now() };
  if (recentBuy() && ui.costSeen.at < ui.recentBuy.until - RECENT_BUY_MS) return buys;
  return `${cost} ${buys}`;
}

// Where you'd be in line to buy the card on top if everyone ahead of you said Buy too (seating order only, no answers)
function placeInLine(v) {
  const n = v.players.length;
  const after = (s) => (s - v.turn + n) % n;
  const ahead = v.buyEligible.filter((s) => after(s) < after(v.you));
  if (!ahead.length) return "You're first in line.";
  if (ahead.length === 1) return `<b>${esc(v.players[ahead[0]].name)}</b> is ahead of you.`;
  return `${ahead.length} players are ahead of you.`;
}

// Buy / No name the card they're for, so an answer that arrives after that card went can't count for the next one.
// Buy and your own turn's Take are both on the left and both name the card ("Buy 8♣", "Take 8♣"), so left always means
// "I want it". Gold is only ever buying (it costs cards); Take is white (`button.take`), on a white bar (`.buy-bar.mine`).
function buyButtons(top) {
  const off = buyLocked() ? ' disabled' : '';
  return `<button class="primary" data-act="buyAnswer" data-buy="1" data-card="${top.id}"${off}>Buy ${miniCards(esc(cardLabel(top)))}</button>`
    + `<button class="ghost" data-act="buyAnswer" data-buy="0" data-card="${top.id}"${off}>No</button>`;
}

// The dark strip under the wide bar's buttons holds its words (the cost, who just bought, the round's contract). Once
// buying opens it's the timer too: the seconds join the words and a solid gold fill drains across the strip over the
// window's 10 seconds. The words over the gold are a dark copy cut to the fill's width, so every letter reads on
// whichever color it's on. Timed from when the window opened (a negative delay), so a redraw carries on where it was.
// Whose turn the question belongs to, at the start of the strip. Left out right after a buy: the strip starts with who
// bought then, and both wouldn't fit on its one line. A long name is cut (`.who`) for the same reason: a strip that
// wrapped once the seconds joined it would move the buttons.
function turnLead(v) {
  if (recentBuy()) return '';
  return v.turn === v.you ? '<b>Your turn.</b> ' : `<b><span class="who">${esc(v.players[v.turn].name)}</span>'s turn.</b> `;
}

function buyStripHTML(say, timed) {
  const words = (secs) => `<span class="say">${say}</span>${secs ? ` <span class="secs"><span data-countdown>${secondsLeft()}</span>s</span>` : ''}`;
  if (!timed) return `<span class="buy-strip"><span class="strip-row">${words(false)}</span></span>`;
  const elapsed = Math.max(0, BUY_WINDOW_MS - (ui.windowDeadline - Date.now()));
  const anim = `style="animation-duration:${BUY_WINDOW_MS}ms;animation-delay:-${Math.round(elapsed)}ms"`;
  return `<span class="buy-strip"><span class="strip-row">${words(true)}</span><span class="strip-fill" ${anim}></span>`
    + `<span class="strip-row strip-dark" aria-hidden="true" ${anim}>${words(true)}</span></span>`;
}

function buyBarHTML(v) {
  const me = v.you;
  if (v.phase === 'ready') return readyBarHTML(v);
  if (me == null || v.phase !== 'draw') return '';
  const top = v.discardTop;
  const w = v.buyWindow;
  // the countdown is glued to the sentence's last word, so a full line never pushes it onto a line of its own
  const timed = (html) =>
    html.replace(/([^\s>]*)$/, `<span class="with-timer">$1 <span class="countdown" data-countdown>${secondsLeft()}</span></span>`);
  if (w) {
    // everyone who can buy is asked at once; others just see the countdown (in the sentence, so it rides on its last line)
    // allowed buying by mistake? you can still take it until someone gets it
    if (v.turn === me)
      return `<div class="buy-bar"><span>${timed(`Others are deciding whether to buy ${miniCards(esc(cardLabel(top)))}…`)}</span>
        <span class="buy-actions"><button class="ghost" data-act="drawDiscard">Take it</button></span></div>`;
    if (!w.order.includes(me)) return `<div class="buy-bar"><span>${timed(`Others are deciding whether to buy ${miniCards(esc(cardLabel(top)))}…`)}</span></div>`;
    if (w.mine !== undefined) {
      // a Buy still open means someone ahead of you hasn't answered (the first Buy in line gets it)
      const ahead = w.order.slice(0, w.order.indexOf(me));
      const wait = !w.mine
        ? 'Waiting for the others…'
        : ahead.length === 1
          ? `Waiting on <b>${esc(v.players[ahead[0]].name)}</b>, who's ahead of you…`
          : `${ahead.length} players are ahead of you. Waiting for them…`;
      // you can change your mind until the card goes (once it has, this bar is gone)
      return `<div class="buy-bar"><span>${timed(`You said <b>${w.mine ? 'Buy' : 'No'}</b>. ${wait}`)}</span>
        <span class="buy-actions"><button class="ghost" data-act="buyAnswer" data-buy="clear">Change</button></span></div>`;
    }
    // the seconds join the strip and the gold drains across it, so Buy / No stay where the early question had them
    return `<div class="buy-bar ask wide"><span class="buy-actions">${buyButtons(top)}</span>${buyStripHTML(turnLead(v) + buyCostText(v), true)}</div>`;
  }
  // the current player is still choosing: you can already say whether you'd buy it
  if (v.earlyBuy) {
    const who = `<b>${esc(v.players[v.turn].name)}</b>`;
    if (v.earlyBuy.mine !== undefined) {
      const line = v.earlyBuy.mine ? ` ${placeInLine(v)}` : '';
      return `<div class="buy-bar"><span>You said <b>${v.earlyBuy.mine ? 'Buy' : 'No'}</b> if ${who} lets others buy ${miniCards(esc(cardLabel(top)))}.${line}
        You can change it until they decide.</span>
        <span class="buy-actions"><button class="ghost" data-act="buyAnswer" data-buy="clear">Change</button></span></div>`;
    }
    // just like the question once buying opens (the same strip, still without its timer), so it reads as one question
    // whose timer turns up later, not a second question
    return `<div class="buy-bar ask wide"><span class="buy-actions">${buyButtons(top)}</span>${buyStripHTML(turnLead(v) + buyCostText(v), false)}</div>`;
  }
  if (v.turn === me && v.mustDecide) {
    // Take on the left, where Buy is on other people's turns, in a white bar: nothing here is gold, so it can't be
    // mistaken for the buy question
    const card = miniCards(esc(cardLabel(top)));
    const say = recentBuy() ? `Take ${card} or let others buy it?` : `${turnLead(v)}Take it, or let the others buy it?`;
    return `<div class="buy-bar ask wide mine"><span class="buy-actions"><button class="take" data-act="drawDiscard">Take ${card}</button><button class="ghost" data-act="allowBuy">Let others buy</button></span>
      ${buyStripHTML(say, false)}</div>`;
  }
  return '';
}

function stagingHTML(v, isWild) {
  const me = v.you;
  if (me == null || v.players[me].laid) return '';
  const cfg = roundCfg(v.round);
  const sets = ui.staged.filter((g) => g.type === 'set').length;
  const runs = ui.staged.filter((g) => g.type === 'run').length;
  if (!ui.staged.length) return '';
  // with cards selected, every staged group lights up: tap one to add them (it says so if they don't fit)
  const adding = ui.selected.size > 0;
  const groups = ui.staged
    .map((g, i) => {
      const cards = stagedCards(v, g);
      const run = g.type === 'run' ? stagedRun(g, cards, isWild) : null;
      const built = g.type === 'set' ? buildSet(cards, isWild) : buildRun(run.cards, isWild);
      const min = g.type === 'set' ? SET_MIN : RUN_MIN;
      // complete, still short of cards, or enough cards that don't work yet (e.g. too many jokers); tap to hear why
      const status = built ? '✓' : cards.length < min ? `${cards.length}/${min}` : '!';
      const why = built ? '' : `data-act="stagedWhy" data-i="${i}"`;
      // a run reads in your Sort cards order (high to low too); its cards keep their places, only the reading turns round
      const ordered = run ? run.cards : cards;
      const shown = run && ui.sortDesc ? [...ordered].reverse() : ordered;
      // a joker in a run that could sit somewhere else moves along when tapped
      const movable = (c) => run && isWild(c) && wildSpots(run.cards, run.places, run.cards.indexOf(c), isWild).length > 1;
      const cardAttrs = (c) =>
        `data-staged-card="${c.id}"` +
        (movable(c) ? ` data-act="moveWild" data-i="${i}" data-id="${c.id}" title="Tap to move it"` : '');
      return `<div class="staged ${built ? 'done' : ''} ${adding ? 'target' : ''}" data-act="addToStaged" data-drop="staged" data-i="${i}" title="Select cards and tap to add them">
        <div class="staged-head"><span class="kind ${why ? 'why' : ''}" ${why}>${g.type.toUpperCase()} ${status}</span>
        <button class="unstage" data-act="unstage" data-i="${i}" title="Put these cards back">✕</button></div>
        <div class="staged-cards">${shown
          .map((c) => cardHTML(c, { sm: true, isWild, cls: movable(c) ? 'can-move' : '', attrs: cardAttrs(c) }))
          .join('')}</div></div>`;
    })
    .join('');
  // tappable for your whole turn, ready or not: deciding you're ready is part of the game, and the game says what's
  // wrong if you aren't (the ✓ on each group and the counts still help)
  const canLay = v.turn === me && (v.phase === 'draw' || v.phase === 'play');
  // only count what this round actually asks for
  const need = [cfg.sets && `${sets}/${cfg.sets} set${cfg.sets > 1 ? 's' : ''}`, cfg.runs && `${runs}/${cfg.runs} run${cfg.runs > 1 ? 's' : ''}`].filter(Boolean);
  // the button sits on the count line and the groups scroll sideways in one row, so however much you've staged,
  // the button and your hand below stay on screen
  // with cards selected the hint takes the place of "Your lay down:", so the line still fits in later rounds
  return `<div class="staging"><div class="staging-head"><span class="label">${adding ? '' : 'Your lay down: '}${need.join(' · ')}${
    adding ? ' · <b>Tap or Drag to a Group</b>' : ''
  }</span>
    <button class="primary small" data-act="layDown" ${canLay ? '' : 'disabled'}>Lay down</button></div>
    <div class="staged-row hscroll">${groups}</div></div>`;
}

// "New set" / "New run" spots for the groups the round still needs, set first and run second. They show while cards
// are lifted out of the hand (before anything is staged, minus any the cards can't start, see markMisfits), or to
// tap for 2 or more selected cards. placeSpots() floats them next to your staged groups (or just above the hand), so showing them
// never moves anything mid-drag.
function newGroupSpotsHTML(v) {
  const me = v.you;
  if (me == null || v.players[me].laid || v.phase === 'roundOver' || v.phase === 'gameOver') return '';
  const cfg = roundCfg(v.round);
  const count = (type) => ui.staged.filter((g) => g.type === type).length;
  // with 2 or more cards selected, the spots the selection could start also show without dragging, to tap
  // (taking the place of the old Make set / Make run buttons); one selected card shows nothing
  const isWild = wildTest(v.options);
  const sel = selectedCards(v);
  const fits = (type) => sel.length >= 2 && !ui.dockCollapsed && spotKinds(sel, isWild).includes(type);
  const spot = (type) =>
    `<div class="new-group ${fits(type) ? 'fits' : ''}" data-drop="newGroup" data-type="${type}" ${fits(type) ? `data-act="stage"` : ''}><span class="plus">+</span>New ${type}</div>`;
  const types = ['set', 'run'].filter((type) => count(type) < cfg[`${type}s`]);
  if (!types.length) return '';
  // before anything is staged the spots keep fixed places (set left, run right); after that only the ones showing take room
  return `<div class="spots-float ${types.some(fits) ? 'tap' : ''} ${ui.staged.length ? '' : 'fixed'}">${types.map(spot).join('')}</div>`;
}

function handHTML(v, isWild) {
  const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
  const cards = ui.order.filter((id) => !stagedIds.has(id)).map((id) => v.hand.find((c) => c.id === id)).filter(Boolean);
  const n = ui.selected.size;
  // the row under the hand: Clear (with cards selected) and Undo on the left, Hide in the middle, Sort on the right.
  // Undo shares the left with Clear because beside Sort there isn't room on a phone for both on one line.
  const left = [];
  if (n) left.push('<button class="ghost" data-act="clearSel">Clear</button>');
  if (v.canUndo) left.push('<button class="ghost" data-act="undo">Undo</button>');
  const btns = [
    `<div class="hb-left">${left.join('')}</div>`,
    `<button class="ghost hide-hand" data-act="toggleDock" title="Hide my cards" aria-label="Hide my cards"><svg viewBox="0 0 24 14" aria-hidden="true"><path d="M3 3l9 8 9-8"/></svg>Hide</button>`,
    `<div class="hb-right"><button class="ghost" data-act="sort" data-how="${ui.sortMode === 'rank' ? 'suit' : 'rank'}">${ui.sortMode === 'rank' ? 'Sort by suit' : 'Sort by rank'}</button></div>`,
  ];
  return `<div class="hand-area"><div class="hand" id="hand">${cards
    .map((c) =>
      cardHTML(c, {
        isWild,
        cls: `${ui.selected.has(c.id) ? 'sel' : ''} ${ui.fresh.has(c.id) ? 'fresh' : ''}`,
        attrs: `data-card="${c.id}"`,
      })
    )
    .join('')}</div>${v.hand.length ? `<div class="hand-buttons">${btns.join('')}</div>` : ''}</div>`;
}

// The bottom area (status, staged groups, hand) can be tucked away to see more of the table, like putting
// your cards face down. It opens again on your turn.
// looking at the table after the game with your hand lowered: Back to the scores and Show my cards share one row
function peekLowered(v) {
  return v.phase === 'gameOver' && ui.peekTable && ui.dockCollapsed && v.you != null && v.hand.length > 0;
}

function dockHTML(v, isWild) {
  const me = v.you;
  if (me == null) return ui.snap.tour && ui.snap.seat != null ? watchDockHTML(ui.snap) : '';
  // the whole group at the end of a Tables game: nobody holds cards
  if (!v.players[v.turn]) return '';
  // sitting out a tiebreaker: no cards to show, just say so
  if (v.players[me].out) return `<div class="dock"><p class="muted sitting-out">You're sitting out the tiebreaker. Lowest score in it wins.</p></div>`;
  const body = stagingHTML(v, isWild) + handHTML(v, isWild);
  if (peekLowered(v))
    return `<div class="dock collapsed"><div class="peek-row"><button class="primary" data-act="peekTable" data-on="">Back to scores</button><button class="dock-toggle" data-act="toggleDock">Show my cards (${v.hand.length})</button></div></div>`;
  if (ui.dockCollapsed)
    return `<div class="dock collapsed"><button class="dock-toggle" data-act="toggleDock">Show my cards (${v.hand.length}) ▴</button></div>`;
  // before anything is staged, room above the hand for the New set / New run bar (placeSpots), kept whether or not it
  // shows, so picking up cards never moves anything
  const room = !ui.staged.length && newGroupSpotsHTML(v) ? '<div class="spots-room"></div>' : '';
  // the handle at the top says the hand can be swiped down; it takes no room and touches go through it
  return `<div class="dock"><div class="dock-grip" aria-hidden="true"></div>${room}<div class="dock-body">${body}</div></div>`;
}

function hostName(snap) {
  const host = snap.lobby && snap.lobby.seats.find((s) => s.isHost);
  return host ? host.name : 'the host';
}

// What players see while the host is away: they left on purpose (they said goodbye), or we lost touch with them.
function hostAwayText(snap) {
  if (snap.isHost || (snap.status === 'connected' && !snap.hostLeft)) return '';
  const name = `<b>${esc(hostName(snap))}</b>`;
  if (snap.hostLeft) return `${name} left the game. It's paused until they open it again.`;
  return `Lost touch with ${name}. Waiting for them to come back…${snap.status === 'slow' ? " If you're on mobile data, try Wi-Fi." : ''}`;
}

function gameHTML(snap) {
  const v = snap.view;
  const isWild = wildTest(v.options);
  const away = hostAwayText(snap);
  const banner = away
    ? `<div class="conn-banner host-away"><span>${away}</span><button class="small" data-act="leave">Home</button></div>`
    : snap.status === 'error'
        ? `<div class="conn-banner">${esc(snap.error)}</div>`
        : '';
  const me = v.you;
  return `<div class="game">
    ${banner}
    <div class="topbar">
      <span class="heading"><span class="round">${inTiebreaker(v) ? 'Tiebreaker' : `Round ${v.round + 1}/${roundsIn(v.round)}`}</span><span
        class="contract" data-act="showContract">${contractText(v.round)}</span></span>
      <span class="spacer"></span>
      ${
        snap.tour && v.players[v.turn] && snap.tour.phase !== 'tiebreak'
          ? `<span class="table-tag">Table ${(snap.tour.watching ?? snap.tour.table) + 1}</span>`
          : ''
      }
      ${snap.lobby.code && !snap.tour ? `<span class="muted" style="font-size:12px">${snap.lobby.code}</span>` : ''}
      <button class="icon-btn" data-act="modal" data-m="scores">Scores</button>
      <button class="icon-btn" data-act="modal" data-m="menu">☰</button>
    </div>
    ${snap.tour && snap.tour.watching != null ? `<div class="watch-bar"><span><b>Watching table ${snap.tour.watching + 1}</b>${contractText(v.round)}</span><button class="small" data-act="watch" data-table="">Back to my table</button></div>` : ''}
    <div class="players hscroll">${playerChips(v)}</div>
    ${snap.tour ? tableNoteHTML() : ''}
    <div class="table">${tableHTML(v, isWild)}</div>
    <div class="bottom">${newGroupSpotsHTML(v)}${centerHTML(v, isWild)}${dockHTML(v, isWild)}</div>
    ${modalHTML(snap)}
  </div>`;
}

// ---------- modals ----------
function modalHTML(snap) {
  const v = snap.view;
  const t = snap.tour;
  const over = ['scores', 'menu', 'rules', 'log', 'settings', 'install', 'feedback', 'cropPhoto', 'awards'].includes(ui.modal);
  // Tables (BETA): a finished table waits for the others, then everyone sees next round's tables
  // someone just went out: the table and their tile have the stage for a moment first
  if (outMomentOn()) return over ? modalSwitch(snap) : '';
  if (t && (t.phase === 'playing' || t.phase === 'between') && v.phase === 'roundOver') {
    if (!over) return t.phase === 'between' ? nextTablesModal(snap) : tableDoneModal(snap);
  } else if (v.phase === 'roundOver' || v.phase === 'gameOver' || v.phase === 'tieVote') {
    // the end of the game stepped aside to show the table: the way back floats just above the hand's buttons (placePeekBar)
    // (with the hand lowered it sits beside Show my cards instead, in dockHTML)
    if (v.phase === 'gameOver' && ui.peekTable && !over)
      return peekLowered(v) ? '' : '<div class="peek-bar"><button class="primary" data-act="peekTable" data-on="">Back to the scores</button></div>';
    if (!over) return v.phase === 'tieVote' ? tieModal(snap) : resultModal(snap);
  }
  return modalSwitch(snap);
}

function modalSwitch(snap) {
  const v = snap.view;
  const t = snap.tour;
  switch (ui.modal) {
    case 'awards':
      return v.stats ? awardsModal(snap) : '';
    case 'scores':
      // during a Tables game a table's own scores are just this round: the standings across every table say more
      if (t && v.players[v.turn]) return wrapModal('Standings', standingsHTML(snap));
      // from a score screen, which covers the game's 💬
      return wrapModal('Scores', scoresTable(v), '', { headAction: chatCovered(v) ? modalChatButton() : '' });
    case 'rules':
      return rulesModal(v.options, v.players.some((p) => p.bot));
    case 'log':
      return wrapModal(
        'Game log',
        `<div class="log">${[...v.log]
          .reverse()
          .map((e) => `<div class="${e.kind}">${miniCards(esc(e.text), playerNames(v))}</div>`)
          .join('')}</div>`
      );
    case 'menu':
      return menuModal(snap);
    case 'settings':
      return settingsModal();
    case 'install':
      return installModal();
    case 'swap':
      return wrapModal(
        'Swap or add?',
        '<p>Swap your card in for the wild card (you then have to play the wild), or add your card to the end of the run?</p>',
        `<button class="primary" data-act="swapOrAdd" data-choice="swap">Swap for the wild</button><button data-act="swapOrAdd" data-choice="add">Add to the end</button>`
      );
    case 'wild':
      return wrapModal(
        'Which end?',
        '<p>Put the wild card on the low end or the high end of the run?</p>',
        `<button data-act="wildEnd" data-end="low">Low end</button><button data-act="wildEnd" data-end="high">High end</button>`
      );
    default:
      return '';
  }
}

// the title and the Close button stay put; only the middle scrolls
// closeFirst puts Close on the left, for forms whose main button (Send) belongs on the right; headAction is a small
// button that sits at the right end of the title line
function wrapModal(title, body, actions = '', { closeFirst = false, headAction = '', closeLabel = 'Close' } = {}) {
  const close = `<button class="ghost" data-act="closeModal">${closeLabel}</button>`;
  const head = headAction ? `<div class="modal-head"><h2>${title}</h2>${headAction}</div>` : `<h2>${title}</h2>`;
  // playing alone against the computer, these pop-ups pause the game (see gamePaused); say so
  const paused = gamePaused()
    ? `<p class="muted paused-note">${ui.snap.tour ? 'Your table is' : 'The game is'} paused while this is open.</p>`
    : '';
  return `<div class="overlay" data-act="closeModal"><div class="modal framed" data-stop>
    ${head}<div class="modal-body">${paused}${body}</div>
    <div class="actions">${closeFirst ? close + actions : actions + close}</div></div></div>`;
}

// The screens between rounds and at the end cover the 💬 beside SHANGHAI!, so they carry their own in the title bar
// (with the count of new messages; no pop-ups over them). The chat opens over them and closing it comes back.
const chatCovered = (v) => ['roundOver', 'gameOver', 'tieVote'].includes(v.phase);
// pop-ups the chat can open over: the score screens' own (anything else closes the chat while it's open)
const CHAT_OVER_MODALS = ['awards', 'scores'];
function modalChatButton() {
  return mySeat() != null ? chatButtonHTML() : '';
}
function modalHead(title) {
  const chat = modalChatButton();
  return chat ? `<div class="modal-head"><h2>${title}</h2>${chat}</div>` : `<h2>${title}</h2>`;
}

function totalsOf(v) {
  return v.scores.map((s) => s.reduce((a, b) => a + b, 0));
}

// A tie for the win at the end of the game is settled by a vote, then maybe a tiebreaker: the last round's contract
// again, dealt only to the tied players (see tieVote in engine.js)
const inTiebreaker = (v) => !!(v.tiebreak && v.tiebreak.playing);
function namesOf(v, seats, you = true) {
  const names = seats.map((i) => (you && i === v.you ? 'You' : esc(v.players[i].name)));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}
// who won: the engine's winners, or the lowest total for games that ended before it kept them
function winnersOf(v) {
  if (v.winners) return v.winners;
  const t = totalsOf(v);
  const best = Math.min(...t);
  return t.map((_, i) => i).filter((i) => t[i] === best);
}

function scoresTable(v) {
  const totals = totalsOf(v);
  const head = v.players.map((p) => `<th>${esc(p.name)}</th>`).join('');
  const played = Math.max(ROUNDS.length, ...v.scores.map((s) => s.length));
  const rows = Array.from({ length: played }, (_, r) => {
    const cells = v.players.map((_, i) => {
      const s = v.scores[i][r];
      return s == null ? '<td></td>' : `<td class="${s === 0 ? 'zero' : ''}">${s}</td>`;
    });
    // the contract breaks only after a "+" ("1 Set +" / "2 Runs"), so the rounds column stays narrow
    const contract = contractText(r).split(' + ').map((p) => `<span class="nw">${p}</span>`).join(' + ');
    return `<tr><td>${r + 1}. ${contract}</td>${cells.join('')}</tr>`;
  }).join('');
  // a tie for the win played off: its own row, under the totals it doesn't change
  const tb = v.tiebreak && (v.tiebreak.playing || v.tiebreak.points) ? v.tiebreak : null;
  const tbRow = tb
    ? `<tr class="tiebreak"><td>Tiebreaker · ${contractText(v.round)}</td>${v.players
        .map((_, i) => (tb.points && tb.points[i] != null ? `<td class="${tb.points[i] === 0 ? 'zero' : ''}">${tb.points[i]}</td>` : '<td></td>'))
        .join('')}</tr>`
    : '';
  // a crown on the lowest total (on each, if tied) once a round has been scored; at the end, on the winners
  const scored = v.scores.some((s) => s.some((x) => x != null));
  const best = scored ? Math.min(...totals) : null;
  const crowned = (t, i) => (v.phase === 'gameOver' ? winnersOf(v).includes(i) : t === best);
  const crown = '<span class="crown" role="img" aria-label="in the lead">👑</span>';
  // four players fit across a phone; a fifth or more scrolls sideways, with the rounds column held in place
  return `<div class="scores-wrap"><table class="scores" style="--n:${v.players.length}"><tr><th>Round</th>${head}</tr>${rows}<tr class="total"><td>Total</td>${totals
    .map((t, i) => `<td>${t}${scored && crowned(t, i) ? crown : ''}</td>`)
    .join('')}</tr>${tbRow}</table></div><p class="muted">Lowest total after ${played} rounds wins. A tie for the win is played off in a tiebreaker.</p>`;
}

function resultModal(snap) {
  const v = snap.view;
  const rr = v.roundResult;
  const isWild = wildTest(v.options);
  const totals = totalsOf(v);
  const over = v.phase === 'gameOver';
  const winners = over ? winnersOf(v) : [];
  const tb = over && v.tiebreak && v.tiebreak.points ? v.tiebreak : null;
  // at the end, winners first, then by total
  const order = v.players
    .map((_, i) => i)
    .sort((a, b) => (over ? winners.includes(b) - winners.includes(a) || totals[a] - totals[b] : rr.points[a] - rr.points[b]));
  const rows = order
    .map((i) => {
      const hand = rr.hands ? rr.hands[i] : [];
      // after a tiebreaker its score is the one that counted for the tied players
      const pts = !tb ? `+${rr.points[i]} · total ${totals[i]}` : tb.points[i] != null ? `tiebreaker ${tb.points[i]} · total ${totals[i]}` : `total ${totals[i]}`;
      return `<div class="result-row ${winners.includes(i) ? 'winner' : ''}"><div class="top"><span>${winners.includes(i) ? '🏆 ' : ''}${esc(v.players[i].name)}${
        rr.winner === i ? ' went out!' : ''
      }</span><span>${pts}</span></div>
      ${leftoverHTML(v, i, hand, isWild)}</div>`;
    })
    .join('');
  let title = `Round ${v.round + 1} done`;
  let sub = '';
  if (over) {
    const me = v.you;
    const won = me != null && winners.includes(me);
    if (won) title = winners.length > 1 ? `👑 ${namesOf(v, winners)} win!` : '👑 You win!';
    else title = `${namesOf(v, winners)} win${winners.length > 1 ? '' : 's'}!`;
    if (won && winners.length > 1) sub = "It's a shared win.";
    else if (won && tb) sub = 'You won the tiebreaker.';
    else if (won) sub = `Lowest total after ${roundsIn(v.round)} rounds.`;
    else if (me != null && tb && tb.seats.includes(me)) sub = 'You lost the tiebreaker.';
    else if (me != null) {
      // your place counts everyone with a lower total ahead of you (the winners always count)
      const place = 1 + v.players.filter((_, i) => i !== me && (winners.includes(i) || totals[i] < totals[me])).length;
      const behind = totals[me] - Math.min(...winners.map((i) => totals[i]));
      sub = `You came ${ordinal(place)}${behind > 0 ? ` · ${behind} behind` : ''}.`;
    }
  }
  let actions = '';
  if (snap.isHost) actions = over ? '<button class="primary" data-act="playAgain">Play again</button>' : '<button class="primary" data-act="nextRound">Deal next round</button>';
  else actions = `<span class="muted">${over ? 'Waiting for the host to start a new game…' : 'Waiting for host…'}</span>`;
  if (!over && rr.winner != null) {
    sub = title;
    title = `${rr.winner === v.you ? 'You' : esc(v.players[rr.winner].name)} went out!`;
  }
  const body = `${sub ? `<p class="muted result-sub">${sub}</p>` : ''}
    ${over && v.stats ? awardsCardHTML(v) : ''}
    ${rr.winner == null && !snap.tour ? `<p class="muted">Nobody went out this ${tb ? 'tiebreaker' : 'round'}.</p>` : ''}
    ${rows}`;
  // between rounds, a player who joined has Leave game first (in red), then Score sheet, then who they're waiting for
  const scoresBtn = '<button class="ghost" data-act="modal" data-m="scores">Score sheet</button>';
  const buttons = over
    ? `${scoresBtn}<button class="ghost" data-act="leave">Home</button>${actions}`
    : snap.isHost
      ? `${scoresBtn}${actions}`
      : `<button class="danger" data-act="leave">Leave game</button>${scoresBtn}${actions}`;
  // between rounds: from below, so the table stays in view
  if (!over) {
    // lowered, the host keeps the Deal button; everyone else sees who they're waiting for
    const wait = `Waiting for ${esc(hostName(snap))} to deal round ${v.round + 2}…`;
    return resultSheet(modalHead(title), body, buttons, snap.isHost ? actions : `<p class="sheet-wait">${wait}</p>`);
  }
  // the end of the game: in the middle as before. Looking around (the table, the score sheet) sits in the results,
  // under the awards card, so the bottom is only Home and what comes next
  const look = `<div class="look-links">${
    snap.tour ? '' : '<button class="look-link" data-act="peekTable" data-on="1">🃏 See the table</button>'
  }<button class="look-link" data-act="modal" data-m="scores">📋 Score sheet</button></div>`;
  const next = snap.isHost
    ? '<button class="primary wide" data-act="playAgain">Play again</button>'
    : `<span class="muted end-wait">Waiting for ${esc(hostName(snap))} to start a new game…</span>`;
  // framed like the other pop-ups: with lots of players only the results scroll, and the buttons stay in view
  return `<div class="overlay"><div class="modal framed game-over">
    ${modalHead(title)}
    <div class="modal-body result-body">${sub ? `<p class="muted result-sub">${sub}</p>` : ''}
      ${v.stats ? awardsCardHTML(v) : ''}${look}
      ${rr.winner == null && !snap.tour ? `<p class="muted">Nobody went out this ${tb ? 'tiebreaker' : 'round'}.</p>` : ''}
      ${rows}</div>
    <div class="actions end-actions"><button class="ghost" data-act="leave">Home</button>${next}</div>
  </div></div>`;
}

// ---------- how everyone played ----------
// The game-over pop-up opens with a card that teases the awards ("🚨 Shanghai Sheriff: Lou · 🎯 Most Wanted: You");
// tapping it shows each player's report card: place and total, their award badges and three of their numbers. Only
// at the end of a game, and only for games that kept the counts (see newStats in engine.js).
function awardsCardHTML(v) {
  const awards = gameAwards(v.stats, v.scores);
  const me = v.you;
  const mine = awards.find((a) => a.seats.includes(me));
  const other = awards.find((a) => a !== mine && !a.seats.includes(me));
  const tease = [other, mine]
    .filter(Boolean)
    .map((a) => `${a.emoji} ${a.title}: ${namesOf(v, a.seats)}`)
    .join(' · ');
  return `<button class="awards-card" data-act="modal" data-m="awards"><span class="medal" aria-hidden="true">🏅</span><span class="txt"><b>How everyone played</b>${
    tease ? `<span>${tease}</span>` : ''
  }</span><span class="go" aria-hidden="true">›</span></button>`;
}

function awardsModal(snap) {
  const v = snap.view;
  const totals = totalsOf(v);
  const winners = winnersOf(v);
  const awards = gameAwards(v.stats, v.scores);
  const order = v.players.map((_, i) => i).sort((a, b) => winners.includes(b) - winners.includes(a) || totals[a] - totals[b]);
  // a place counts everyone ahead: the winners, then lower totals
  const placeOf = (j) => (winners.includes(j) ? 1 : 1 + v.players.filter((_, i) => i !== j && (winners.includes(i) || totals[i] < totals[j])).length);
  const cards = order
    .map((i) => {
      const won = winners.includes(i);
      const badges = awards
        .filter((a) => a.seats.includes(i))
        .map((a) => `<span class="badge">${a.emoji} ${a.title}${a.seats.length > 1 ? ' <span class="tie">tie</span>' : ''}</span>`)
        .join('');
      const facts = playerFacts(v.stats, v.scores, i, awards)
        .map((f) => `<div><b>${f.n}</b>${f.label}</div>`)
        .join('');
      return `<div class="report ${won ? 'winner' : ''}"><div class="top"><span>${won ? '👑 ' : ''}${esc(v.players[i].name)}${i === v.you ? ' (you)' : ''}</span><span>${ordinal(
        placeOf(i)
      )} · ${totals[i]}</span></div>${badges ? `<div class="badges">${badges}</div>` : ''}<div class="facts">${facts}</div></div>`;
    })
    .join('');
  const again = snap.isHost ? '<button class="primary" data-act="playAgain">Play again</button>' : '';
  return wrapModal('How everyone played', `<div class="reports">${cards}</div>`, again, {
    closeFirst: true,
    closeLabel: 'Back',
    headAction: modalChatButton(),
  });
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// A tie for the win is always played off (never shared): the host deals a tiebreaker, the last round's contract again
// for just the tied players. A tiebreaker that ties again comes back here for another, just the ones still tied.
function tieModal(snap) {
  const v = snap.view;
  const tb = v.tiebreak;
  const me = v.you;
  const again = (tb.count || 1) > 1;
  const mine = me != null && tb.seats.includes(me);
  const others = tb.seats.filter((i) => i !== me);
  const who = mine ? (others.length === 1 ? `You and ${esc(v.players[others[0]].name)}` : `You, ${namesOf(v, others)}`) : namesOf(v, tb.seats);
  const all = tb.seats.length > 2 ? 'all' : 'both';
  const sub = again
    ? `${who} tied again in the tiebreaker, with ${tb.points[tb.seats[0]]}.`
    : `${who} ${all} have ${totalsOf(v)[tb.seats[0]]}.`;
  const just = mine && tb.seats.length === 2 ? 'just the two of you' : `just ${namesOf(v, tb.seats)}`;
  const actions = snap.isHost
    ? `<button class="primary" data-act="nextRound">Deal ${again ? 'another' : 'the'} tiebreaker</button>`
    : `<span class="muted">Waiting for ${esc(hostName(snap))} to deal the tiebreaker…</span>`;
  return `<div class="overlay"><div class="modal framed">
    ${modalHead(again ? 'Tied again!' : "It's a tie!")}
    <div class="modal-body result-body">
    <p class="muted result-sub">${sub}</p>
    <p>${mine ? 'You play' : 'They play'} a <b>tiebreaker</b>: round ${v.round + 1} (${contractText(v.round)}) again, ${just}. Lowest score in it wins.</p>
    </div>
    <div class="actions"><button class="ghost" data-act="modal" data-m="scores">Score sheet</button>${actions}</div>
  </div></div>`;
}

function menuModal(snap) {
  const v = snap.view;
  const items = [
    '<button class="ghost" data-act="modal" data-m="scores">Score sheet</button>',
    '<button class="ghost" data-act="modal" data-m="log">Game log</button>',
    '<button class="ghost" data-act="modal" data-m="rules">Rules</button>',
    '<button class="ghost" data-act="modal" data-m="settings">Settings</button>',
    '<button class="ghost" data-act="modal" data-m="feedback">Send feedback</button>',
  ];
  if (snap.isHost) {
    if (snap.lobby.code) items.push(`<button class="ghost" data-act="share">Share invite link (${snap.lobby.code})</button>`);
    snap.lobby.seats.forEach((s, i) => {
      if (s.isHost) return;
      if (!s.connected && !s.bot) items.push(`<button class="ghost" data-act="toggleBot" data-seat="${i}">Let the computer play for ${esc(s.name)}</button>`);
      else if (s.standIn)
        items.push(`<button class="ghost" data-act="toggleBot" data-seat="${i}">Give ${esc(s.name)}'s seat back to them</button>`);
    });
  }
  items.push(`<button class="danger" data-act="leave">${snap.isHost && !snap.solo ? 'Leave (game pauses for everyone)' : 'Leave game'}</button>`);
  const skill = skillLabel(snap.lobby.options, snap.lobby.seats);
  if (skill) items.push(`<p class="menu-note">Computer skill: ${esc(skill)}</p>`);
  return wrapModal('Menu', `<div class="menu-list">${items.join('')}</div>`);
}

// Your own preferences. They're saved in this browser, so they come back next time on this device.
function settingsModal() {
  const choice = (act, val, on, label) => `<button class="${on ? 'on' : ''}" aria-pressed="${on}" data-act="${act}" data-val="${val}">${label}</button>`;
  const backs = CARD_BACKS.map(
    ([key, label]) =>
      `<button class="back-swatch ${ui.cardBack === key ? 'on' : ''}" data-act="setCardBack" data-val="${key}" title="${label}"><span class="card-back" data-back="${key}"></span>${label}</button>`
  ).join('');
  const photo = store.get('cardPhoto');
  const photoSwatch = photo
    ? `<button class="back-swatch ${ui.cardBack === 'photo' ? 'on' : ''}" data-act="setCardBack" data-val="photo" title="Your photo"><span class="card-back" data-back="photo" style="--back-photo: url('${photo}')"></span>Photo</button>`
    : '';
  const newPhoto = `<label class="back-swatch new-photo" title="New photo"><span class="card-back-add"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg></span>New photo<input type="file" accept="image/*" data-field="cardPhoto" hidden></label>`;
  return wrapModal(
    'Settings',
    `<div class="settings">
      <h3>Card back</h3><div class="swatches">${backs}${photoSwatch}${newPhoto}</div>
      <p class="muted back-note">Only you see your card back.</p>
      <h3>Sort cards</h3><div class="seg">${choice('setSortDesc', 0, !ui.sortDesc, 'Low to high')}${choice('setSortDesc', 1, ui.sortDesc, 'High to low')}</div>
      <h3>Sound</h3><div class="seg">${choice('setSound', 1, ui.sound, 'On')}${choice('setSound', 0, !ui.sound, 'Off')}</div>
      <h3>Chat pop-ups</h3><div class="seg">${choice('setChatPopups', 1, ui.chatPopups, 'On')}${choice('setChatPopups', 0, !ui.chatPopups, 'Off')}</div>
      <p class="muted">Messages and emoji pop up under the sender's name. With this off, the chat still works: 💬 shows how many are new.</p>
      ${quickSettingsHTML()}
      <p class="muted">Saved on this device.${canAddToHome() ? ' Phones can clear them if you don\'t play for a while, unless you add the game to your home screen.' : ''}</p>
      ${canAddToHome() ? '<button class="ghost small" data-act="addToHome">Add to your home screen</button>' : ''}
    </div>`
  );
}

// ---------- your own quick reactions ----------
// Settings lists them; changing an emoji or adding a saying happens in its own sheet outside #app (like the feedback
// form), so game updates can't take the text box away mid-word. They stay on this phone and go out as ordinary chat.
function quickSettingsHTML() {
  const custom = ui.quickEmoji.join() !== CHAT_EMOJI.join() || ui.quickSayings.join('\n') !== CHAT_SAYINGS.join('\n');
  const emoji = ui.quickEmoji
    .map((e, i) => `<button class="ghost" data-act="quickEmoji" data-i="${i}" aria-label="Change ${esc(e)}">${esc(e)}</button>`)
    .join('');
  // tap a saying to change it; drag it by the dots to move it (sayingDrag)
  const sayings = ui.quickSayings
    .map((t, i) => `<div class="quick-saying" data-saying="${i}"><span class="quick-grip" data-grip="${i}" title="Drag to move">${GRIP_ICON}</span>
      <button class="quick-text" data-act="quickChange" data-i="${i}" aria-label="Change ${esc(t)}">${esc(t)}</button>
      <button class="ghost small" data-act="quickRemove" data-i="${i}" aria-label="Remove ${esc(t)}">✕</button></div>`)
    .join('');
  const n = ui.quickSayings.length;
  return `<h3 id="quick-chat">Quick reactions</h3>
    <p class="muted quick-note">Tap one to change it to any emoji on your keyboard.</p>
    <div class="quick-emoji">${emoji}</div>
    <h3>Quick sayings</h3>
    ${n > 1 ? '<p class="muted quick-note">Tap one to change it. Drag the dots to move it.</p>' : n ? '<p class="muted quick-note">Tap it to change it.</p>' : ''}
    <div class="quick-sayings">${sayings}${
      n < QUICK_COUNT
        ? `<button class="ghost quick-add" data-act="quickAdd">+ Add a saying (${n} of ${QUICK_COUNT})</button>`
        : '<p class="muted">Remove one to add another.</p>'
    }</div>
    ${custom ? '<button class="link-btn" data-act="quickReset">Reset to default options</button>' : ''}`;
}

const GRIP_ICON = '<svg class="grip-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';

// Moving a saying: drag it by its dots, and the others make room as it passes them. Redraws wait until it's dropped.
function startSayingDrag(e, grip) {
  const row = grip.closest('.quick-saying');
  const rows = [...row.parentNode.querySelectorAll('.quick-saying')];
  if (rows.length < 2) return;
  e.preventDefault();
  const from = rows.indexOf(row);
  const tops = rows.map((r) => r.getBoundingClientRect().top);
  const step = rows.length > 1 ? tops[1] - tops[0] : row.offsetHeight;
  const d = { pointerId: e.pointerId, row, rows, from, to: from, startY: e.clientY, tops, step };
  ui.sayingDrag = d;
  row.classList.add('lifted');
  rows.forEach((r) => r !== row && (r.style.transition = 'transform 0.15s ease-out'));
  const move = (ev) => {
    if (ev.pointerId !== d.pointerId) return;
    // kept within the list
    const dy = Math.max(tops[0] - tops[from], Math.min(tops[rows.length - 1] - tops[from], ev.clientY - d.startY));
    row.style.transform = `translateY(${dy}px)`;
    d.to = Math.max(0, Math.min(rows.length - 1, Math.round(from + dy / step)));
    rows.forEach((r, i) => {
      if (r === row) return;
      const shift = from < d.to && i > from && i <= d.to ? -step : from > d.to && i < from && i >= d.to ? step : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };
  const end = (ev) => {
    if (ev.pointerId !== d.pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    ui.sayingDrag = null;
    if (d.to !== d.from) {
      const list = [...ui.quickSayings];
      list.splice(d.to, 0, ...list.splice(d.from, 1));
      ui.quickSayings = list;
      saveQuick();
    }
    ui.swallowClick = true;
    render();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

function saveQuick() {
  store.set('quickEmoji', ui.quickEmoji);
  store.set('quickSayings', ui.quickSayings);
}

// a saying from the ideas or typed in, added or in place of the one being changed; says why when it can't go in
function addSaying(text) {
  const clean = cleanSaying(text);
  const at = ui.quickEdit && ui.quickEdit.i;
  if (!clean) return 'Write something first.';
  if (ui.quickSayings.some((t, i) => i !== at && t.toLowerCase() === clean.toLowerCase())) return 'You already have that one.';
  if (at != null) ui.quickSayings = ui.quickSayings.map((t, i) => (i === at ? clean : t));
  else if (ui.quickSayings.length >= QUICK_COUNT) return 'Remove one to add another.';
  else ui.quickSayings = [...ui.quickSayings, clean];
  saveQuick();
  ui.quickEdit = null;
  render();
  return '';
}

function syncQuickSheet() {
  let sheet = document.getElementById('quick-sheet');
  const q = ui.modal === 'settings' ? ui.quickEdit : null;
  if (!q) {
    if (sheet) sheet.remove();
    return;
  }
  if (sheet && sheet.quick === q) return;
  if (sheet) sheet.remove();
  sheet = document.createElement('div');
  sheet.id = 'quick-sheet';
  sheet.quick = q;
  let title, body, actions;
  if (q.kind === 'emoji') {
    title = 'New emoji';
    body = `<p>Open your emoji keyboard and pick one. It takes the place of ${esc(ui.quickEmoji[q.i])}.</p>
      <input class="quick-input quick-emoji-input" data-field="quickEmoji" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Emoji">`;
    actions = '<button class="ghost" data-act="quickCancel">Cancel</button>';
  } else if (q.i != null) {
    const ideas = CHAT_IDEAS.filter((t) => !ui.quickSayings.some((s) => s.toLowerCase() === t.toLowerCase()));
    const now = ui.quickSayings[q.i];
    title = 'Change saying';
    body = `<div class="quick-own"><input class="quick-input" data-field="quickSaying" maxlength="${SAYING_MAX}" autocomplete="off" enterkeyhint="done"
        value="${esc(now)}" aria-label="Your saying"><span class="quick-count muted">${Array.from(now).length}/${SAYING_MAX}</span></div>
      ${ideas.length ? `<p class="muted">Or pick one</p><div class="quick-ideas">${ideas
        .map((t) => `<button class="say" data-act="quickIdea">${esc(t)}</button>`)
        .join('')}</div>` : ''}`;
    actions = `<button class="link-btn quick-delete" data-act="quickRemove" data-i="${q.i}">Remove</button>
      <button class="ghost" data-act="quickCancel">Cancel</button><button class="primary" data-act="quickOwn">Save</button>`;
  } else {
    const ideas = CHAT_IDEAS.filter((t) => !ui.quickSayings.some((s) => s.toLowerCase() === t.toLowerCase()));
    title = 'Add a saying';
    body = `${ideas.length ? `<p class="muted">Pick one</p><div class="quick-ideas">${ideas
      .map((t) => `<button class="say" data-act="quickIdea">${esc(t)}</button>`)
      .join('')}</div><p class="muted">Or write your own</p>` : ''}
      <div class="quick-own"><input class="quick-input" data-field="quickSaying" maxlength="${SAYING_MAX}" autocomplete="off" enterkeyhint="done"
        placeholder="Your saying" aria-label="Your saying"><span class="quick-count muted">0/${SAYING_MAX}</span></div>`;
    actions = '<button class="ghost" data-act="quickCancel">Cancel</button><button class="primary" data-act="quickOwn">Add</button>';
  }
  sheet.innerHTML = `<div class="overlay" data-act="quickCancel"><div class="modal framed quick-modal" data-stop>
    <h2>${title}</h2><div class="modal-body">${body}<p class="quick-msg" role="status"></p></div>
    <div class="actions">${actions}</div></div></div>`;
  sheet.addEventListener('click', onClick);
  sheet.addEventListener('input', onQuickInput);
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset.field === 'quickSaying') {
      e.preventDefault();
      quickMsg(addSaying(e.target.value));
    }
  });
  document.body.appendChild(sheet);
  // straight away, inside the tap, so phones bring up the keyboard (at the end of a saying being changed)
  const input = sheet.querySelector('input');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function quickMsg(text) {
  const el = document.querySelector('#quick-sheet .quick-msg');
  if (el) el.textContent = text;
}

function onQuickInput(e) {
  const f = e.target.dataset.field;
  if (f === 'quickSaying') {
    const count = document.querySelector('#quick-sheet .quick-count');
    if (count) count.textContent = `${Array.from(e.target.value).length}/${SAYING_MAX}`;
    quickMsg('');
  } else if (f === 'quickEmoji') {
    const em = oneEmoji(e.target.value);
    if (em) {
      ui.quickEmoji = ui.quickEmoji.map((x, i) => (i === ui.quickEdit.i ? em : x));
      saveQuick();
      ui.quickEdit = null;
      render();
    } else if (e.target.value.trim()) {
      e.target.value = '';
      quickMsg('Only an emoji fits here.');
    }
  }
}

// ---------- your photo as the card back ----------
// The photo is fitted in its own sheet outside #app, like the feedback form, so game updates can't reset a drag or pinch
// halfway through. Drag moves it, pinching (or the slider) zooms, and it always covers the card-shaped window.
const BACK_W = 330; // saved size: sharp at the biggest card on a 3x screen, and small (about 30-50 KB) to keep
const BACK_H = 462;
async function startCardPhoto(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    const src = await shrinkPhoto(file);
    const img = new Image();
    img.src = src;
    await img.decode();
    ui.crop = { src, w: img.naturalWidth, h: img.naturalHeight, zoom: 1, x: null, y: null };
    ui.modal = 'cropPhoto';
    render();
  } catch {
    toast("That photo couldn't be opened. Try a different one.");
  }
}

function syncCropSheet() {
  let sheet = document.getElementById('crop-sheet');
  if (ui.modal !== 'cropPhoto' || !ui.crop) {
    if (sheet) sheet.remove();
    return;
  }
  if (sheet && sheet.crop === ui.crop) return;
  if (sheet) sheet.remove(); // "Choose another" picked a new photo
  sheet = document.createElement('div');
  sheet.id = 'crop-sheet';
  sheet.crop = ui.crop;
  sheet.innerHTML = `<div class="overlay"><div class="modal framed crop-modal" data-stop>
    <div class="modal-head"><h2>Your card back</h2><button class="ghost small" data-act="cancelCrop">Cancel</button></div>
    <div class="modal-body">
      <p class="muted">Drag the photo to move it. Pinch or use the slider to zoom.</p>
      <div class="crop-stage"><img class="crop-img" src="${ui.crop.src}" alt="" draggable="false"><div class="crop-window"></div></div>
      <label class="crop-zoom"><span aria-hidden="true">−</span><input type="range" min="1" max="4" step="0.01" value="${ui.crop.zoom}" data-field="cropZoom" aria-label="Zoom"><span aria-hidden="true">+</span></label>
    </div>
    <div class="actions"><label class="label-btn">Choose another<input type="file" accept="image/*" data-field="cardPhoto" hidden></label><button class="primary" data-act="saveCrop">Use this photo</button></div>
  </div></div>`;
  sheet.addEventListener('click', onClick);
  sheet.addEventListener('change', onChange);
  sheet.addEventListener('input', (e) => {
    if (e.target.dataset.field === 'cropZoom') zoomCrop(Number(e.target.value));
  });
  document.body.appendChild(sheet);
  setupCropStage(sheet.querySelector('.crop-stage'));
}

// the card-shaped window, centered in the stage, in stage pixels
function cropWindow(stage) {
  const sw = stage.clientWidth;
  const sh = stage.clientHeight;
  const h = Math.min(sh * 0.84, ((sw * 0.7) * BACK_H) / BACK_W);
  const w = (h * BACK_W) / BACK_H;
  return { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
}

// the smallest scale that still covers the window; zoom multiplies it
const cropBaseScale = (c, win) => Math.max(win.w / c.w, win.h / c.h);

// keep the photo covering the window, then draw it
function placeCrop(stage) {
  const c = ui.crop;
  const win = cropWindow(stage);
  const s = cropBaseScale(c, win) * c.zoom;
  if (c.x == null) {
    c.x = win.x + (win.w - c.w * s) / 2;
    c.y = win.y + (win.h - c.h * s) / 2;
  }
  c.x = Math.min(win.x, Math.max(win.x + win.w - c.w * s, c.x));
  c.y = Math.min(win.y, Math.max(win.y + win.h - c.h * s, c.y));
  const img = stage.querySelector('.crop-img');
  img.style.width = `${c.w * s}px`;
  img.style.height = `${c.h * s}px`;
  img.style.transform = `translate(${c.x}px, ${c.y}px)`;
  const box = stage.querySelector('.crop-window');
  Object.assign(box.style, { left: `${win.x}px`, top: `${win.y}px`, width: `${win.w}px`, height: `${win.h}px` });
}

// zoom about a point in the stage (the middle of the window unless pinching)
function zoomCrop(zoom, at) {
  const stage = document.querySelector('.crop-stage');
  if (!stage || !ui.crop) return;
  const c = ui.crop;
  const win = cropWindow(stage);
  const p = at || { x: win.x + win.w / 2, y: win.y + win.h / 2 };
  const next = Math.min(4, Math.max(1, zoom));
  const k = next / c.zoom;
  c.x = p.x - (p.x - c.x) * k;
  c.y = p.y - (p.y - c.y) * k;
  c.zoom = next;
  placeCrop(stage);
  const slider = document.querySelector('[data-field="cropZoom"]');
  if (slider && at) slider.value = String(c.zoom); // a pinch moves the slider along
}

function setupCropStage(stage) {
  const pts = new Map();
  let pinch = null;
  const local = (e) => {
    const r = stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, local(e));
    pinch = null;
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !ui.crop) return;
    const prev = pts.get(e.pointerId);
    const p = local(e);
    pts.set(e.pointerId, p);
    if (pts.size === 1) {
      ui.crop.x += p.x - prev.x;
      ui.crop.y += p.y - prev.y;
      placeCrop(stage);
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pinch && pinch.dist > 0) {
        ui.crop.x += mid.x - pinch.mid.x;
        ui.crop.y += mid.y - pinch.mid.y;
        zoomCrop(ui.crop.zoom * (dist / pinch.dist), mid);
      }
      pinch = { dist, mid };
    }
  });
  const up = (e) => {
    pts.delete(e.pointerId);
    pinch = null;
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  placeCrop(stage);
}

// cut the window's part of the photo out at card size and keep it
function saveCrop() {
  const stage = document.querySelector('.crop-stage');
  const c = ui.crop;
  if (!stage || !c) return;
  const win = cropWindow(stage);
  const s = cropBaseScale(c, win) * c.zoom;
  const img = stage.querySelector('.crop-img');
  const canvas = document.createElement('canvas');
  canvas.width = BACK_W;
  canvas.height = BACK_H;
  canvas.getContext('2d').drawImage(img, (win.x - c.x) / s, (win.y - c.y) / s, win.w / s, win.h / s, 0, 0, BACK_W, BACK_H);
  const photo = canvas.toDataURL('image/jpeg', 0.85);
  store.set('cardPhoto', photo);
  if (store.get('cardPhoto') !== photo) return toast("Your photo couldn't be saved on this phone.");
  ui.cardBack = 'photo';
  store.set('cardBack', 'photo');
  applyCardBack();
  ui.crop = null;
  ui.modal = 'settings';
  render();
}

// ---------- feedback ----------
// The form lives in its own element outside #app while it's open, so the redraw on every game update can't take the
// text box (or the keyboard) away mid-sentence. The photo strip and the status line are updated in place.
// ---------- chat ----------
// The 💬 button beside SHANGHAI! opens the chat (#chat-sheet, outside #app like the feedback form, so a game update can't
// wipe what you're typing). New messages pop up under the sender's tile (#chat-pops, placed after every render): two
// at most, the rest counted in a "+3 more" button. Everything people type is shown with textContent or esc(), never as
// markup, and always as chat (a name and a bubble), so it can't pass for a button or a game message.
const CHAT_POP_MS = 5000;
const CHAT_SEEN_KEPT = 10;

// Tables (BETA): the chat has two tabs while the tables play, Table (just the people at your table this round, or the
// one you're watching) and Everyone. Pop-ups follow the tab you're on; the other only adds to the count.
function chatTabs() {
  const t = ui.snap && ui.snap.tour;
  return !!t && (t.phase === 'playing' || t.phase === 'between');
}
function chatTableNow() {
  const t = ui.snap.tour;
  return t.watching ?? t.table;
}
function inChatTab(m, tab = ui.chatTab) {
  const t = ui.snap && ui.snap.tour;
  if (!t) return true;
  if (!chatTabs() || tab === 'all') return m.table == null;
  return m.table === chatTableNow() && m.round === t.round;
}
function chatList(tab = ui.chatTab) {
  return ((ui.session && ui.session.chat) || []).filter((m) => inChatTab(m, tab));
}
function mySeat() {
  return ui.snap ? ui.snap.seat : null;
}
// the newest message you've seen, per game (and per tab), so a count of new ones survives leaving and coming back
const chatSeenKey = (tab) => handGameKey() + (chatTabs() ? `:${tab}` : '');
function chatSeen(tab = ui.chatTab) {
  return store.get('chatSeen', {})[chatSeenKey(tab)] ?? -1;
}
function markChatSeen() {
  const list = chatList();
  const key = handGameKey();
  if (!list.length || !key) return;
  const seen = store.get('chatSeen', {});
  seen[chatSeenKey(ui.chatTab)] = list[list.length - 1].id;
  store.set('chatSeen', Object.fromEntries(Object.entries(seen).slice(-CHAT_SEEN_KEPT)));
}
function chatUnread(tab = ui.chatTab) {
  const seen = chatSeen(tab);
  return chatList(tab).filter((m) => m.id > seen && m.seat !== mySeat()).length;
}

function chatButtonHTML() {
  const n = ui.chatOpen ? 0 : chatTabs() ? chatUnread('table') + chatUnread('all') : chatUnread();
  return `<button class="chat-btn ${ui.chatOpen ? 'on' : ''}" data-act="chat" aria-label="Chat${n ? `, ${n} new` : ''}">💬${
    n ? `<span class="chat-count">${n > 9 ? '9+' : n}</span>` : ''
  }</button>`;
}

// m: a message that just arrived, or null when the whole list came in (on joining or coming back); refused: the host
// turned down one of yours ({ error, text })
function onChat(m, refused) {
  if (refused) return chatRefused(refused.error, refused.text);
  // one of yours went through: any note about the last one is done with
  if (m && m.seat === mySeat()) ui.chatNote = null;
  if (m && m.seat !== mySeat()) {
    beep([1175, 1568], 0.07);
    ui.chatTipAt = Date.now();
  }
  if (ui.chatOpen) markChatSeen();
  // a message in the other tab only adds to its count
  else if (m && ui.chatPopups && inChatTab(m)) {
    const live = ui.chatPops.filter((p) => !isEmojiOnly(p.m.text));
    if (isEmojiOnly(m.text) || live.length < 2) ui.chatPops.push({ m, until: Date.now() + CHAT_POP_MS, open: false });
    else {
      ui.chatMore++;
      ui.chatMoreUntil = Date.now() + 8000;
    }
    setTimeout(placeChatPops, CHAT_POP_MS + 50);
  }
  // your own message always shows, even if you'd scrolled back up to read
  fillChatSheet(!!m && m.seat === mySeat());
  render();
}

function sendChat(text, kind) {
  if (!ui.session) return false;
  const res = ui.session.sendChat(text, chatTabs() ? ui.chatTab : undefined);
  if (!res.ok) {
    chatRefused(res.error);
    return false;
  }
  stats.track('chat_sent', { kind, role: statsRole(ui.snap), ...(chatTabs() ? { to: ui.chatTab === 'table' ? 'table' : 'everyone' } : {}) });
  return true;
}

// A message that didn't go (sent too fast, for one): said in the chat itself, where you're looking, as a line only you
// see, and anything you'd typed goes back in the box. The game's message box is under the chat, so a toast would be missed.
function chatRefused(error, text = '') {
  const sheet = document.getElementById('chat-sheet');
  if (!sheet) return toast(error, true);
  const list = chatList();
  ui.chatNote = { text: error, after: list.length ? list[list.length - 1].id : null };
  const input = sheet.querySelector('[data-field="chatText"]');
  if (text && input && !input.value.trim()) input.value = text;
  fillChatSheet(true);
}

// Big screens (a laptop, or a tablet held sideways): the chat sits down the right side beside the game rather than over
// it, so it can stay open while you play. The game makes room for it (body.chat-docked), nothing points you back to the
// game, and tips don't wait for it. Whether it's open there is remembered (store chatDock), and in a game with other
// people it opens by itself the first time you see that game. Phones keep the sheet that comes up from the bottom.
const CHAT_DOCK_MQ = matchMedia('(min-width: 1200px) and (min-height: 600px)');
const chatDocks = () => CHAT_DOCK_MQ.matches;
// the chat is open and in the way of the game (the sheet over it, not the panel beside it)
const chatCovers = () => ui.chatOpen && !chatDocks();
CHAT_DOCK_MQ.addEventListener('change', () => {
  // made small, a chat left open would cover the game
  if (!chatDocks()) ui.chatOpen = false;
  render();
});
// opens the chat beside the game in a game with other people, once per game, unless you closed it there before
function autoDockChat() {
  const snap = ui.snap;
  if (!chatDocks() || ui.chatOpen || !snap || !snap.view || !snap.lobby || !store.get('chatDock', true)) return;
  const key = handGameKey() || 'game';
  if (ui.chatDockedFor === key) return;
  ui.chatDockedFor = key;
  if (snap.lobby.seats.filter((s) => !s.bot).length < 2) return;
  ui.chatOpen = true;
  markChatSeen();
}

function openChat(highlight = null) {
  if (chatDocks()) store.set('chatDock', true);
  ui.chatOpen = true;
  ui.chatPops = [];
  ui.chatMore = 0;
  ui.chatHighlight = highlight;
  // found the chat already: no need for the tip about it
  if (ui.tip === 'chat') ui.tip = null;
  const seen = store.get('tipsSeen', []);
  if (!seen.includes('chat')) store.set('tipsSeen', [...seen, 'chat']);
  markChatSeen();
  render();
}
function closeChat() {
  if (chatDocks()) store.set('chatDock', false);
  ui.chatOpen = false;
  ui.reactPick = null;
  ui.chatWho = null;
  ui.chatNote = null;
  ui.chatHighlight = null;
  render();
}

// line icons for the chat's title bar, drawn rather than ⚙ / ✕ characters, which phones can turn into color emoji
const GEAR_ICON = `<svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0
  .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65
  0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65
  1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1
  1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65
  1.65 0 0 0-1.51 1z"/></svg>`;
const X_ICON = '<svg class="line-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

// Beside the game the chat starts under the game's top bar, which runs the full width (its height changes with the red
// banner and the iPhone's clock strip, so it's measured)
function placeDockedChat() {
  const bar = document.body.classList.contains('chat-docked') && $app.querySelector('.game > .topbar');
  document.body.style.setProperty('--chat-top', bar ? `${Math.round(bar.getBoundingClientRect().bottom)}px` : '0px');
}

function chatQuickHTML() {
  return [...ui.quickEmoji.map((e) => `<button class="emo" data-chat="emoji">${esc(e)}</button>`),
    ...ui.quickSayings.map((t) => `<button class="say" data-chat="saying">${esc(t)}</button>`)].join('');
}

function syncChatSheet() {
  let sheet = document.getElementById('chat-sheet');
  autoDockChat();
  // beside the game it stays open over every pop-up too (they open in the room left of it)
  const show = ui.chatOpen && ui.snap && ui.snap.view &&
    (chatDocks() || !ui.modal || (CHAT_OVER_MODALS.includes(ui.modal) && chatCovered(ui.snap.view)));
  document.body.classList.toggle('chat-docked', !!show && chatDocks());
  placeDockedChat();
  if (!show) {
    if (sheet) {
      // a half-typed message waits for the chat to open again
      ui.chatDraft = sheet.querySelector('[data-field="chatText"]').value;
      sheet.remove();
      ui.reactPick = null;
    }
    if (!ui.modal) ui.chatOpen = false;
    return;
  }
  if (sheet) {
    // changed in Settings while the chat stayed open beside the game
    const row = sheet.querySelector('.chat-quick');
    const quick = chatQuickHTML();
    if (row.dataset.html !== quick) row.innerHTML = row.dataset.html = quick;
    markChatTabs(sheet);
    markChatTurn(sheet);
    return markChatAway(sheet);
  }
  sheet = document.createElement('div');
  sheet.id = 'chat-sheet';
  const quick = chatQuickHTML();
  // one time: these can be changed (shown in the sheet itself, since tips wait while the chat is open)
  const seen = store.get('tipsSeen', []);
  // Tables (BETA): the first time there are tabs, what each one is (the quick reactions line waits for another time)
  const tabsTip = !store.get('tipsOff', false) && chatTabs() && !seen.includes('chatTabs');
  const tip = !tabsTip && !store.get('tipsOff', false) && !seen.includes('quickChat') && !chatAway(ui.snap);
  // and once there's a message from someone else to try it on, that you can double-tap one to react
  const reactTip = !tip && !tabsTip && !store.get('tipsOff', false) && !seen.includes('reactChat') && !chatAway(ui.snap) &&
    chatList().some((m) => m.seat !== mySeat());
  if (tip || tabsTip || reactTip) {
    const key = tabsTip ? 'chatTabs' : tip ? 'quickChat' : 'reactChat';
    store.set('tipsSeen', [...seen, key]);
    stats.track('tip', { tip: key });
  }
  sheet.innerHTML = `<div class="chat-backdrop" data-chat="close"></div>
    <div class="chat-panel" role="dialog" aria-label="Chat">
      <div class="chat-head"><b>Chat</b><button class="icon-btn" data-chat="edit" title="Change quick reactions" aria-label="Change quick reactions">${GEAR_ICON}</button><button class="icon-btn" data-chat="close" title="Close" aria-label="Close">${X_ICON}</button></div>
      <div class="chat-tabs seg" role="tablist" aria-label="Which chat"></div>
      ${tabsTip ? '<p class="chat-tip">Table is just the people at your table this round. Everyone goes to every table.</p>' : ''}
      <div class="chat-turn"></div>
      <div class="chat-msgs"></div>
      ${tip ? `<p class="chat-tip">You can change these quick reactions in Settings, or tap <span class="tip-icon">${GEAR_ICON}</span> up top.</p>` : ''}
      ${reactTip ? '<p class="chat-tip">Double-tap a message to react to it.</p>' : ''}
      <p class="chat-away"></p>
      <div class="chat-quick" data-html="${esc(quick)}">${quick}</div>
      <form class="chat-compose"><input data-field="chatText" maxlength="${CHAT_MAX}" placeholder="Say something…" autocomplete="off" enterkeyhint="send"
        aria-label="Message"><button class="primary">Send</button></form>
    </div>`;
  sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-chat]');
    if (!b) return;
    if (b.dataset.chat === 'close') return closeChat();
    if (b.dataset.chat === 'react') return sendReact(ui.reactPick, b.dataset.e, b.dataset.kind || 'quick');
    if (b.dataset.chat === 'reactAny') return reactAny();
    if (b.dataset.chat === 'reactType') return reactType();
    // the click the phone sends after the tap that opened it lands on the scrim behind it: not a tap to close it
    if (b.dataset.chat === 'reactClose') return Date.now() - reactOpenedAt > 400 && closeReactPick();
    if (b.dataset.chat === 'who') {
      ui.chatWho = ui.chatWho === Number(b.dataset.id) ? null : Number(b.dataset.id);
      return fillChatSheet();
    }
    if (b.dataset.chat === 'tab') {
      closeReactPick();
      ui.chatWho = null;
      ui.chatTab = b.dataset.tab;
      ui.chatNote = null;
      markChatSeen();
      fillChatSheet(true);
      return render();
    }
    if (b.dataset.chat === 'edit') {
      // Settings opens over the chat; closing it comes back to the chat, with the new reactions
      ui.modal = 'settings';
      ui.revealQuick = true;
      return render();
    }
    sendChat(b.textContent, b.dataset.chat);
  });
  sheet.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = sheet.querySelector('input');
    if (!cleanChat(input.value)) return;
    // kept when it can't go, to send again
    if (sendChat(input.value, 'typed')) input.value = '';
  });
  sheet.querySelector('[data-field="chatText"]').value = ui.chatDraft || '';
  markChatTabs(sheet);
  markChatTurn(sheet);
  markChatAway(sheet);
  // the keyboard comes up and goes away with the text box; iPhones scroll the page up to make room, and don't always
  // scroll it back, so put it back where it was
  let scrolled = 0;
  sheet.addEventListener('focusin', () => {
    scrolled = scrollY;
    fitChatSheet();
  });
  sheet.addEventListener('focusout', () => setTimeout(() => {
    if (!sheet.contains(document.activeElement) && scrollY !== scrolled) scrollTo(0, scrolled);
    fitChatSheet();
  }, 50));
  document.body.appendChild(sheet);
  const toMessage = ui.chatHighlight != null;
  fillChatSheet();
  fitChatSheet();
  // and once more after it slides in, in case the phone hadn't laid the list out yet
  const panel = sheet.querySelector('.chat-panel');
  const box = panel.querySelector('.chat-msgs');
  if (!toMessage) panel.addEventListener('animationend', () => chatToEnd(box), { once: true });
  // the keyboard coming up shrinks the list: keep the latest message in view if it was
  let atEnd = chatAtEnd(box);
  box.addEventListener('scroll', () => (atEnd = chatAtEnd(box)), { passive: true });
  if (window.ResizeObserver) new ResizeObserver(() => atEnd && (box.scrollTop = box.scrollHeight)).observe(box);
  swipeToClose(panel);
  holdToReact(box);
}

// Tables (BETA): the Table and Everyone tabs, each with its count of new messages; what you type goes to the one you're on
function markChatTabs(sheet) {
  const el = sheet.querySelector('.chat-tabs');
  const input = sheet.querySelector('[data-field="chatText"]');
  if (!chatTabs()) {
    el.hidden = true;
    input.placeholder = 'Say something…';
    return;
  }
  const k = chatTableNow();
  const tab = (id, label) => {
    const n = id === ui.chatTab ? 0 : chatUnread(id);
    return `<button role="tab" aria-selected="${ui.chatTab === id}" class="${ui.chatTab === id ? 'on' : ''}" data-chat="tab" data-tab="${id}">${label}${
      n ? `<span class="chat-count">${n > 9 ? '9+' : n}</span>` : ''
    }</button>`;
  };
  const html = tab('table', `Table ${k + 1}`) + tab('all', 'Everyone');
  if (el.dataset.html !== html) el.innerHTML = el.dataset.html = html;
  el.hidden = false;
  input.placeholder = ui.chatTab === 'table' ? `Message table ${k + 1}` : 'Message everyone';
}

// The chat covers the game's message box, so when the game needs you (your turn, a buy question, the next round) a bar
// under its title says so, with a button back to the game. It only points the way: the answer is given in the game.
// (Not the early buy question: that's asked at the start of nearly every turn, and waits for you anyway.)
function chatTurnHTML(v) {
  const me = v.you;
  if (me == null || v.players[me].out) return '';
  const top = v.discardTop && miniCards(esc(cardLabel(v.discardTop)));
  let line;
  if (v.phase === 'ready') line = v.players[me].ready ? '' : `<b>${inTiebreaker(v) ? 'Tiebreaker' : `Round ${v.round + 1}`}!</b> Look over your cards.`;
  else if (v.turn === me && (v.phase === 'draw' || v.phase === 'play')) {
    const d = v.phase === 'draw' && lastLog(v, (e) => DISCARD_KINDS.includes(e.kind));
    const more = v.mustDecide ? `Take ${top} or let others buy it?` : d ? logHTML(d, v) : '';
    line = `<b>Your turn!</b>${more ? `<small>${more}</small>` : ''}`;
  } else if (v.phase === 'draw' && v.buyWindow && v.buyWindow.order.includes(me) && v.buyWindow.mine === undefined)
    line = `<b>Buy ${top}?</b> <span class="countdown" data-countdown>${secondsLeft()}</span>`;
  return line ? `<span class="chat-turn-text">${line}</span><button class="primary small" data-chat="close">Go to game</button>` : '';
}
function markChatTurn(sheet) {
  const el = sheet.querySelector('.chat-turn');
  const html = ui.snap && ui.snap.view ? chatTurnHTML(ui.snap.view) : '';
  // the countdown ticks by itself, so only redraw when the words change (a redraw would restart the pulse)
  const key = html.replace(/<span class="countdown"[^]*?<\/span>/, '');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = html;
  el.classList.toggle('on', !!html);
}

// Every message goes through the host's phone, so while they're away the chat can be read but not added to: say so
// in place of the quick reactions and the text box (a half-typed message stays for when they're back).
const chatAway = (snap) => !!snap && !snap.isHost && (snap.status !== 'connected' || !!snap.hostLeft);
function markChatAway(sheet) {
  const away = chatAway(ui.snap);
  const panel = sheet.querySelector('.chat-panel');
  if (away && panel.contains(document.activeElement)) document.activeElement.blur();
  const changed = panel.classList.contains('away') !== away;
  panel.classList.toggle('away', away);
  if (changed && sheet.isConnected && !chatList().length) fillChatSheet();
  sheet.querySelector('.chat-away').innerHTML = away ? `Chat is paused until <b>${esc(hostName(ui.snap))}</b> is back.` : '';
}

// Swiping down closes the chat, as well as Close and tapping outside it. The swipe starts on the title bar, or on the
// messages once they're scrolled to the top (otherwise that swipe scrolls them); never in the quick reactions (they
// scroll sideways) or the text box. The chat follows the finger, then closes past a third of the way down or on a
// flick, and springs back otherwise.
function swipeToClose(panel) {
  let start = null; // { y, x, list }, then dragging once it's clearly a pull down
  let last = []; // recent [time, y], for the flick
  const reset = (back) => {
    if (back && start && start.dragging) {
      panel.style.transition = 'transform 0.2s ease-out';
      panel.style.transform = '';
    }
    start = null;
  };
  panel.addEventListener('touchstart', (e) => {
    const t = e.target;
    const list = t.closest('.chat-msgs');
    if (chatDocks() || e.touches.length !== 1 || t.closest('.chat-quick, .chat-compose, .react-pick, .react-scrim') || (list && list.scrollTop > 0))
      return (start = null);
    start = { y: e.touches[0].clientY, x: e.touches[0].clientX, list, dragging: false };
    last = [[e.timeStamp, start.y]];
  }, { passive: true });
  panel.addEventListener('touchmove', (e) => {
    if (!start) return;
    const y = e.touches[0].clientY;
    const dy = y - start.y;
    const dx = e.touches[0].clientX - start.x;
    if (!start.dragging) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) return reset(false);
      if (dy < -8 || (start.list && start.list.scrollTop > 0)) return reset(false);
      if (dy < 8) return;
      start.dragging = true;
      start.y = y; // follow from here, so the sheet doesn't jump by the first few pixels
      panel.style.transition = 'none';
    }
    e.preventDefault(); // the page and the messages stay put while the chat moves
    panel.style.transform = `translateY(${Math.max(0, y - start.y)}px)`;
    last = [...last.slice(-4), [e.timeStamp, y]];
  }, { passive: false });
  panel.addEventListener('touchend', (e) => {
    if (!start || !start.dragging) return (start = null);
    const y = e.changedTouches[0].clientY;
    const dy = y - start.y;
    const [t0, y0] = last.find(([t]) => e.timeStamp - t < 100) || last[last.length - 1];
    const speed = (y - y0) / Math.max(1, e.timeStamp - t0); // px per ms over the last tenth of a second
    if (dy > panel.offsetHeight / 3 || (dy > 30 && speed > 0.5)) {
      start = null;
      panel.style.transition = 'transform 0.18s ease-in';
      panel.style.transform = 'translateY(100%)';
      setTimeout(closeChat, 170);
    } else reset(true);
  });
  panel.addEventListener('touchcancel', () => reset(true));
}

// Swiping down lowers your hand too, as well as the Hide button, and swiping up on "Show my cards" brings it back. The
// swipe starts around the cards (the room above them, the Lay down line, the Hide / Sort row, empty space), never on a card,
// a staged card, the deck or the discard: those still drag exactly as before. Like the chat, the hand follows the finger
// and goes down past a third of the way or on a flick, otherwise it springs back. Redraws wait while it moves.
let handSwipe = null;
function onHandTouchStart(e) {
  handSwipe = null;
  const t = e.target;
  const dock = t.closest('.dock');
  if (!dock || e.touches.length !== 1 || ui.drag) return;
  const collapsed = dock.classList.contains('collapsed');
  if (collapsed ? !t.closest('.dock-toggle') : t.closest('.card, [data-staged-card], [data-drag], .new-group, input')) return;
  const body = t.closest('.dock-body');
  if (body && body.scrollTop > 0) return; // scrolled down a tall hand: that swipe scrolls it back
  const y = e.touches[0].clientY;
  handSwipe = { dock, collapsed, body, y, x: e.touches[0].clientX, dragging: false, last: [[e.timeStamp, y]] };
}
function onHandTouchMove(e) {
  const h = handSwipe;
  if (!h) return;
  const y = e.touches[0].clientY;
  const dy = y - h.y;
  const dx = e.touches[0].clientX - h.x;
  if (!h.dragging) {
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) return (handSwipe = null); // the staged row scrolling sideways
    if (h.collapsed ? dy > 8 : dy < -8 || (h.body && h.body.scrollTop > 0)) return (handSwipe = null);
    if (Math.abs(dy) < 8) return;
    h.dragging = true;
    h.y = y;
    ui.swiping = true;
    ui.swallowClick = true; // the button the swipe started on doesn't count as tapped
    if (!h.collapsed) h.drop = handDrop(h.dock);
  }
  e.preventDefault();
  if (!h.collapsed) slideHand(h.dock, Math.max(0, y - h.y), h.drop);
  h.last = [...h.last.slice(-4), [e.timeStamp, y]];
}
function onHandTouchEnd(e) {
  const h = handSwipe;
  handSwipe = null;
  if (!h || !h.dragging) return;
  const y = e.changedTouches ? e.changedTouches[0].clientY : h.y;
  const dy = y - h.y;
  const [t0, y0] = h.last.find(([t]) => e.timeStamp - t < 100) || h.last[h.last.length - 1];
  const speed = (y - y0) / Math.max(1, e.timeStamp - t0);
  const done = () => {
    ui.swiping = false;
    render();
  };
  if (h.collapsed) {
    ui.swiping = false;
    return dy < -20 ? raiseHand() : render();
  }
  if (e.type === 'touchend' && (dy > h.dock.offsetHeight / 3 || (dy > 30 && speed > 0.5))) lowerHand(h.dock, h.drop);
  else {
    slideHand(h.dock, 0, h.drop, HAND_SLIDE_MS);
    setTimeout(done, HAND_SLIDE_MS);
  }
}

// Lowering and raising the hand (the Hide button, "Show my cards" or a swipe) slides it, and the deck row, discard,
// SHANGHAI! and activity box above it move down or up with it to where they'll sit, so nothing jumps at the end.
const HAND_SLIDE_MS = 200;
const calmMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// how far everything above the hand drops when it goes down: the open hand's height less the "Show my cards" bar's
function handDrop(dock) {
  const bar = document.createElement('div');
  bar.className = 'dock collapsed';
  bar.style.cssText = 'position: absolute; left: 0; right: 0; visibility: hidden';
  bar.innerHTML = '<button class="dock-toggle">Show my cards (00) ▴</button>';
  dock.parentElement.appendChild(bar);
  const h = bar.offsetHeight;
  bar.remove();
  return Math.max(0, dock.offsetHeight - h);
}

// the hand y pixels down (0 = in place), and the rest of the bottom area along with it, but only as far as drop.
// Held sideways the bottom area is a shaded column of its own, so its contents move and the column stays put.
const SIDEWAYS = matchMedia('(orientation: landscape) and (max-height: 520px)');
function slideHand(dock, y, drop, ms = 0) {
  const along = Math.min(y, drop);
  const bottom = dock.parentElement;
  const moves = SIDEWAYS.matches
    ? [...[...bottom.children].filter((el) => el !== dock).map((el) => [el, along]), [dock, y]]
    : [[bottom, along], [dock, y - along]];
  for (const [el, by] of moves) {
    el.style.transition = ms ? `transform ${ms}ms ease-out` : 'none';
    el.style.transform = by ? `translateY(${by}px)` : '';
  }
  // the table grows into the room the bottom area leaves, in step with it, so the piles it uncovers show as it goes
  // instead of plain felt till the slide is over
  const table = !SIDEWAYS.matches && $app.querySelector('.table');
  if (table) {
    table.style.transition = ms ? `margin-bottom ${ms}ms ease-out` : 'none';
    table.style.marginBottom = along ? `${-along}px` : '';
  }
}

function lowerHand(dock, drop) {
  // putting your cards away lets go of any you'd picked, like Clear
  if (ui.selected.size) {
    ui.selected.clear();
    if (dock) dock.querySelectorAll('.hand .card.sel').forEach((c) => c.classList.remove('sel'));
  }
  if (!dock || calmMotion()) {
    ui.dockCollapsed = true;
    return render();
  }
  ui.swiping = true; // redraws wait till it's down
  slideHand(dock, dock.offsetHeight, drop ?? handDrop(dock), HAND_SLIDE_MS);
  setTimeout(() => {
    ui.dockCollapsed = true;
    ui.swiping = false;
    render();
  }, HAND_SLIDE_MS);
}

function raiseHand() {
  const bar = $app.querySelector('.dock.collapsed');
  const barH = bar ? bar.offsetHeight : 0;
  ui.dockCollapsed = false;
  render();
  const dock = $app.querySelector('.dock:not(.collapsed)');
  if (!bar || !dock || calmMotion()) return;
  // start from where things were (hand out of sight, the rest still down), then slide up
  const drop = Math.max(0, dock.offsetHeight - barH);
  slideHand(dock, dock.offsetHeight, drop);
  dock.getBoundingClientRect();
  slideHand(dock, 0, drop, HAND_SLIDE_MS);
}

// Opens on the latest messages and stays there as new ones come (unless you've scrolled back up to read), and your own
// always brings it to the end. toEnd: scroll to the end regardless.
function fillChatSheet(toEnd = false) {
  const box = document.querySelector('#chat-sheet .chat-msgs');
  if (!box) return;
  const list = chatList();
  const note = ui.chatNote;
  const sheet = document.getElementById('chat-sheet');
  if (sheet) markChatTabs(sheet);
  if (!list.length && !note) {
    const who = chatTabs() ? (ui.chatTab === 'table' ? ` Only table ${chatTableNow() + 1} sees this tab.` : ' Everyone at every table sees this tab.') : '';
    box.innerHTML = `<p class="chat-empty">No messages yet.${who}${chatAway(ui.snap) ? '' : ' Say hi, or tap a quick reaction below.'}</p>`;
    box.dataset.filled = '';
    return;
  }
  const atEnd = chatAtEnd(box);
  box.textContent = '';
  for (const m of list) {
    const row = document.createElement('div');
    const mine = m.seat === mySeat();
    row.className = `chat-msg ${mine ? 'me' : ''} ${isEmojiOnly(m.text) ? 'big' : ''} ${m.id === ui.chatHighlight ? 'hl' : ''}`;
    row.dataset.id = m.id;
    if (!mine) {
      const who = document.createElement('span');
      who.className = 'who';
      who.style.color = chatColor(m.seat);
      who.textContent = m.name;
      const tag = chatTagText(m);
      if (tag) {
        const t = document.createElement('span');
        t.className = 'tag';
        t.textContent = tag;
        who.append(' ', t);
      }
      row.append(who);
    }
    const text = document.createElement('span');
    text.className = 't';
    text.textContent = m.text;
    row.append(text);
    if (m.reacts && m.reacts.length) row.append(...reactsEls(m));
    if (m.id === ui.reactPick) row.classList.add('picking');
    box.append(row);
  }
  if (note) {
    // right after the last message you saw when it was refused, so later messages carry on below it
    const el = document.createElement('p');
    el.className = 'chat-note';
    el.textContent = note.text;
    const who = document.createElement('small');
    who.textContent = 'Only you see this';
    el.append(who);
    const at = note.after != null && box.querySelector(`[data-id="${note.after}"]`);
    if (at) at.after(el);
    else box.prepend(el);
  }
  const hl = ui.chatHighlight != null && box.querySelector(`[data-id="${ui.chatHighlight}"]`);
  if (hl) {
    hl.scrollIntoView({ block: 'center' });
    ui.chatHighlight = null;
  } else if (toEnd || atEnd || box.dataset.filled !== '1') chatToEnd(box);
  box.dataset.filled = '1';
  if (ui.reactPick != null) {
    if (!list.some((m) => m.id === ui.reactPick)) closeReactPick();
    else placeReactPick();
  }
}

// ---------- reactions ----------
// Double-tap a message (or press and hold it) to react to it, like iMessage: six to pick from, or + for any emoji (a grid
// of them, or the phone's own emoji keyboard through Other).
// One each: another takes the place of yours, and yours again takes it back. Quiet: it only shows on the message.

// the little pill on the message's lower corner (each emoji once, with how many when it's more than one), and, once
// tapped, who reacted with what
function reactsEls(m) {
  const me = mySeat();
  const counts = new Map();
  for (const r of m.reacts) counts.set(r.e, (counts.get(r.e) || 0) + 1);
  const pill = document.createElement('button');
  pill.className = `reacts ${m.reacts.some((r) => r.seat === me) ? 'mine' : ''}`;
  pill.dataset.chat = 'who';
  pill.dataset.id = m.id;
  pill.setAttribute('aria-label', 'Who reacted');
  for (const [e, n] of counts) {
    const b = document.createElement('span');
    b.textContent = e;
    if (n > 1) {
      const c = document.createElement('small');
      c.textContent = n;
      b.append(c);
    }
    pill.append(b);
  }
  if (ui.chatWho !== m.id) return [pill];
  const who = document.createElement('p');
  who.className = 'react-who';
  who.textContent = m.reacts.map((r) => `${r.seat === me ? 'You' : r.name} ${r.e}`).join(' · ');
  return [pill, who];
}

const HOLD_MS = 450;
const DOUBLE_TAP_MS = 350;
// double-tap a message, or press and hold it, to react
function holdToReact(box) {
  let hold = null;
  let lastTap = null; // { id, x, y, at } of the last quick tap on a message, for a double tap
  const stop = () => {
    if (hold) clearTimeout(hold.timer);
    hold = null;
  };
  const open = (id) => {
    stop();
    lastTap = null;
    // anything the phone had started selecting would swallow the taps on the reactions
    const sel = window.getSelection && getSelection();
    if (sel && sel.rangeCount) sel.removeAllRanges();
    openReactPick(id);
  };
  box.addEventListener('pointerdown', (e) => {
    const bubble = e.target.closest('.chat-msg > .t');
    stop();
    if (!bubble || e.button > 0 || chatAway(ui.snap)) return;
    const id = Number(bubble.parentElement.dataset.id);
    hold = { id, x: e.clientX, y: e.clientY, at: Date.now(), timer: setTimeout(() => {
      if (navigator.vibrate) navigator.vibrate(10);
      open(id);
    }, HOLD_MS) };
  });
  // moving the finger (scrolling) isn't a hold or a tap
  box.addEventListener('pointermove', (e) => hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 8 && stop());
  box.addEventListener('pointerup', (e) => {
    const h = hold;
    stop();
    if (!h) return;
    const now = Date.now();
    if (lastTap && lastTap.id === h.id && now - lastTap.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      return open(h.id);
    }
    lastTap = { id: h.id, x: e.clientX, y: e.clientY, at: now };
  });
  for (const ev of ['pointercancel', 'pointerleave']) box.addEventListener(ev, stop);
  box.addEventListener('scroll', () => {
    stop();
    lastTap = null;
  }, { passive: true });
  // the phone's own long-press menu (copy, look up) would cover the reactions
  box.addEventListener('contextmenu', (e) => e.target.closest('.chat-msg > .t') && e.preventDefault());
}

let reactOpenedAt = 0;
function openReactPick(id) {
  const panel = document.querySelector('#chat-sheet .chat-panel');
  if (!panel) return;
  closeReactPick();
  ui.reactPick = id;
  reactOpenedAt = Date.now();
  const m = chatList().find((x) => x.id === id);
  const mine = m && (m.reacts || []).find((r) => r.seat === mySeat());
  const scrim = document.createElement('div');
  scrim.className = 'react-scrim';
  scrim.dataset.chat = 'reactClose';
  const pick = document.createElement('div');
  pick.className = 'react-pick';
  pick.setAttribute('role', 'menu');
  pick.setAttribute('aria-label', 'React');
  pick.innerHTML = REACT_EMOJI.map((e) =>
    `<button class="${mine && mine.e === e ? 'on' : ''}" data-chat="react" data-e="${esc(e)}" aria-label="React ${esc(e)}">${esc(e)}</button>`
  ).join('') + `${mine && !REACT_EMOJI.includes(mine.e)
    ? `<button class="on" data-chat="react" data-e="${esc(mine.e)}" aria-label="Take back ${esc(mine.e)}">${esc(mine.e)}</button>` : ''}
    <button class="any" data-chat="reactAny" aria-label="Any emoji">+</button>`;
  panel.append(scrim, pick);
  const row = panel.querySelector(`.chat-msg[data-id="${id}"]`);
  if (row) row.classList.add('picking');
  placeReactPick();
}

function closeReactPick() {
  ui.reactPick = null;
  const panel = document.querySelector('#chat-sheet .chat-panel');
  if (!panel) return;
  panel.querySelectorAll('.react-pick, .react-scrim').forEach((el) => el.remove());
  panel.querySelectorAll('.chat-msg.picking').forEach((el) => el.classList.remove('picking'));
}

// just above the message, on its side (below it when there's no room above); for any emoji, at the top of the
// messages, where the keyboard coming up can't push it out of sight
function placeReactPick() {
  const panel = document.querySelector('#chat-sheet .chat-panel');
  const pick = panel && panel.querySelector('.react-pick');
  if (!pick) return;
  const box = panel.querySelector('.chat-msgs');
  const p = panel.getBoundingClientRect();
  const top = box.getBoundingClientRect().top - p.top;
  const more = pick.classList.contains('more');
  // the grid: as wide as the chat allows (up to 360px), from the top of the messages down over the quick reactions
  if (more) {
    pick.style.width = `${Math.min(p.width - 16, 360)}px`;
    pick.style.maxHeight = `${Math.max(160, p.height - top - 12)}px`;
  }
  const w = pick.offsetWidth;
  const h = pick.offsetHeight;
  const bubble = !more && !pick.classList.contains('typing') && panel.querySelector(`.chat-msg[data-id="${ui.reactPick}"] > .t`);
  let x, y;
  if (bubble) {
    const b = bubble.getBoundingClientRect();
    const mine = bubble.parentElement.classList.contains('me');
    x = mine ? b.right - p.left - w : b.left - p.left;
    y = b.top - p.top - h - 6;
    if (y < top) y = b.bottom - p.top + 6;
  } else {
    x = (p.width - w) / 2;
    y = top + 4;
  }
  pick.style.left = `${Math.max(8, Math.min(x, p.width - w - 8))}px`;
  pick.style.top = `${Math.max(top, Math.min(y, p.height - h - 8))}px`;
}

// + : a grid of emoji to tap (REACT_MORE), at the top of the messages; Other… at its foot opens the phone's keyboard
// for anything else (a web page can't open the emoji keyboard itself, so it says where the emoji key is)
function reactAny() {
  const pick = document.querySelector('#chat-sheet .react-pick');
  if (!pick) return;
  pick.classList.add('more');
  pick.innerHTML = `<div class="react-grid">${REACT_MORE.map(([name, list]) =>
    `<p class="react-group">${esc(name)}</p><div class="react-cells">${list.map((e) =>
      `<button data-chat="react" data-kind="more" data-e="${esc(e)}" aria-label="React ${esc(e)}">${esc(e)}</button>`).join('')}</div>`
  ).join('')}</div>
    <button class="react-other" data-chat="reactType">Other emoji…</button>`;
  placeReactPick();
}

// Other…: the phone's keyboard, in a little box (focused inside the tap, so the keyboard comes up)
function reactType() {
  const pick = document.querySelector('#chat-sheet .react-pick');
  if (!pick) return;
  pick.classList.remove('more');
  pick.classList.add('typing');
  pick.innerHTML = `<input class="react-any" data-field="reactAny" autocomplete="off" autocorrect="off" spellcheck="false"
    placeholder="Any emoji" aria-label="Any emoji"><span class="react-msg" role="status">Tap 😀 on your keyboard.</span>`;
  const input = pick.querySelector('input');
  input.addEventListener('input', () => {
    const e = oneEmoji(input.value);
    if (e) return sendReact(ui.reactPick, e, 'any');
    if (input.value.trim()) {
      input.value = '';
      pick.querySelector('.react-msg').textContent = 'Only an emoji fits here. Tap 😀 on your keyboard.';
    }
  });
  input.focus();
  placeReactPick();
}

function sendReact(id, e, kind) {
  const m = id != null && chatList().find((x) => x.id === id);
  if (document.activeElement && document.activeElement.dataset.field === 'reactAny') document.activeElement.blur();
  closeReactPick();
  if (!m || !ui.session) return;
  const mine = (m.reacts || []).find((r) => r.seat === mySeat());
  // the one you'd already picked takes it back
  const res = ui.session.sendReact(id, mine && mine.e === e ? '' : e);
  if (!res.ok) return chatRefused(res.error);
  stats.track('chat_react', { kind: mine && mine.e === e ? 'undo' : kind, role: statsRole(ui.snap) });
}

// Tables (BETA): a small tag after the name: the table someone's at (in Everyone), or that they're watching (in Table)
function chatTagText(m) {
  const t = ui.snap && ui.snap.tour;
  if (!t) return '';
  if (m.table != null) return m.watching ? 'watching' : '';
  const k = tableOfSeat(t, m.seat);
  return chatTabs() && k >= 0 ? `Table ${k + 1}` : '';
}

const chatAtEnd = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 40;
// again on the next frame: iPhones can lay the list out late (a sheet that's still sliding in, the keyboard coming up)
function chatToEnd(box) {
  box.scrollTop = box.scrollHeight;
  requestAnimationFrame(() => (box.scrollTop = box.scrollHeight));
}

// With the keyboard up, iPhones don't shrink the page, so the sheet goes just above it: its bottom at the bottom of what
// you can see (visualViewport), measured from the top, since a home screen app can report innerHeight as the shrunk
// size and the sheet then hid behind the keyboard. The keyboard is only up while the text box is being typed in:
// otherwise the sheet sits at the bottom, whatever the phone last said about its size (it doesn't always say when the
// keyboard has gone, which left the chat hanging up top over a gap).
function fitChatSheet() {
  const panel = document.querySelector('#chat-sheet .chat-panel');
  const vv = window.visualViewport;
  if (!panel || !vv) return;
  const typing = document.activeElement && document.activeElement.matches('#chat-sheet input');
  if (!typing) {
    panel.style.top = panel.style.bottom = panel.style.maxHeight = panel.style.height = '';
    return;
  }
  // beside the game (a big tablet's keyboard): the whole column, down to the top of the keyboard
  if (chatDocks()) {
    const under = parseFloat(getComputedStyle(document.body).getPropertyValue('--chat-top')) || 0;
    Object.assign(panel.style, { top: `${vv.offsetTop + under}px`, bottom: 'auto', maxHeight: '', height: `${vv.height - under}px` });
    return;
  }
  const top = safeTop();
  panel.style.maxHeight = `${Math.max(220, vv.height - 24 - top)}px`;
  panel.style.bottom = 'auto';
  panel.style.top = `${Math.max(vv.offsetTop + top, vv.offsetTop + vv.height - panel.offsetHeight)}px`;
}
window.visualViewport && visualViewport.addEventListener('resize', fitChatSheet);
window.visualViewport && visualViewport.addEventListener('scroll', fitChatSheet);

const CHAT_COLORS = ['#f2c14e', '#7fd1ff', '#ff9f80', '#c3a6ff', '#8ee59b', '#ffb3d9', '#9fe0d0', '#ffd9a0'];
const chatColor = (seat) => CHAT_COLORS[seat % CHAT_COLORS.length];

// Pop-ups under the sender's tile. Kept as the same elements from render to render (so they don't restart their
// animation), only moved. A tile scrolled out of the row puts its pop-up at that edge, with the name.
// Looking at the table after the game: Back to the scores sits just above the row under the hand (Hide / Sort), or
// above Show my cards once it's lowered, so it covers only the lower part of the cards and never a button. With no
// cards left there's no row, and it sits at the bottom.
function placePeekBar() {
  const bar = document.querySelector('.peek-bar');
  if (!bar) return;
  const under = $app.querySelector('.hand-buttons') || $app.querySelector('.dock-toggle');
  bar.style.bottom = under ? `${Math.max(0, innerHeight - under.getBoundingClientRect().top)}px` : '';
  bar.classList.toggle('above', !!under);
}

function placeChatPops() {
  let layer = document.getElementById('chat-pops');
  const now = Date.now();
  ui.chatPops = ui.chatPops.filter((p) => p.open || p.until > now);
  if (ui.chatMoreUntil < now) ui.chatMore = 0;
  const players = $app.querySelector('.players');
  // the score screens between rounds and at the end: just the count on their 💬
  const covered = $app.querySelector('.overlay, .result-sheet');
  const show = players && !ui.modal && !covered && !ui.chatOpen && ui.tour == null && (ui.chatPops.length || ui.chatMore);
  if (!show) {
    if (layer) layer.remove();
    return;
  }
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'chat-pops';
    layer.addEventListener('click', onChatPopClick);
    document.body.appendChild(layer);
  }
  const row = players.getBoundingClientRect();
  const chips = players.querySelectorAll('.chip');
  const keep = new Set();
  let y = row.bottom + 6;
  for (const p of ui.chatPops) {
    const key = String(p.m.id);
    keep.add(key);
    const emoji = isEmojiOnly(p.m.text);
    let el = layer.querySelector(`[data-pop="${key}"]`);
    if (!el) {
      el = document.createElement('div');
      el.dataset.pop = key;
      el.className = emoji ? 'chat-pop' : 'chat-bubble';
      const who = document.createElement('span');
      who.className = 'who';
      const tag = chatTagText(p.m);
      who.textContent = tag ? `${p.m.name} · ${tag}` : p.m.name;
      const text = document.createElement('span');
      text.className = 't';
      text.textContent = p.m.text;
      el.append(who, text);
      if (!emoji) el.insertAdjacentHTML('beforeend', '<button class="x" aria-label="Close">✕</button>');
      layer.append(el);
    }
    el.classList.toggle('open', p.open);
    const t = ui.snap && ui.snap.tour;
    const chip = chips[t ? t.viewSeats.indexOf(p.m.seat) : p.m.seat];
    const c = chip ? chip.getBoundingClientRect() : row;
    const mid = (c.left + c.right) / 2;
    const side = mid > row.right - 16 ? 'right' : mid < row.left + 16 ? 'left' : null;
    // no tile here (they're at another table, or watching): the name shows, as at an edge
    el.classList.toggle('edge', !!side || !chip);
    el.dataset.side = side || '';
    // kept over the row of tiles (half the screen on a phone held sideways)
    const w = el.offsetWidth;
    const lo = Math.max(8, row.left + 4);
    const hi = Math.max(lo, Math.min(document.documentElement.clientWidth - 8, row.right - 4) - w);
    if (emoji) {
      el.style.left = `${side === 'right' ? hi : side === 'left' ? lo : Math.max(lo, Math.min(hi, mid - w / 2))}px`;
      el.style.top = `${c.bottom + 2}px`;
      continue;
    }
    const left = side === 'right' ? hi : side === 'left' ? lo : Math.max(lo, Math.min(hi, mid - 32));
    el.style.left = `${left}px`;
    el.style.top = `${y}px`;
    el.style.setProperty('--tail', `${Math.max(12, Math.min(w - 28, mid - left - 8))}px`);
    y += el.offsetHeight + 6;
  }
  layer.querySelectorAll('[data-pop]').forEach((el) => !keep.has(el.dataset.pop) && el.remove());
  let more = layer.querySelector('.chat-more');
  if (ui.chatMore) {
    if (!more) {
      more = document.createElement('button');
      more.className = 'chat-more';
      layer.append(more);
    }
    more.textContent = `+${ui.chatMore} more · open chat`;
    more.style.top = `${y}px`;
    more.style.left = `${(row.left + row.right) / 2}px`;
  } else if (more) more.remove();
}

function onChatPopClick(e) {
  if (e.target.closest('.chat-more')) return openChat();
  const el = e.target.closest('.chat-bubble');
  const p = el && ui.chatPops.find((x) => String(x.m.id) === el.dataset.pop);
  if (!p) return;
  if (e.target.closest('.x')) ui.chatPops = ui.chatPops.filter((x) => x !== p);
  else if (!p.open) p.open = true;
  else return openChat(p.m.id);
  placeChatPops();
}

function syncFeedbackSheet() {
  let sheet = document.getElementById('feedback-sheet');
  if (ui.modal !== 'feedback') {
    if (sheet) sheet.remove();
    return;
  }
  if (sheet) return;
  sheet = document.createElement('div');
  sheet.id = 'feedback-sheet';
  sheet.innerHTML = feedbackModal();
  sheet.addEventListener('click', onClick);
  sheet.addEventListener('change', onChange);
  document.body.appendChild(sheet);
}

function feedbackModal() {
  const who = ui.name.trim() ? `your name (${esc(ui.name.trim())})` : 'your name';
  return wrapModal(
    'Send feedback',
    `<div class="feedback">
      <p>Tell us what's working, what's confusing, or what you'd like to see. A photo or screenshot helps.</p>
      <textarea data-field="fbText" maxlength="4000" placeholder="Your message"></textarea>
      <input class="fb-website" data-field="fbWebsite" tabindex="-1" autocomplete="off" aria-hidden="true">
      <div class="fb-photos"></div>
      <label class="fb-add">Add photos (up to ${FEEDBACK_PHOTOS})<input type="file" accept="image/*" multiple data-field="fbPhotos" hidden></label>
      <p class="muted">Goes to the developer, with ${who} and your phone type.</p>
      <div class="fb-status"></div>
    </div>`,
    '<button class="primary" data-act="sendFeedback">Send</button>',
    { closeFirst: true }
  );
}

function showFeedbackPhotos() {
  const strip = document.querySelector('.fb-photos');
  if (!strip) return;
  strip.innerHTML = ui.fbPhotos
    .map((src, i) => `<span class="fb-thumb"><img src="${src}" alt="Photo ${i + 1}"><button class="ghost small" data-act="removeFbPhoto" data-i="${i}" aria-label="Remove photo">✕</button></span>`)
    .join('');
  const add = document.querySelector('.fb-add');
  if (add) add.hidden = ui.fbPhotos.length >= FEEDBACK_PHOTOS;
}

// busy shows a moving bar under the text while the message is on its way (it can take several seconds with photos;
// a real percentage would need upload progress, which makes the browser ask the relay first and it doesn't answer)
function feedbackStatus(text, bad = false, busy = false) {
  const el = document.querySelector('.fb-status');
  if (el)
    el.innerHTML = text
      ? `<span class="${bad ? 'err' : 'muted'}">${esc(text)}</span>${busy ? '<div class="fb-progress" role="progressbar" aria-label="Sending"><span></span></div>' : ''}`
      : '';
}

// Phones take big photos; shrink to at most 1600px on the long side as a JPEG before sending
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addFeedbackPhotos(input) {
  const files = [...input.files].slice(0, FEEDBACK_PHOTOS - ui.fbPhotos.length);
  input.value = '';
  for (const f of files) {
    try {
      ui.fbPhotos.push(await shrinkPhoto(f));
    } catch {
      feedbackStatus("That photo couldn't be added. Try a different one.", true);
    }
  }
  showFeedbackPhotos();
}

// e.g. "iPhone · Safari · home screen app · 390×844"
function deviceText() {
  const ua = navigator.userAgent;
  const device = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad'
    : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Other';
  const browser = /EdgiOS|Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : 'other browser';
  return [device, browser, isStandalone() ? 'home screen app' : '', `${screen.width}×${screen.height}`, versionText(), gameText()]
    .filter(Boolean)
    .join(' · ');
}

// The game the feedback was sent from, for the ticket, e.g. "against the computer · One table · round 3 of 7 · computers: Normal".
// Empty from the home screen.
function gameText() {
  const snap = ui.session && ui.snap;
  if (!snap || !snap.lobby) return '';
  const { lobby, view: v } = snap;
  const kind = snap.solo ? 'against the computer' : snap.isHost ? 'your game' : 'joined game';
  const where = !lobby.started ? 'in the lobby' : !v ? '' : v.phase === 'gameOver' ? 'game over' : `round ${v.round + 1} of ${roundsIn(v.round)}`;
  const skill = skillLabel(lobby.options, lobby.seats);
  return [kind, lobby.mode === 'tables' ? 'Tables' : 'One table', where, skill && `computers: ${skill}`].filter(Boolean).join(' · ');
}

// Which release a feedback message came from, for the ticket (players never see it): the commit the deploy
// stamped and when it went out, in the sender's time zone. A copy that wasn't deployed says so.
function versionText() {
  if (!APP_VERSION) return 'version: local copy';
  const when = APP_RELEASED && new Date(APP_RELEASED);
  if (!when || isNaN(when)) return `version ${APP_VERSION}`;
  const at = when.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return `version ${APP_VERSION} (released ${at})`;
}

async function sendFeedback(button) {
  const box = document.querySelector('[data-field=fbText]');
  const message = box ? box.value.trim() : '';
  if (!message) {
    feedbackStatus('Write a message first.', true);
    return;
  }
  button.disabled = true;
  feedbackStatus('Sending…', false, true);
  const slow = ui.fbPhotos.length && setTimeout(() => feedbackStatus('Sending… photos take a moment.', false, true), 3000);
  const payload = {
    message,
    name: ui.name.trim(),
    device: deviceText(),
    photos: ui.fbPhotos.map((src) => ({ type: 'image/jpeg', data: src.slice(src.indexOf(',') + 1) })),
    website: (document.querySelector('[data-field=fbWebsite]') || {}).value || '',
  };
  try {
    // no Content-Type header: a plain-text POST goes straight through without a CORS preflight
    const res = await fetch(FEEDBACK_URL, { method: 'POST', body: JSON.stringify(payload) });
    const out = await res.json();
    clearTimeout(slow);
    if (!out.ok) {
      button.disabled = false;
      feedbackStatus(out.error || "Couldn't send. Try again later.", true);
      return;
    }
    stats.track('feedback', { photos: ui.fbPhotos.length });
    ui.fbPhotos = [];
    const body = document.querySelector('.feedback');
    if (body) body.innerHTML = '<p><b>Thanks!</b> Your message is on its way.</p>';
    button.remove();
  } catch {
    clearTimeout(slow);
    button.disabled = false;
    feedbackStatus("Couldn't send. Check your connection and try again.", true);
  }
}

function rulesModal(o, bots = false) {
  const level = BOT_LEVELS.find(([k]) => k === botLevelFor(o));
  // every round deals the same number of cards: say it once instead of on each round
  const sameDeal = ROUNDS.every((r) => r.deal === ROUNDS[0].deal);
  const rounds = ROUNDS.map((r, i) => `<li>Round ${i + 1}: ${contractText(i)}${sameDeal ? '' : ` (${r.deal} cards)`}</li>`).join('');
  return wrapModal(
    'How to play',
    `<div class="rules">
    <p>Lowest score after ${ROUNDS.length} rounds wins. ${o.deal === '10-12' ? 'Everyone gets 10 cards in rounds 1 to 4 and 12 after that, and each' : sameDeal ? `Everyone gets ${ROUNDS[0].deal} cards each round, and each` : 'Each'} round has a contract you must lay down before you can play on any piles.
    If players tie for the win, they play a tiebreaker: round ${ROUNDS.length} again, just them, until one of them wins.</p>
    <ul>${rounds}</ul>
    <h3>Around the table</h3>
    <ul><li><span class="dealer-badge inline">D</span> marks the dealer. The deal moves one seat each round, and the player after the dealer goes first.</li>
    <li><b class="buys-left">${'$'.repeat(o.buyLimit)}</b> next to a name shows how many buys that player has left this round. They go away once the player lays down.</li>${
      bots ? `<li>Computer players are set to ${level[1]}. ${level[2]}</li>` : ''
    }</ul>
    <h3>Sets &amp; runs</h3>
    <ul><li>Set: 3 or more of the same rank.</li><li>Run: 4 or more in a row, same suit. Aces are high only (J-Q-K-A, never A-2-3-4).</li>
    <li>Jokers are wild${o.twoClubsWild ? ', and so is the 2♣' : '. The 2♣ is NOT wild'}. Every set or run needs more real cards than wild cards (a 4-card run needs 3 real cards), and a run can't have two wild cards next to each other.</li>
    <li>When you make a run with a joker, the joker goes where you put it: select the cards in order (e.g. joker, 8, 9, 10).</li>
    <li>${decksFor(o)} decks with ${decksFor(o) * 2} jokers. When the deck runs out, the discard pile is shuffled into a new deck.</li></ul>
    <h3>Your turn</h3>
    <ul><li>Draw from the deck or take the top discard.</li><li>Lay down your contract (exactly the sets and runs listed). Once you're down you can add cards to anyone's piles, on this turn or later.</li>
    <li>End your turn by discarding one card.</li></ul>
    <h3>Buying</h3>
    <ul><li>At the start of your turn you choose: <b>Take</b> (you take the discard) or <b>Let others buy</b>. You can only draw from the deck after letting others buy.</li>
    <li>If you allow it, everyone who can buy gets 10 seconds to say Buy or No (they can answer early, while you decide). If more than one says Buy, the card goes to whoever plays soonest after you. The buyer gets the card plus ${o.buyPenalty} from the deck.</li>
    <li>Changed your mind? Until someone gets the card, you can still take it, and anyone who answered can change their answer.</li>
    <li>When a card is bought, the card underneath is live again${callsOn(o) ? " (even if it had been Shanghai'd)" : ''}, and you choose again: take it, or allow buying.</li>
    <li>If nobody buys it, you can still take it, or draw from the deck.</li>
    <li>${o.buyLimit} buys per round. Once you've laid down you can't buy.</li></ul>
    ${callsOn(o) ? `    <h3>Shanghai!</h3>
    <ul><li>If anyone discards a card that could have gone on a pile, anyone else can hit <b>SHANGHAI!</b> before the next player draws. The discarder picks up ${o.shanghaiPenalty} cards and that card is dead.</li>
    <li>A card counts as playable if it fits on the end of a pile or could swap out a joker in a run (e.g. a 9 when there's 7, 8, joker, 10).</li>
    <li>Only the card just discarded can be a Shanghai. A card uncovered when someone buys the one on top doesn't count.</li>
    <li>Calling Shanghai when there isn't one ${o.falseCallPenalty ? `costs you ${o.falseCallPenalty} card${o.falseCallPenalty === 1 ? '' : 's'}` : 'costs nothing'}.</li>
    <li>Want to get rid of a playable card on purpose? Before discarding, tap SHANGHAI! yourself. Your discard is declared dead: no penalty, but nobody can pick it up or buy it until another card covers it. (If the card couldn't actually go anywhere, it isn't a Shanghai: you'll get a heads-up and the card stays live.)</li></ul>` : `<h3>Shanghai!</h3>
    <ul><li>Shanghai calls are off in this game. Any discard can be taken or bought, even one that would fit on a pile.</li></ul>`}
    <h3>Swapping wild cards</h3>
    <ul><li>Once you've laid down, if a run on the table has a joker standing in for a card you hold, select that card and tap the run to swap it in. You take the joker.</li>
    <li>You have to play the joker you took before you can discard. Only runs, never sets.</li></ul>
    <h3>Going out</h3>
    <ul><li>You can't go out on a discard. Your last cards (at least 2 on that final turn) have to be played onto piles.</li>
    <li>Made a mistake? Undo takes back plays you made this turn, until you discard. It can even put back a discard you picked up, so you can choose again.</li></ul>
    <h3>Scoring</h3>
    <ul><li>2–9: face value · 10, J, Q, K: 10 · Ace: 20 · Joker${o.twoClubsWild ? ' / 2♣' : ''}: 50</li></ul>
    <h3>Tables <span class="beta">(BETA)</span></h3>
    <ul><li>For a big group: the host picks Tables in the lobby, and several tables of 3 to 8 play the same ${ROUNDS.length} rounds at once.</li>
    <li>After each round, the best 2 at each table move up a table (1 when a table has only 3). At table 1, the winners' table, they stay, and its worst 2 drop all the way to the losers' table. Everyone else stays put.</li>
    <li>Lowest total after ${ROUNDS.length} rounds wins, wherever you finish.</li>
    <li>Done before the other tables? Watch one. Nobody's cards show, and you can chat with that table. The chat has a Table tab (just your table this round) and an Everyone tab.</li></ul>
    </div>`,
    '',
    { headAction: '<button class="ghost small" data-act="replayTour">Show the tour</button>' }
  );
}

// ---------- hand layout & dragging ----------
// Lays the hand out as overlapping fans. When there are too many cards for one row to keep each card's
// corner readable, it wraps into more rows (each tucked half under the one above) and, for really big
// hands, shrinks the cards a little.
function layoutHand() {
  const hand = document.getElementById('hand');
  if (!hand) return;
  const cards = [...hand.querySelectorAll('.card')];
  const root = getComputedStyle(document.documentElement);
  const baseW = parseFloat(root.getPropertyValue('--cw')) || 62;
  const baseH = parseFloat(root.getPropertyValue('--ch')) || 88;
  // the width the hand actually has (the whole page in portrait, less in a landscape layout)
  const area = hand.closest('.dock') || document.documentElement;
  const avail = Math.min(area.clientWidth - 20, 1200);
  const n = cards.length;
  const fit = (scale) => {
    const cw = baseW * scale;
    const minStep = Math.max(22, cw * 0.36); // enough to read the rank and suit in the corner
    const perRowMax = Math.max(1, Math.floor((avail - cw) / minStep) + 1);
    const rows = Math.max(1, Math.ceil(n / perRowMax));
    return { scale, cw, ch: baseH * scale, rows, perRow: Math.ceil(n / rows) };
  };
  // shrink only when even two rows aren't enough
  let L = fit(1);
  if (L.rows > 2) L = fit(0.85);
  if (L.rows > 2) L = fit(0.75);
  const step = L.perRow > 1 ? Math.min(L.cw * 0.7, (avail - L.cw) / (L.perRow - 1)) : 0;
  const rowGap = L.ch * 0.5;
  hand.style.setProperty('--cw', `${L.cw}px`);
  hand.style.setProperty('--ch', `${L.ch}px`);
  hand.style.width = `${L.cw + step * Math.max(0, L.perRow - 1)}px`;
  hand.style.height = `${L.ch + 22 + rowGap * (L.rows - 1)}px`;
  const slots = handSlots(n, { step, perRow: L.perRow, rowGap, cw: L.cw });
  cards.forEach((el, i) => placeInSlot(el, slots[i], i));
  Object.assign(hand.dataset, { step, perRow: L.perRow, rowGap, rows: L.rows, cw: L.cw });
}

// Where each of the hand's n slots sits. While dragging, slots gapAt..gapAt+gapLen-1 are the empty space
// the dragged cards will drop into. The space is at least 60% of a card wide so it shows up even in a
// crowded hand, and it comes out of the other cards' overlap in that row, so the hand never gets wider.
function handSlots(n, g, gapAt = -1, gapLen = 0) {
  const isGap = (i) => i >= gapAt && i < gapAt + gapLen;
  const gapStep = gapLen ? Math.max(g.step, (g.cw * 0.6 + (gapLen - 1) * g.step) / gapLen) : g.step;
  const room = g.step * (g.perRow - 1);
  const slots = [];
  for (let start = 0; start < n; start += g.perRow) {
    const end = Math.min(n, start + g.perRow);
    // the distance from each slot to the next one in the row
    const steps = [];
    for (let i = start; i < end - 1; i++) steps.push(isGap(i) ? gapStep : g.step);
    const total = steps.reduce((a, b) => a + b, 0);
    if (total > room) {
      const gapTotal = steps.reduce((a, s, k) => a + (isGap(start + k) ? s : 0), 0);
      const plain = steps.filter((s, k) => !isGap(start + k)).length;
      const squeezed = plain ? (room - gapTotal) / plain : 0;
      for (let k = 0; k < steps.length; k++) {
        if (plain && squeezed >= 8) steps[k] = isGap(start + k) ? steps[k] : squeezed;
        else steps[k] *= room / total;
      }
    }
    let left = 0;
    for (let i = start; i < end; i++) {
      slots.push({ left, top: 18 + (start / g.perRow) * g.rowGap });
      left += steps[i - start] || 0;
    }
  }
  return slots;
}

// Cards higher in the hand order sit on top. Odd z-indexes are left free for the drop outlines.
function placeInSlot(el, slot, i) {
  el.style.left = `${slot.left}px`;
  el.style.top = `${slot.top}px`;
  el.style.zIndex = i * 2 + 2;
}

// Dragging works alongside tapping: a press that moves less than 8px is still a tap. Cards dragged within your
// hand rearrange it. Lifted up out of the hand they float with your finger and can be dropped on the discard
// pile, a staged group or a pile on the table. The deck and the discard can be dragged down into your hand to
// draw. Drop targets reach DROP_BUFFER past their edges so a drop doesn't have to be exact.
const DROP_BUFFER = 24;

function handGeo(hand) {
  return {
    step: parseFloat(hand.dataset.step) || 1,
    perRow: Number(hand.dataset.perRow) || 1,
    rowGap: parseFloat(hand.dataset.rowGap) || 1,
    rows: Number(hand.dataset.rows) || 1,
    cw: parseFloat(hand.dataset.cw) || 62,
  };
}

function onPointerDown(e) {
  ui.swallowClick = false;
  const grip = !ui.sayingDrag && e.target.closest('[data-grip]');
  if (grip) return startSayingDrag(e, grip);
  // one drag at a time, and not while the last drop is still sliding into place
  if (ui.drag || $app.querySelector('.hand .settling')) return;
  const pile = e.target.closest('[data-drag]');
  if (pile) return startPileDrag(e, pile);
  const staged = e.target.closest('[data-staged-card]');
  if (staged) return startStagedDrag(e, staged);
  const el = e.target.closest('.hand .card');
  if (!el) return;
  const hand = el.parentElement;
  const cardEls = [...hand.querySelectorAll('.card')];
  const id = Number(el.dataset.card);
  // dragging a selected card brings the other selected cards along
  const group = ui.selected.has(id) ? cardEls.filter((c) => ui.selected.has(Number(c.dataset.card))) : [el];
  const r = el.getBoundingClientRect();
  ui.drag = {
    kind: 'hand',
    el,
    id,
    hand,
    cardEls,
    group,
    held: group.indexOf(el),
    rest: cardEls.filter((c) => !group.includes(c)),
    start: group.map((c) => ({ left: parseFloat(c.style.left), top: parseFloat(c.style.top) })),
    x0: e.clientX,
    y0: e.clientY,
    grabX: e.clientX - r.left,
    grabY: e.clientY - r.top,
    ...handGeo(hand),
    ch: parseFloat(hand.style.getPropertyValue('--ch')) || 88,
    lift: (parseFloat(hand.style.getPropertyValue('--ch')) || 88) * 0.4,
    to: -1,
    outlines: [],
    out: false,
    moved: false,
    pointerId: e.pointerId,
  };
  el.setPointerCapture(e.pointerId);
}

function startPileDrag(e, pile) {
  const card = pile.firstElementChild;
  const r = card.getBoundingClientRect();
  ui.drag = {
    kind: 'pile',
    from: pile.dataset.drag,
    el: pile,
    card,
    x0: e.clientX,
    y0: e.clientY,
    grabX: e.clientX - r.left,
    grabY: e.clientY - r.top,
    lift: r.height * 0.4,
    to: -1,
    outlines: [],
    moved: false,
    pointerId: e.pointerId,
  };
  pile.setPointerCapture(e.pointerId);
}

// A card in a staged group can be dragged back out: into your hand, onto another group or a New set / New run
// spot, or onto the discard pile. It floats at hand size. A swipe that starts sideways scrolls the row of groups
// instead (when it scrolls), so a long lay-down can still be scrolled through.
function startStagedDrag(e, el) {
  const r = el.getBoundingClientRect();
  const hand = document.getElementById('hand');
  const cw = (hand && parseFloat(hand.style.getPropertyValue('--cw'))) || 62;
  const ch = (hand && parseFloat(hand.style.getPropertyValue('--ch'))) || 88;
  const row = el.closest('.staged-row');
  ui.drag = {
    kind: 'pile',
    from: 'staged',
    id: Number(el.dataset.stagedCard),
    i: Number(el.closest('[data-drop="staged"]').dataset.i),
    el,
    card: el,
    row,
    scroll0: row.scrollLeft,
    size: { width: cw, height: ch },
    x0: e.clientX,
    y0: e.clientY,
    grabX: ((e.clientX - r.left) / r.width) * cw,
    grabY: ((e.clientY - r.top) / r.height) * ch,
    lift: ch * 0.4,
    to: -1,
    outlines: [],
    moved: false,
    pointerId: e.pointerId,
  };
  el.setPointerCapture(e.pointerId);
}

function onPointerMove(e) {
  const d = ui.drag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8) return;
  if (d.from === 'staged' && !d.moved && !d.scrolling) {
    const sideways = Math.abs(e.clientX - d.x0) > Math.abs(e.clientY - d.y0);
    d.scrolling = sideways && d.row.scrollWidth > d.row.clientWidth;
  }
  if (d.scrolling) {
    d.row.scrollLeft = d.scroll0 - (e.clientX - d.x0);
    return;
  }
  d.moved = true;
  d.px = e.clientX;
  d.py = e.clientY;
  if (d.kind === 'pile') return movePileDrag(d);
  // lifted clear of the hand, the cards come out of it and float with your finger. It goes by where the held
  // card is (it floats above the finger), and coming back in takes a little more than going out, so it doesn't
  // flicker at the edge.
  const cardsTop = d.hand.getBoundingClientRect().top + 18;
  const heldMiddle = d.py - d.grabY - d.lift + d.ch / 2;
  const out = heldMiddle < cardsTop - (d.out ? 0 : 40);
  if (out !== d.out) (out ? liftOutOfHand : putBackInHand)(d);
  if (out) return moveGhost(d);
  moveInHand(d);
}

function moveInHand(d) {
  const dx = d.px - d.x0;
  // with one row the cards only lift; with several they can move between rows
  const dy = d.rows > 1 ? d.py - d.y0 : Math.min(0, d.py - d.y0);
  if (!d.outlines.length) {
    d.hand.classList.add('drag-on');
    // let the lifted cards float above the dock, unless it's scrolling and has to clip
    const dock = d.hand.closest('.dock-body');
    if (dock && dock.scrollHeight <= dock.clientHeight) dock.classList.add('lifting');
    d.outlines = d.group.map(() => d.hand.appendChild(Object.assign(document.createElement('div'), { className: 'drop-slot' })));
  }
  // the held card follows the finger, floating a little higher so the space under it shows, and the rest of
  // the group fans out from it
  const fan = Math.min(d.step, d.cw * 0.3);
  const held = d.start[d.held];
  d.group.forEach((el, j) => {
    el.classList.add('dragging');
    el.style.zIndex = 200 + j;
    const x = held.left + dx + (j - d.held) * fan - d.start[j].left;
    const y = held.top + dy - d.lift - d.start[j].top;
    el.style.transform = `translate(${x}px, ${y}px)`;
  });
  showGap(d, slotAt(d, held.left + dx - d.held * fan, held.top + dy, d.rest.length));
}

// The slot (counting only the cards staying in the hand) that a card at left/top within the hand would drop into
function slotAt(g, left, top, max) {
  const col = Math.max(0, Math.min(g.perRow - 1, Math.round(left / g.step)));
  const row = Math.max(0, Math.min(g.rows - 1, Math.round((top - 18) / g.rowGap)));
  return Math.min(max, row * g.perRow + col);
}

// Slides the cards staying in the hand aside to open a space at slot `to`, outlined where the cards will land
function showGap(d, to) {
  if (to === d.to) return;
  d.to = to;
  const k = d.outlines.length;
  const slots = handSlots(d.rest.length + k, d, to, k);
  d.rest.forEach((el, i) => placeInSlot(el, slots[i < to ? i : i + k], i < to ? i : i + k));
  d.outlines.forEach((el, j) => {
    el.style.display = '';
    el.style.left = `${slots[to + j].left}px`;
    el.style.top = `${slots[to + j].top}px`;
    el.style.zIndex = (to + j) * 2 + 1;
  });
}

// Closes the space again, with every card back in its place
function closeGap(d, cards) {
  if (d.to === -1) return;
  d.to = -1;
  const slots = handSlots(cards.length, d);
  cards.forEach((el, i) => placeInSlot(el, slots[i], i));
  d.outlines.forEach((el) => (el.style.display = 'none'));
}

function liftOutOfHand(d) {
  d.out = true;
  document.body.classList.add('cards-lifted');
  markMisfits(d.group.map((el) => Number(el.dataset.card)));
  placeSpots(d.hand);
  // the dragged cards leave holes where they were, so it's clear where they'd go back to
  d.group.forEach((el) => (el.style.visibility = 'hidden'));
  closeGap(d, d.cardEls);
  const fan = Math.min(d.step, d.cw * 0.3);
  d.ghost = makeGhost(
    d.group.map((el) => el.cloneNode(true)),
    fan,
    d.hand.style.getPropertyValue('--cw'),
    d.hand.style.getPropertyValue('--ch')
  );
  d.ghostX = d.grabX + d.held * fan;
  autoScroll(d);
}

// The New set / New run spots go where a new group will show, on top of the page so nothing moves:
// - nothing staged yet: a bar in the space between the deck row and your hand
// - groups staged: tiles at the end of the row, beside the groups; if they don't fit, the row scrolls to make room
// the New set / New run bar's height, and the space kept above and below it
const SPOT_BAR = 32;
const SPOT_PAD = 6;
function placeSpots(hand) {
  const spots = $app.querySelector('.spots-float');
  const dock = hand && hand.closest('.dock');
  if (!spots || !dock) return;
  const n = [...spots.children].filter((el) => getComputedStyle(el).display !== 'none').length;
  if (!n) return;
  const box = dock.getBoundingClientRect();
  const place = (left, width, top, height, gap = 8) =>
    Object.assign(spots.style, { left: `${left}px`, width: `${width}px`, top: `${top}px`, height: `${height}px`, columnGap: `${gap}px` });
  const row = $app.querySelector('.staged-row');
  spots.classList.remove('tiles', 'slim');
  if (!row) {
    // a bar across the room kept above the hand (.spots-room): from just under the deck and discard (over their
    // labels, which hide while it shows) to just above the tops of the hand's cards (selected ones sit higher)
    spots.classList.add('slim');
    const labels = [...$app.querySelectorAll('.center .pile > span')].map((el) => el.getBoundingClientRect().top);
    // (cards being dragged don't count: they've already been lifted out)
    const cards = [...hand.querySelectorAll('.card:not(.dragging)')].map((el) => el.getBoundingClientRect().top);
    const bottom = (cards.length ? Math.min(...cards) : hand.getBoundingClientRect().top) - SPOT_PAD;
    const top = labels.length ? Math.min(...labels) - 3 + SPOT_PAD : bottom - SPOT_BAR;
    return place(box.left + 12, box.width - 24, top, Math.max(28, Math.min(SPOT_BAR, bottom - top)), 12);
  }
  // the row's inside edge: its side padding is only there for the groups' glow
  const right = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
  const groups = [...row.querySelectorAll('.staged')];
  // each tile's width comes from the CSS (--spot-w: wider with the bigger staged cards on big screens)
  const tile = parseFloat(getComputedStyle(row).getPropertyValue('--spot-w')) || 92;
  const need = n * tile + (n - 1) * 8;
  // no room after the last group: an empty space the spots' width goes at the end of the row, and the row scrolls just
  // enough to show it. The space goes when the cards are put back or the page redraws, and the row slides back by itself.
  let room = row.querySelector('.spot-room');
  if (!room && right - (groups[groups.length - 1].getBoundingClientRect().right + 8) < need) {
    room = Object.assign(document.createElement('div'), { className: 'spot-room' });
    row.appendChild(room);
  }
  if (room) {
    room.style.width = `${need}px`;
    const end = room.getBoundingClientRect().right;
    if (end > right) row.scrollLeft += end - right;
    markEdgeFade(row);
  }
  const last = groups[groups.length - 1].getBoundingClientRect();
  spots.classList.add('tiles');
  place(last.right + 8, need, last.top, last.height);
}

// Which new groups some cards could be meant for: real cards of one number make a set, two different numbers can only
// be a run (even in mixed suits; tapping it then says why it can't), and one real card plus wilds could be either
function spotKinds(cards, isWild) {
  const naturals = cards.filter((c) => !isWild(c));
  if (naturals.length < 2) return ['set', 'run'];
  return naturals.every((c) => c.r === naturals[0].r) ? ['set'] : ['run'];
}

// Two or more lifted cards hide the spots they aren't meant for (9 10 only shows New run), the same ones a tap shows,
// so nothing jumps when a drag starts. Before anything is staged the hidden spot keeps its place (set left, run right).
function markMisfits(ids) {
  const v = ui.snap && ui.snap.view;
  if (!v) return;
  const isWild = wildTest(v.options);
  const cards = ids.map((id) => v.hand.find((c) => c.id === id)).filter(Boolean);
  const kinds = cards.length >= 2 ? spotKinds(cards, isWild) : ['set', 'run'];
  $app.querySelectorAll('.spots-float .new-group').forEach((el) => el.classList.toggle('misfit', !kinds.includes(el.dataset.type)));
}

// Spots shown for tapping (cards selected, no drag) are placed after each render
function placeTapSpots() {
  if ($app.querySelector('.spots-float.tap')) placeSpots(document.getElementById('hand'));
}

function putBackInHand(d) {
  d.out = false;
  document.body.classList.remove('cards-lifted');
  $app.querySelectorAll('.spot-room').forEach((el) => el.remove());
  placeTapSpots();
  d.group.forEach((el) => (el.style.visibility = ''));
  d.ghost.remove();
  d.ghost = null;
  setHover(d, null);
}

// The floating copy of the dragged cards, kept outside the page so nothing clips it
function makeGhost(cards, fan, cw, ch) {
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  if (cw) ghost.style.setProperty('--cw', cw);
  if (ch) ghost.style.setProperty('--ch', ch);
  cards.forEach((c, j) => {
    c.removeAttribute('style');
    c.classList.remove('dragging', 'sel', 'fresh');
    c.style.left = `${j * fan}px`;
    ghost.appendChild(c);
  });
  document.body.appendChild(ghost);
  return ghost;
}

// Moves the floating cards to the finger and lights up the drop target under them
function moveGhost(d) {
  const x = d.px - (d.ghostX ?? d.grabX);
  const y = d.py - d.grabY - d.lift;
  d.ghost.style.transform = `translate(${x}px, ${y}px)`;
  // aim with the middle of the held card (what you see), not the finger under it
  const card = d.ghost.children[d.held || 0].getBoundingClientRect();
  d.aimX = card.left + card.width / 2;
  d.aimY = card.top + card.height / 2;
  setHover(d, dropTarget(d));
  wildPreview(d);
}

function movePileDrag(d) {
  if (!d.ghost) {
    const r = d.size || d.card.getBoundingClientRect();
    const copy = d.card.cloneNode(true);
    copy.classList.remove('sm');
    d.ghost = makeGhost([copy], 0, `${r.width}px`, `${r.height}px`);
    // a staged card leaves a gap in its group
    if (d.from === 'staged') d.el.style.visibility = 'hidden';
    else d.el.classList.add('lifted');
    // the discard (or a staged card) can go straight onto a staged group or a New set / New run spot, so show the spots
    if (d.from === 'discard' || d.from === 'staged') {
      document.body.classList.add('cards-lifted');
      markMisfits([]);
      placeSpots(document.getElementById('hand'));
    }
  }
  moveGhost(d);
  // over your hand, it opens a space where the card will go
  const hand = document.getElementById('hand');
  if (!hand) return;
  if (d.hover !== hand) {
    if (d.to !== -1) {
      d.to = -1;
      layoutHand();
      d.outlines.forEach((el) => (el.style.display = 'none'));
    }
    return;
  }
  if (!d.cardEls) {
    d.cardEls = [...hand.querySelectorAll('.card')];
    d.rest = d.cardEls;
    Object.assign(d, handGeo(hand));
    // one more card has to fit in the same width
    const n = d.cardEls.length + 1;
    const room = Math.max(d.step * (d.perRow - 1), d.cw * 0.7);
    d.perRow = Math.ceil(n / d.rows);
    d.step = d.perRow > 1 ? room / (d.perRow - 1) : 1;
    hand.classList.add('drag-on');
    d.outlines = [hand.appendChild(Object.assign(document.createElement('div'), { className: 'drop-slot' }))];
  }
  const h = hand.getBoundingClientRect();
  const g = d.ghost.firstElementChild.getBoundingClientRect();
  showGap(d, slotAt(d, g.left - h.left, g.top + d.lift - h.top, d.rest.length));
}

// What the dragged cards would drop onto: the target nearest the aim point, within DROP_BUFFER of its edges.
// Piles on the table and staged groups only count where they're scrolled into view.
function dropTarget(d) {
  const els =
    d.kind === 'hand'
      ? [...$app.querySelectorAll('[data-drop]')]
      : [
          document.getElementById('hand') || $app.querySelector('.dock'),
          ...(d.from === 'discard' ? $app.querySelectorAll('[data-drop="staged"], [data-drop="newGroup"], .meld[data-meld]') : []),
          ...(d.from === 'staged' ? $app.querySelectorAll('[data-drop="staged"], [data-drop="newGroup"], [data-drop="discard"]') : []),
        ].filter(Boolean);
  let best = null;
  let bestDist = Infinity;
  for (const el of els) {
    let r = el.getBoundingClientRect();
    if (!r.width || el.classList.contains('misfit')) continue; // not showing
    const box = el.closest('.table, .staged-row');
    if (box) {
      const b = box.getBoundingClientRect();
      r = { left: Math.max(r.left, b.left), right: Math.min(r.right, b.right), top: Math.max(r.top, b.top), bottom: Math.min(r.bottom, b.bottom) };
      if (r.left >= r.right || r.top >= r.bottom) continue;
    }
    const dx = Math.max(0, r.left - d.aimX, d.aimX - r.right);
    const dy = Math.max(0, r.top - d.aimY, d.aimY - r.bottom);
    if (dx > DROP_BUFFER || dy > DROP_BUFFER) continue;
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) [best, bestDist] = [el, dist];
  }
  return best;
}

function setHover(d, el) {
  if (d.hover === el) return;
  if (d.hover) d.hover.classList.remove('drop-hover');
  d.hover = el;
  // your own hand doesn't need a glow: the space opening in it shows where the card goes
  if (el && el.id !== 'hand') el.classList.add('drop-hover');
}

// Holding cards near the top or bottom edge of the table scrolls it, to reach piles that are out of view
function autoScroll(d) {
  const tick = () => {
    if (ui.drag !== d || !d.out) return;
    const table = $app.querySelector('.table');
    if (table && d.aimY != null) {
      const r = table.getBoundingClientRect();
      const inside = d.aimX >= r.left && d.aimX <= r.right;
      const by = d.aimY < r.top + 40 && d.aimY > r.top - 40 ? -8 : d.aimY > r.bottom - 40 && d.aimY < r.bottom ? 8 : 0;
      if (inside && by) {
        const before = table.scrollTop;
        table.scrollTop += by;
        if (table.scrollTop !== before) setHover(d, dropTarget(d));
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function endDrag(d) {
  ui.drag = null;
  document.body.classList.remove('cards-lifted');
  if (d.ghost) d.ghost.remove();
  // the joker's space goes, but the drop still uses the spot it showed
  if (d.wildPreview) {
    d.wildPreview.slot.remove();
    if (d.wildPreview.own) d.wildPreview.own.style.display = '';
  }
  ui.swallowClick = d.moved;
}

function onPointerUp(e) {
  const d = ui.drag;
  if (!d || e.pointerId !== d.pointerId) return;
  endDrag(d);
  const v = ui.snap && ui.snap.view;
  // a pile that was only tapped is handled by the click that follows
  if (d.scrolling) {
    ui.swallowClick = true;
    return;
  }
  if (d.kind === 'pile') {
    if (!d.moved) return; // redrawing now would remove the pile before its click arrives
    if (d.from === 'staged') {
      if (v && d.hover) takeOutOfStaged(v, d, d.hover);
      return render();
    }
    if (v && d.hover && (d.hover.id === 'hand' || d.hover.classList.contains('dock'))) drawTo(d.from, d.to);
    else if (v && d.hover) takeDiscardTo(v, d.hover, d.aimX);
    return render();
  }
  if (!d.moved) {
    if (ui.selected.has(d.id)) ui.selected.delete(d.id);
    else ui.selected.add(d.id);
    ui.fresh.clear();
    return render();
  }
  const groupIds = d.group.map((el) => Number(el.dataset.card));
  if (d.out) {
    if (v && d.hover) dropOn(v, d.hover, groupIds, d.aimX, d.wildPreview);
    return render();
  }
  const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
  const visible = ui.order.filter((id) => !stagedIds.has(id) && !groupIds.includes(id));
  visible.splice(d.to, 0, ...groupIds);
  ui.order = [...visible, ...ui.order.filter((id) => stagedIds.has(id))];
  ui.sortMode = 'manual';
  // slide the dragged cards into the space before redrawing
  const slots = handSlots(d.cardEls.length, d);
  d.outlines.forEach((el) => el.remove());
  d.group.forEach((el, j) => {
    el.classList.remove('dragging');
    el.classList.add('settling');
    el.style.left = `${slots[d.to + j].left}px`;
    el.style.top = `${slots[d.to + j].top}px`;
    el.style.transform = '';
  });
  setTimeout(render, 130);
}

// Draws from the deck or discard pile; the new card goes where it was dropped in your hand (index `at`)
function drawTo(from, at) {
  ui.drawTo = at >= 0 ? { index: at, until: Date.now() + 5000 } : null;
  if (at >= 0) ui.sortMode = 'manual';
  const res = send({ type: from === 'deck' ? 'drawDeck' : 'drawDiscard' });
  if (!res.ok) ui.drawTo = null;
}

function dropOn(v, target, ids, x, preview) {
  const isWild = wildTest(v.options);
  const cards = ids.map((id) => v.hand.find((c) => c.id === id)).filter(Boolean);
  const kind = target.dataset.drop;
  if (kind === 'discard') {
    if (cards.length > 1) return toast('Discard one card at a time.', true);
    return discard(cards[0].id);
  }
  if (kind === 'staged') {
    const i = Number(target.dataset.i);
    addToStaged(v, i, cards, isWild);
    // one joker dropped on a run goes where it was let go
    const g = ui.staged[i];
    if (cards.length === 1 && isWild(cards[0]) && g && g.ids.includes(cards[0].id)) placeWildAt(v, i, cards[0].id, x, isWild, preview);
    return;
  }
  if (kind === 'newGroup') return stageGroup(target.dataset.type, cards, isWild);
  const meld = v.melds.find((m) => m.id === Number(target.dataset.meld));
  if (meld) playOn(v, meld, cards, isWild, dropSpot(target, meld, x, isWild));
}

// Whether something was dropped on a pile's joker
function dropSpot(target, meld, x, isWild) {
  const shown = [...target.querySelectorAll('.card')];
  const over = shown.filter((c) => c.getBoundingClientRect().left <= x).length - 1;
  const onWild = over >= 0 && x <= shown[over].getBoundingClientRect().right && isWild(meld.cards[over]);
  return { onWild };
}

// Takes the discard straight onto a staged group, a New set / New run spot or a pile on the table. The card is
// checked first, with the usual message if it can't go there, so it stays on the discard pile rather than being
// taken for nothing. Once it's in your hand (right away for the host, after the host replies for everyone
// else), finishTake() plays it.
function takeDiscardTo(v, target, x) {
  const isWild = wildTest(v.options);
  const card = v.discardTop;
  if (!card) return;
  const kind = target.dataset.drop || 'meld';
  const take = { id: card.id, kind, until: Date.now() + 5000 };
  if (kind === 'staged') {
    take.i = Number(target.dataset.i);
    const g = ui.staged[take.i];
    if (!g || !stagedWith(v, g, [card], isWild)) return toast(`${cardLabel(card)} can't go in that ${g ? g.type : 'group'}.`, true);
  } else if (kind === 'newGroup') {
    take.type = target.dataset.type;
  } else {
    const meld = v.melds.find((m) => m.id === Number(target.dataset.meld));
    if (!meld) return;
    if (!(wildSlotFor(meld, card, isWild) >= 0 || addCards(meld, [card], isWild)))
      return toast(`${cardLabel(card)} can't go on that ${meld.type}.`, true);
    take.meldId = meld.id;
    take.spot = dropSpot(target, meld, x, isWild);
  }
  ui.afterDraw = take;
  if (!send({ type: 'drawDiscard' }).ok) ui.afterDraw = null;
}

function finishTake(take) {
  const v = ui.snap && ui.snap.view;
  const card = v && v.hand.find((c) => c.id === take.id);
  if (!card || Date.now() > take.until) return;
  const isWild = wildTest(v.options);
  if (take.kind === 'staged') addToStaged(v, take.i, [card], isWild);
  else if (take.kind === 'newGroup') stageGroup(take.type, [card], isWild);
  else playOn(v, v.melds.find((m) => m.id === take.meldId), [card], isWild, take.spot);
  render();
}

// Moves a card dragged out of a staged group to where it was dropped: into your hand (where the space opened),
// onto another group or New set / New run spot, or onto the discard pile. A group left short stays as it is, to fill again; an empty one goes away.
function takeOutOfStaged(v, d, target) {
  const isWild = wildTest(v.options);
  const from = ui.staged[d.i];
  const card = v.hand.find((c) => c.id === d.id);
  if (!from || !card || !from.ids.includes(card.id)) return;
  const kind = target.dataset.drop;
  if (kind === 'staged' && Number(target.dataset.i) === d.i) {
    // a joker dragged along its own run lands where it's let go
    if (isWild(card)) placeWildAt(v, d.i, card.id, d.aimX, isWild, d.wildPreview);
    return;
  }
  const remove = () => {
    from.ids = from.ids.filter((id) => id !== card.id);
    delete from.at;
    ui.staged = ui.staged.filter((g) => g.ids.length);
  };
  if (kind === 'staged') {
    const to = ui.staged[Number(target.dataset.i)];
    if (!to || !stagedWith(v, to, [card], isWild)) return toast(`${cardLabel(card)} can't go in that ${to ? to.type : 'group'}.`, true);
    addToStaged(v, Number(target.dataset.i), [card], isWild);
    return remove();
  }
  if (kind === 'newGroup') {
    remove();
    return stageGroup(target.dataset.type, [card], isWild);
  }
  if (kind === 'discard') {
    remove();
    return discard(card.id);
  }
  // into your hand
  remove();
  if (d.to >= 0) {
    const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
    const visible = ui.order.filter((id) => !stagedIds.has(id) && id !== card.id);
    visible.splice(d.to, 0, card.id);
    ui.order = [...visible, ...ui.order.filter((id) => stagedIds.has(id))];
    ui.sortMode = 'manual';
  } else if (ui.sortMode !== 'manual') {
    ui.order = sortIds(v.hand, ui.sortMode);
  }
}

// ---------- playing cards (shared by taps and drags) ----------
function discard(id) {
  const res = send({ type: 'discard', id, declare: ui.armed });
  if (res.ok) {
    ui.selected.clear();
    ui.armed = false;
  }
}

// Starts a staged group. One card is enough to start one when it's dragged onto a "New set" or "New run" spot.
function stageGroup(type, cards, isWild) {
  const ok = cards.length === 1 || (type === 'set' ? couldBeSet(cards, isWild) : couldBeRun(cards, isWild));
  if (!ok) return toast(type === 'set' ? "Those cards can't make a set." : "Those cards can't make a run.", true);
  // a run is put in order straight away, whatever order the cards were in your hand
  const ordered = type === 'run' ? arrangeRun([], cards, isWild) : cards;
  ui.staged.push({ type, ids: ordered.map((c) => c.id) });
  for (const c of cards) ui.selected.delete(c.id);
  ui.revealStaged = true;
}

// A staged group with cards added, in order, or null if they don't fit
function stagedWith(v, g, added, isWild) {
  const existing = g.ids.map((id) => v.hand.find((c) => c.id === id)).filter(Boolean);
  const all = g.type === 'set' ? [...existing, ...added] : arrangeRun(existing, added, isWild);
  return (g.type === 'set' ? couldBeSet(all, isWild) : couldBeRun(all, isWild)) ? all : null;
}

function addToStaged(v, i, added, isWild) {
  const g = ui.staged[i];
  if (!g) return;
  const all = stagedWith(v, g, added, isWild);
  if (!all) return toast(`${added.map(cardLabel).join(' ')} can't go in that ${g.type}.`, true);
  g.ids = all.map((c) => c.id);
  delete g.at; // the jokers place themselves again
  for (const c of added) ui.selected.delete(c.id);
  if (ui.flash && ui.flash.bad) ui.flash = null; // an earlier "can't go there" no longer applies
}

function stagedCards(v, g) {
  return g.ids.map((id) => v.hand.find((c) => c.id === id)).filter(Boolean);
}

// A staged run low to high, with the number each card stands for. The jokers place themselves (layoutRun) until
// you tap one to move it; g.at then keeps where each one sits, until a card goes in or comes out.
function stagedRun(g, cards, isWild) {
  if (!g.at || !cards.every((c) => !isWild(c) || g.at[c.id] != null)) {
    const auto = layoutRun(cards, isWild);
    return { cards: auto, places: runPlaces(auto, isWild) };
  }
  const pairs = cards.map((c) => [c, isWild(c) ? g.at[c.id] : runValue(c)]).sort((a, b) => a[1] - b[1]);
  return { cards: pairs.map((p) => p[0]), places: pairs.map((p) => p[1]) };
}

// Puts a joker of a staged run at a place, keeping the other jokers where they are
function setWildAt(g, run, id, place, isWild) {
  g.at = {};
  run.cards.forEach((c, k) => isWild(c) && (g.at[c.id] = run.places[k]));
  g.at[id] = place;
}

// Tapping a joker in a staged run moves it to the next spot it could go, low to high and round again
function moveWild(v, i, id, isWild) {
  const g = ui.staged[i];
  if (!g) return;
  const run = stagedRun(g, stagedCards(v, g), isWild);
  const j = run.cards.findIndex((c) => c.id === id);
  if (j < 0) return;
  const spots = wildSpots(run.cards, run.places, j, isWild);
  setWildAt(g, run, id, spots.find((p) => p > run.places[j]) ?? spots[0], isWild);
}

// A joker dropped on a staged run (dragged along it, or in from your hand) goes to the spot nearest where it was let
// go, of the spots it could take. While it's held over the run, a dashed space opens where it would land, like in
// the hand (wildPreview()); the drop then uses that same spot.

// The run as it would be with this joker in it, and where the run's other cards show on screen (measured once, before
// any space opens, so the space moving doesn't move the aim)
function wildTarget(v, i, id, isWild) {
  const g = ui.staged[i];
  const el = document.querySelector(`.staged[data-i="${i}"]`);
  const joker = v.hand.find((c) => c.id === id);
  if (!g || g.type !== 'run' || !el || !joker || !isWild(joker)) return null;
  const inRun = g.ids.includes(id);
  if (!inRun && !stagedWith(v, g, [joker], isWild)) return null;
  // in from the hand, the run's jokers place themselves again with the new one in, as they will once it's added
  const run = inRun ? stagedRun(g, stagedCards(v, g), isWild) : stagedRun({ ...g, at: null }, [...stagedCards(v, g), joker], isWild);
  const j = run.cards.findIndex((c) => c.id === id);
  const placeOf = new Map(run.cards.map((c, k) => [c.id, run.places[k]]));
  const shown = [...el.querySelectorAll('[data-staged-card]')].filter((c) => Number(c.dataset.stagedCard) !== id);
  const others = shown.map((c, k) => {
    const r = c.getBoundingClientRect();
    // the middle of the part not covered by the next card
    return { el: c, x: r.left + r.width * (k === shown.length - 1 ? 0.5 : 0.28), p: placeOf.get(Number(c.dataset.stagedCard)) };
  });
  if (!others.length) return null;
  return { i, id, el, run, j, others, spots: wildSpots(run.cards, run.places, j, isWild) };
}

// The spot nearest where the joker is held, going by the run's cards either side of it
function wildAim(t, x) {
  const { others } = t;
  const last = others[others.length - 1];
  const dir = others.length > 1 ? Math.sign(last.p - others[0].p) : ui.sortDesc ? -1 : 1;
  let aim = x <= others[0].x ? others[0].p - dir : last.p + dir;
  for (let k = 0; k + 1 < others.length; k++) {
    const a = others[k];
    const b = others[k + 1];
    if (x > a.x && x <= b.x) aim = a.p + ((b.p - a.p) * (x - a.x)) / (b.x - a.x);
  }
  return t.spots.reduce((p, q) => (Math.abs(q - aim) < Math.abs(p - aim) ? q : p));
}

function placeWildAt(v, i, id, x, isWild, preview) {
  const t = preview && preview.i === i && preview.id === id ? preview : wildTarget(v, i, id, isWild);
  if (!t) return;
  const g = ui.staged[i];
  const at = t.place != null ? t.place : wildAim(t, x);
  // the run as it is now (in from the hand, with the new joker added and the others placed again)
  setWildAt(g, stagedRun(g, stagedCards(v, g), isWild), id, at, isWild);
}

// While a joker is held over a staged run it could go in, a dashed space opens where it would land
function wildPreview(d) {
  const v = ui.snap && ui.snap.view;
  const id = d.kind === 'pile' ? (d.from === 'staged' ? d.id : null) : d.group && d.group.length === 1 ? Number(d.group[0].dataset.card) : null;
  const over = d.hover && d.hover.dataset.drop === 'staged' ? Number(d.hover.dataset.i) : null;
  const p = d.wildPreview;
  if (p && p.i !== over) clearWildPreview(d);
  if (!v || id == null || over == null) return;
  const isWild = wildTest(v.options);
  if (!d.wildPreview) {
    const t = wildTarget(v, over, id, isWild);
    if (!t) return;
    // its own card steps out of the row while the space shows where it goes
    t.own = t.el.querySelector(`[data-staged-card="${id}"]`);
    if (t.own) t.own.style.display = 'none';
    t.slot = Object.assign(document.createElement('div'), { className: 'wild-slot' });
    d.wildPreview = t;
  }
  const t = d.wildPreview;
  t.place = wildAim(t, d.aimX);
  // displayed low to high, or high to low with that sort
  const before = t.others.filter((o) => (ui.sortDesc ? o.p > t.place : o.p < t.place)).length;
  const row = t.el.querySelector('.staged-cards');
  const next = t.others[before] ? t.others[before].el : null;
  if (t.slot.nextSibling !== next || t.slot.parentNode !== row) row.insertBefore(t.slot, next);
}

function clearWildPreview(d) {
  const t = d.wildPreview;
  if (!t) return;
  t.slot.remove();
  if (t.own) t.own.style.display = '';
  d.wildPreview = null;
}

// What a staged group still needs, said when you tap its 3/4 or !
function stagedProblem(v, g, isWild) {
  const cards = stagedCards(v, g);
  const min = g.type === 'set' ? SET_MIN : RUN_MIN;
  if (cards.length < min) return `A ${g.type} needs at least ${min} cards.`;
  const wilds = cards.filter(isWild).length;
  if (cards.length - wilds <= wilds) return `A ${g.type} needs more real cards than jokers.`;
  if (g.type === 'set') return "These cards don't make a set yet.";
  const real = cards.filter((c) => !isWild(c));
  const nums = real.map(runValue).sort((a, b) => a - b);
  const missing = [];
  for (let n = nums[0] + 1; n < nums[nums.length - 1]; n++) if (!nums.includes(n)) missing.push(`${RANK_LABEL[n === 14 ? 1 : n]}${SUIT_SYMBOL[real[0].s]}`);
  if (missing.length > wilds)
    return `This run is missing ${andList(missing)}${wilds ? `, and there's only ${wilds === 1 ? '1 joker' : `${wilds} jokers`} to fill in` : ''}.`;
  const shown = stagedRun(g, cards, isWild).cards;
  if (shown.some((c, k) => k && isWild(c) && isWild(shown[k - 1]))) return "Two jokers can't sit side by side in a run.";
  return "These cards don't make a run yet.";
}

// Plays cards on a pile on the table. A tap asks when it's unclear what you meant (swap the joker or add to the
// run, which end a joker goes on); a drag answers the first from where you dropped (on a joker swaps it), but a
// joker that could go on either end of a run still asks, like a tap.
function playOn(v, meld, cards, isWild, drop = null) {
  if (!meld || !cards.length) return;
  const ids = cards.map((c) => c.id);
  const done = (res) => {
    if (res.ok) for (const id of ids) ui.selected.delete(id);
  };
  const canSwap = cards.length === 1 && wildSlotFor(meld, cards[0], isWild) >= 0;
  const canAdd = !!addCards(meld, cards, isWild);
  // several cards where some take a joker's place (8♣ 🃏 plus 9♣ 10♣): swap and add in one go
  const swapsIn = cards.length > 1 && !canAdd && !!swapCards(meld, cards, isWild);
  if (!canSwap && !canAdd && !swapsIn) return toast(`${cards.map(cardLabel).join(' ')} can't go on that ${meld.type}.`, true);
  if (canSwap && (!canAdd || (drop && drop.onWild))) return done(send({ type: 'swapWild', meldId: meld.id, id: ids[0] }));
  if (canSwap && !drop) {
    ui.wildPrompt = { meldId: meld.id, ids };
    ui.modal = 'swap';
    return;
  }
  if (cards.some(isWild) && meld.type === 'run') {
    const fit = swapsIn ? (end) => swapCards(meld, cards, isWild, end)?.meld : (end) => addCards(meld, cards, isWild, end);
    const lowOk = fit('low');
    const highOk = fit('high');
    if (lowOk && highOk && lowOk.lo !== highOk.lo) {
      ui.wildPrompt = { meldId: meld.id, ids, swap: swapsIn };
      ui.modal = 'wild';
      return;
    }
  }
  if (swapsIn) return done(send({ type: 'swapWild', meldId: meld.id, ids }));
  done(send({ type: 'addToMeld', meldId: meld.id, ids }));
}

// Slide the new discard from the tile of the player who threw it down onto the discard pile. The real card on the
// pile stays hidden (.landing) until it lands; re-renders in the meantime keep it hidden by checking ui.flyUntil.
const FLY_MS = 550;
function flyDiscard() {
  const seat = ui.flyFrom;
  ui.flyFrom = null;
  // nothing flies over an open pop-up (the pile is behind it anyway)
  if (seat == null || ui.modal || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const row = $app.querySelector('.players');
  const chip = row && row.children[seat];
  const card = $app.querySelector('.discard-pile .stack > .card');
  if (!chip || !card) return;
  const from = chip.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  const to = card.getBoundingClientRect();
  // a tile scrolled out of sight sends its card from the edge of the row
  const fx = Math.min(Math.max(from.left + from.width / 2, box.left + 20), box.right - 20);
  const fy = from.top + from.height / 2;
  const ghost = card.cloneNode(true);
  ghost.classList.add('flying-card');
  Object.assign(ghost.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
  document.body.appendChild(ghost);
  ui.flyUntil = Date.now() + FLY_MS;
  card.closest('.discard-pile').classList.add('landing');
  const dx = fx - (to.left + to.width / 2);
  const dy = fy - (to.top + to.height / 2);
  ghost.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(0.35)`, opacity: 0.4 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: FLY_MS, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' }
  ).onfinish = () => {
    ghost.remove();
    ui.flyUntil = 0;
    const pile = $app.querySelector('.discard-pile.landing');
    if (pile) pile.classList.remove('landing');
  };
}

// Someone else bought the discard: it flies from the pile to their tile, the extra cards they take follow from the
// deck as card backs, and the tile pulses as they land
function flyBuy() {
  const buy = ui.flyBuy;
  ui.flyBuy = null;
  if (!buy || ui.modal || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const v = ui.snap && ui.snap.view;
  const row = $app.querySelector('.players');
  const chip = row && row.children[buy.seat];
  const pile = $app.querySelector('.discard-pile .stack');
  const deck = $app.querySelector('.center .pile:not(.discard-pile) .stack');
  if (!v || !chip || !pile) return;
  const box = row.getBoundingClientRect();
  const c = chip.getBoundingClientRect();
  // a tile scrolled out of sight takes its cards at the edge of the row
  const tx = Math.min(Math.max(c.left + c.width / 2, box.left + 20), box.right - 20);
  const ty = c.top + c.height / 2;
  const fly = (html, from, delay) => {
    const r = from.getBoundingClientRect();
    const wrap = document.createElement('div');
    wrap.innerHTML = html;
    const ghost = wrap.firstElementChild;
    ghost.classList.add('flying-card');
    Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    document.body.appendChild(ghost);
    const dx = tx - (r.left + r.width / 2);
    const dy = ty - (r.top + r.height / 2);
    const a = ghost.animate(
      [
        { transform: 'none', opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.35)`, opacity: 0.4 },
      ],
      { duration: FLY_MS, delay, easing: 'cubic-bezier(0.5, 0, 0.75, 0.4)', fill: 'backwards' }
    );
    a.onfinish = () => ghost.remove();
    return a;
  };
  let last = fly(cardHTML(buy.card, { isWild: wildTest(v.options) }), pile, 0);
  if (deck) for (let i = 0; i < buy.extra; i++) last = fly('<div class="card-back"></div>', deck, 220 + i * 140);
  last.finished.then(() => {
    const tile = $app.querySelector('.players') && $app.querySelector('.players').children[buy.seat];
    if (tile) tile.animate([{ boxShadow: '0 0 0 0 rgba(242, 193, 78, 0)' }, { boxShadow: '0 0 0 4px rgba(242, 193, 78, 0.8)' }, { boxShadow: '0 0 0 0 rgba(242, 193, 78, 0)' }], { duration: 700 });
  }, () => {});
}

// ---------- going out ----------
// Someone else's lay down, play or joker swap: each new card flies from their tile to its pile, one after another, and
// the count on their tile goes down as each lands. ui.flights holds the cards still on their way (hidden on the table,
// counted on the tile) until they land.
const PLAY_FLY_MS = 480;
const PLAY_GAP_MS = 110;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const cardsText = (n) => `${n} card${n === 1 ? '' : 's'}`;
function inFlight(id) {
  const f = ui.flights && ui.flights.get(id);
  return !!f && f.landAt > Date.now();
}
function seatInFlight(seat) {
  let n = 0;
  if (ui.flights) for (const f of ui.flights.values()) if (f.seat === seat && f.landAt > Date.now()) n++;
  return n;
}
function queueFlights(seat, ids) {
  if (ui.modal || reducedMotion()) return;
  if (!ui.flights) ui.flights = new Map();
  const now = Date.now();
  ids.forEach((id, k) => ui.flights.set(id, { seat, landAt: now + k * PLAY_GAP_MS + PLAY_FLY_MS, delay: k * PLAY_GAP_MS, sent: false }));
}
function flyPlays() {
  if (!ui.flights || !ui.flights.size) return;
  const row = $app.querySelector('.players');
  const now = Date.now();
  for (const [id, f] of ui.flights) {
    if (f.landAt <= now) {
      ui.flights.delete(id);
      continue;
    }
    if (f.sent) continue;
    f.sent = true;
    const chip = row && row.children[f.seat];
    const card = $app.querySelector(`.table [data-cid="${id}"]`);
    if (!chip || !card) {
      f.landAt = 0;
      continue;
    }
    const from = chip.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    const to = card.getBoundingClientRect();
    // a tile scrolled out of sight sends its cards from the edge of the row
    const fx = Math.min(Math.max(from.left + from.width / 2, box.left + 20), box.right - 20);
    const fy = from.top + from.height / 2;
    const ghost = card.cloneNode(true);
    ghost.classList.remove('landing');
    ghost.classList.add('flying-card');
    // it flies inside the tiles and the table only: a pile scrolled below the table takes its card behind the activity
    // box and the deck row, instead of the card riding over them and vanishing
    const clip = flyClip(row);
    const c = clip.getBoundingClientRect();
    Object.assign(ghost.style, { position: 'absolute', left: `${to.left - c.left}px`, top: `${to.top - c.top}px`, width: `${to.width}px`, height: `${to.height}px` });
    clip.appendChild(ghost);
    const left = f.landAt - now;
    const a = ghost.animate(
      [
        { transform: `translate(${fx - (to.left + to.width / 2)}px, ${fy - (to.top + to.height / 2)}px) scale(0.6) rotate(-14deg)`, opacity: 0.5 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: Math.min(PLAY_FLY_MS, left), delay: Math.max(0, left - PLAY_FLY_MS), easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'backwards' }
    );
    a.onfinish = () => {
      ghost.remove();
      if (!clip.children.length) clip.remove();
      ui.flights.delete(id);
      landCard(id, f.seat);
    };
  }
}
// a layer over the tiles and the table, cut off where the table ends, for the cards to fly in
function flyClip(row) {
  let clip = document.getElementById('fly-clip');
  if (clip) return clip;
  const table = $app.querySelector('.table');
  const a = row.getBoundingClientRect();
  const b = table ? table.getBoundingClientRect() : a;
  clip = document.createElement('div');
  clip.id = 'fly-clip';
  const left = Math.min(a.left, b.left);
  Object.assign(clip.style, { left: `${left}px`, top: `${a.top}px`, width: `${Math.max(a.right, b.right) - left}px`, height: `${b.bottom - a.top}px` });
  document.body.appendChild(clip);
  return clip;
}
// one card is down: show it on its pile, and take it off the count on the tile
function landCard(id, seat) {
  const card = $app.querySelector(`.table [data-cid="${id}"]`);
  if (card) {
    card.classList.remove('landing');
    card.classList.add('landed');
  }
  const v = ui.snap && ui.snap.view;
  const row = $app.querySelector('.players');
  const count = row && row.children[seat] && row.children[seat].querySelector('.pcards');
  if (v && v.players[seat] && count) count.textContent = cardsText(v.players[seat].cards + seatInFlight(seat));
}

// The round ends with someone going out: once their last cards have landed, their tile turns gold and bursts, the
// activity box says who went out, and only after a moment do the scores come up (from below, so the table stays in
// view). The same however they went out, whether with one card or laying everything down at once.
const OUT_HOLD_MS = 2400;
const DONE_PHASES = ['roundOver', 'gameOver', 'tieVote'];
function noticeGoingOut(was, v) {
  if (DONE_PHASES.includes(was.phase) || !DONE_PHASES.includes(v.phase) || !v.roundResult) return;
  ui.sheetLow = false;
  ui.sheetAt = 0;
  ui.peekTable = false;
  const seat = v.roundResult.winner;
  if (seat == null) return;
  let landed = Date.now();
  if (ui.flights) for (const f of ui.flights.values()) landed = Math.max(landed, f.landAt);
  ui.outMoment = { key: ui.viewKey, round: v.round, seat, at: landed + 120, until: landed + OUT_HOLD_MS, burst: false };
  setTimeout(render, landed + 130 - Date.now());
  setTimeout(render, landed + OUT_HOLD_MS + 30 - Date.now());
}
function outMomentOn() {
  const m = ui.outMoment;
  const v = ui.snap && ui.snap.view;
  return !!m && !!v && m.key === ui.viewKey && m.round === v.round && Date.now() < m.until;
}
// the seat shown as having gone out: once the round's over, and once their last card has landed
function wentOutSeat(v) {
  if (!DONE_PHASES.includes(v.phase) || !v.roundResult || v.roundResult.winner == null) return null;
  if (outMomentOn() && Date.now() < ui.outMoment.at) return null;
  return v.roundResult.winner;
}
// laid down and went out on the same turn: their lay down comes after the last thing they drew
function wentOutInOneTurn(v, seat) {
  for (let i = v.log.length - 1; i >= 0; i--) {
    const e = v.log[i];
    if (e.kind === 'round' || (e.seat === seat && (e.kind === 'draw' || e.kind === 'buy'))) return false;
    if (e.kind === 'laydown' && e.seat === seat) return true;
  }
  return false;
}
function burstOut() {
  const m = ui.outMoment;
  if (!m || m.burst || !outMomentOn() || Date.now() < m.at) return;
  m.burst = true;
  const tile = $app.querySelector('.chip.went-out');
  if (!tile) return;
  tile.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' });
  if (reducedMotion()) return;
  const r = tile.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const v = ui.snap.view;
  const n = m.seat === v.you ? 30 : 20;
  const bits = ['♠', '♥', '♦', '♣', '★'];
  for (let i = 0; i < n; i++) {
    const el = document.createElement('span');
    el.className = 'out-spark';
    el.setAttribute('aria-hidden', 'true');
    const ch = bits[i % bits.length];
    el.textContent = ch;
    el.style.color = ch === '♥' || ch === '♦' ? '#ff6b6b' : ch === '★' ? 'var(--gold)' : 'var(--ink)';
    Object.assign(el.style, { left: `${cx}px`, top: `${cy}px` });
    document.body.appendChild(el);
    const a = (Math.PI * 2 * i) / n + Math.random() * 0.3;
    const d = (m.seat === v.you ? 80 : 60) + Math.random() * 60;
    el.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.4)', opacity: 1 },
        { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d + 40}px)) scale(1.2) rotate(${a * 90}deg)`, opacity: 0 },
      ],
      { duration: 950 + Math.random() * 350, easing: 'cubic-bezier(0.1, 0.7, 0.4, 1)' }
    ).onfinish = () => el.remove();
  }
}

// The scores between rounds (and Tables' "your table is done" and next round's tables) come up from below and leave
// the table in view. The handle lowers them to a strip to see all of the table, and raises them again.
const SHEET_RISE_MS = 400;
// lowered: what shows under the handle (the host's Deal button, or who everyone's waiting for), so moving on is never
// hidden away
function resultSheet(head, body, actions, lowered = '') {
  if (!ui.sheetAt) ui.sheetAt = Date.now();
  // redraws happen all the time: one in the middle of sliding up carries on from where it was
  const age = Date.now() - ui.sheetAt;
  const rising = age < SHEET_RISE_MS;
  const low = !!ui.sheetLow;
  return `<div class="result-sheet ${low ? 'low' : ''} ${rising ? 'rising' : ''} ${lowered ? 'has-lowered' : ''}"><div class="modal framed" ${rising ? `style="animation-delay:-${age}ms"` : ''}>
    <button class="sheet-handle" data-act="sheetToggle" aria-expanded="${!low}">${low ? 'Show the scores ▴' : 'See the table ▾'}</button>
    ${lowered ? `<div class="sheet-lowered">${lowered}</div>` : ''}
    ${head}<div class="modal-body result-body">${body}</div>
    <div class="actions">${actions}</div></div></div>`;
}
// slides without a redraw, so it can move smoothly
function toggleSheet() {
  ui.sheetLow = !ui.sheetLow;
  const el = $app.querySelector('.result-sheet');
  if (!el) return render();
  el.classList.remove('rising');
  el.classList.toggle('low', ui.sheetLow);
  const btn = el.querySelector('.sheet-handle');
  btn.textContent = ui.sheetLow ? 'Show the scores ▴' : 'See the table ▾';
  btn.setAttribute('aria-expanded', String(!ui.sheetLow));
}

// The sheet follows the finger too, like the hand and the chat: down from anywhere on it (the scores only once scrolled
// to the top) lowers it to the strip, up from the strip raises it. Past a third of the way or on a flick it goes;
// otherwise it springs back. Redraws wait while it moves (ui.swiping).
let sheetSwipe = null;
function onSheetTouchStart(e) {
  sheetSwipe = null;
  const modal = e.target.closest('.result-sheet .modal');
  if (!modal || e.touches.length !== 1 || ui.drag) return;
  const body = e.target.closest('.modal-body');
  if (!ui.sheetLow && body && body.scrollTop > 0) return; // scrolled down the scores: that swipe scrolls them back
  const handle = modal.querySelector('.sheet-handle');
  const y = e.touches[0].clientY;
  // how far it travels: down to where only the handle shows above the home bar
  const lowered = modal.querySelector('.sheet-lowered');
  const lowY = modal.offsetHeight - handle.offsetHeight - (lowered ? lowered.offsetHeight : 0) - (parseFloat(getComputedStyle(modal).paddingBottom) || 0);
  sheetSwipe = { modal, low: !!ui.sheetLow, body, lowY, y, x: e.touches[0].clientX, dragging: false, last: [[e.timeStamp, y]] };
}
function onSheetTouchMove(e) {
  const h = sheetSwipe;
  if (!h) return;
  const y = e.touches[0].clientY;
  const dy = y - h.y;
  if (!h.dragging) {
    if (Math.abs(e.touches[0].clientX - h.x) > 8 && Math.abs(e.touches[0].clientX - h.x) > Math.abs(dy)) return (sheetSwipe = null);
    if (h.low ? dy > 8 : dy < -8) return (sheetSwipe = null);
    if (Math.abs(dy) < 8) return;
    h.dragging = true;
    h.y = y; // follow from here, so the sheet doesn't jump by the first few pixels
    ui.swiping = true;
    ui.swallowClick = true; // the button the swipe started on doesn't count as tapped
    h.modal.style.transition = 'none';
    // pulled up from the strip: the scores show as it comes
    if (h.low) h.modal.parentElement.classList.remove('low');
  }
  e.preventDefault();
  const pos = Math.min(h.lowY, Math.max(0, (h.low ? h.lowY : 0) + y - h.y));
  h.modal.style.transform = `translateY(${pos}px)`;
  h.pos = pos;
  h.last = [...h.last.slice(-4), [e.timeStamp, y]];
}
function onSheetTouchEnd(e) {
  const h = sheetSwipe;
  sheetSwipe = null;
  if (!h || !h.dragging) return;
  const y = e.changedTouches ? e.changedTouches[0].clientY : h.y;
  const [t0, y0] = h.last.find(([t]) => e.timeStamp - t < 100) || h.last[h.last.length - 1];
  const speed = (y - y0) / Math.max(1, e.timeStamp - t0); // px per ms over the last tenth of a second
  const pos = h.pos ?? (h.low ? h.lowY : 0);
  const moved = h.low ? h.lowY - pos : pos;
  const flick = h.low ? speed < -0.5 : speed > 0.5;
  const go = e.type === 'touchend' && (moved > h.lowY / 3 || (moved > 30 && flick));
  const low = go ? !h.low : h.low;
  h.modal.style.transition = 'transform 0.22s ease-out';
  h.modal.style.transform = `translateY(${low ? h.lowY : 0}px)`;
  setTimeout(() => {
    h.modal.style.transition = '';
    h.modal.style.transform = '';
    ui.swiping = false;
    ui.sheetLow = !low; // toggleSheet flips it to where it ended up, with the handle's words
    toggleSheet();
    if (ui.pendingRender) {
      ui.pendingRender = false;
      render();
    }
  }, 230);
}

// Tables (BETA): another table finishing while you're still playing gets a short note under the tiles (no burst, so
// it doesn't pull you out of your own game)
const TABLE_NOTE_MS = 4000;
function noticeTablesDone(was, snap) {
  const t = snap.tour;
  const v = snap.view;
  if (t.phase !== 'playing' || was.round !== t.round || !was.tables || DONE_PHASES.includes(v.phase) || t.watching != null) return;
  const j = t.tables.findIndex((x, k) => x.done && was.tables[k] && !was.tables[k].done && k !== t.table);
  if (j < 0) return;
  const x = t.tables[j];
  const who = x.wentOut == null ? 'nobody went out' : `${esc(snap.lobby.seats[x.wentOut].name)} went out`;
  ui.tableNote = { html: `🏁 <b>Table ${j + 1} is done</b> · ${who}`, at: Date.now() };
  setTimeout(render, TABLE_NOTE_MS + 30);
}
function tableNoteHTML() {
  const n = ui.tableNote;
  const age = n ? Date.now() - n.at : Infinity;
  if (age >= TABLE_NOTE_MS) return '';
  // carries on across redraws instead of starting over
  return `<div class="note-anchor"><div class="table-note" style="animation-delay:-${age}ms">${n.html}</div></div>`;
}

// ---------- the winner's card shower ----------
// When a game ends, little ♠ ♥ ♦ ♣ cards and paper confetti fall over the screen, only on the winner's phone (each
// winner's, on a shared win). Once per game on this page, on its own canvas over everything, gone when it's done.
const CONFETTI_COLORS = ['#f2c14e', '#d63b3b', '#fffdf7', '#2e7d4f', '#6b3fa0'];
const SUIT_BITS = [['♠', '#1d1d1f'], ['♥', '#c62828'], ['♦', '#c62828'], ['♣', '#1d1d1f']];
function celebrateWin() {
  const v = ui.snap && ui.snap.view;
  if (!v || v.phase !== 'gameOver' || outMomentOn()) return;
  const key = `${handGameKey()}:${v.seq}`;
  if (ui.celebrated === key || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  ui.celebrated = key;
  if (v.you == null || !winnersOf(v).includes(v.you)) return;
  confettiShower(1);
}

function confettiShower(amount) {
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const w = innerWidth;
  const h = innerHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const rand = (a, b) => a + Math.random() * (b - a);
  const bits = [];
  for (let i = 0; i < Math.round(46 * amount); i++) {
    const [suit, color] = SUIT_BITS[i % 4];
    bits.push({ card: true, suit, color, x: rand(0, w), y: rand(-h * 0.6, -30), vx: rand(-0.6, 0.6), vy: rand(2.2, 4), rot: rand(-0.6, 0.6), vr: rand(-0.04, 0.04), sway: rand(0, 6.28) });
  }
  for (let i = 0; i < Math.round(90 * amount); i++) {
    const color = CONFETTI_COLORS[(Math.random() * CONFETTI_COLORS.length) | 0];
    bits.push({ color, x: rand(0, w), y: rand(-h * 0.7, -10), vx: rand(-0.5, 0.5), vy: rand(1.6, 3.2), bw: rand(5, 9), bh: rand(7, 12), rot: rand(0, 6.28), vr: rand(-0.15, 0.15), sway: rand(0, 6.28), t: 0 });
  }
  const step = () => {
    ctx.clearRect(0, 0, w, h);
    let left = 0;
    for (const b of bits) {
      if (b.y > h + 40) continue;
      left++;
      b.sway += b.card ? 0.05 : 0.06;
      b.x += b.vx + Math.sin(b.sway) * (b.card ? 0.8 : 1.1);
      b.y += b.vy;
      b.rot += b.vr;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      if (b.card) {
        ctx.fillStyle = '#fffdf7';
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.15)';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(-11, -15, 22, 30, 3);
        else ctx.rect(-11, -15, 22, 30);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = b.color;
        ctx.font = '16px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.suit, 0, 1);
      } else {
        // a flat piece of paper turning over as it falls
        b.t++;
        ctx.scale(1, Math.cos(b.t * 0.18));
        ctx.fillStyle = b.color;
        ctx.fillRect(-b.bw / 2, -b.bh / 2, b.bw, b.bh);
      }
      ctx.restore();
    }
    if (left) requestAnimationFrame(step);
    else canvas.remove();
  };
  requestAnimationFrame(step);
}

// ---------- tour & tips ----------
// A short tour for someone's first game on this phone (during round 1's "look over your cards" pause, so nothing is
// happening yet), then a few one-time tips the first time certain moments come up. The tour blocks the game and can
// be skipped at any step; tips never block anything. Both live in #guide on body, and placeGuide() re-points them
// after every render because the things they point at move. Done/seen is remembered on this phone via store.
const TOUR = [
  {
    at: ['.table-empty', '.topbar .contract'],
    html: (v) => `<b>Each round has a goal.</b> This round it's <b>${contractText(v.round)}</b>. A set is 3 or more of the same card,
      like three 7s. A run is 4 or more in a row in one suit, like 5♥ 6♥ 7♥ 8♥.`,
  },
  { at: ['#hand'], html: () => '<b>These are your cards.</b> Tap cards to pick them. Drag them into any order you like, or tap Sort.' },
  {
    at: ['.center .pile'],
    html: () => `<b>Each turn starts with a draw:</b> one card from the deck, or the top card of the discard pile. If you pass on the
      discard, the others can buy it.`,
  },
  {
    at: ['.topbar .contract'],
    html: () => `<b>Lay down your goal.</b> When you have the cards, pick them and tap New set or New run, then Lay down. After that
      you can add cards to any pile on the table.`,
  },
  {
    at: ['.discard-pile'],
    html: () => `<b>End each turn with a discard.</b> Pick one card and tap the discard pile, or drag it there. The first to play
      all their cards wins the round, and the lowest score after ${ROUNDS.length} rounds wins the game.`,
  },
  {
    when: (v) => callsOn(v.options), // left out of a game with Shanghai calls off
    at: ['.shanghai-btn'],
    html: (v) => `<b>SHANGHAI!</b> If someone throws away a card that fits a pile on the table, tap this before the next player
      draws. They pick up ${v.options.shanghaiPenalty} extra cards.`,
  },
  {
    at: ['.players'],
    html: () => `<b>Everyone at the table.</b> The gold outline shows whose turn it is, <span class="dealer-badge inline">D</span>
      marks the dealer and <b class="buys-left">$</b> shows buys left. That's it. Have fun!`,
  },
];

// The tour's steps in this game
const tourSteps = () => TOUR.filter((t) => !t.when || !ui.snap?.view || t.when(ui.snap.view));

// One-time tips: when each applies, and what it points at. The Shanghai one only asks the question, so it never
// gives away whether the card really fits.
const TIPS = {
  takeOrBuy: {
    when: (v) => v.turn === v.you && v.mustDecide,
    at: ['.activity'],
    html: (v) => `<b>Take</b> puts the ${esc(cardLabel(v.discardTop))} in your hand. <b>Let others buy</b> lets them buy it
      first (it costs them ${v.options.buyPenalty} extra cards), then you draw from the deck.`,
  },
  buyEarly: {
    when: (v) => !!v.earlyBuy && v.earlyBuy.mine === undefined,
    at: ['.activity'],
    html: () => `You can say <b>Buy</b> or <b>No</b> now. It only counts if they let others buy. If more than one person says
      Buy, the first in line gets it. You can change your answer until someone gets the card.`,
  },
  shanghai: {
    when: (v) => callsOn(v.options) && v.phase === 'draw' && v.melds.length > 0 && lastLog(v, (e) => DISCARD_KINDS.includes(e.kind))?.seat !== v.you,
    at: ['.shanghai-btn'],
    html: () => 'Does that card fit on a pile on the table? If it does, tap <b>SHANGHAI!</b> before the next player draws.',
  },
  layDown: {
    when: (v) => ui.staged.length > 0 && !v.players[v.you].laid,
    at: ['.staging'],
    html: () => "Keep making groups until you have this round's goal, then tap <b>Lay down</b>. If something's not right, it'll say.",
  },
  chat: {
    when: () => Date.now() - ui.chatTipAt < 15000 && !ui.chatOpen,
    at: ['.overlay .chat-btn', '.result-sheet .chat-btn', '.chat-btn'], // on a score screen, its own 💬, not the one it covers
    html: () => `Someone sent a message! Tap <b>💬</b> to chat or send a quick reaction. If you'd rather not see messages pop up, turn
      off <b>Chat pop-ups</b> in Settings.`,
  },
  // Tables (BETA): your table finished before the others
  tablesWatch: {
    when: (v) => {
      const t = ui.snap.tour;
      return !!t && t.phase === 'playing' && t.watching == null && v.phase === 'roundOver' && t.tables.some((x, k) => k !== t.table && !x.done);
    },
    at: ['.live-table [data-act="watch"]'],
    reveal: true,
    html: () => "Your table is done. Tap <b>Watch</b> to see another table play. Nobody's cards show.",
  },
};

function guideTarget(selectors) {
  for (const sel of selectors) {
    const els = [...$app.querySelectorAll(sel)].filter((e) => e.offsetParent);
    if (els.length) return els;
  }
  return null;
}

// Decide what (if anything) to show, build it when that changes, and point it at its target.
function placeGuide() {
  const v = ui.snap && ui.snap.view;
  const inGame = !!(v && v.you != null && ui.session);
  if (inGame && ui.tour == null && !store.get('tourDone', false) && v.phase === 'ready' && !ui.modal) {
    ui.tour = 0;
    ui.dockCollapsed = false;
  }
  if (!inGame) ui.tour = null;
  // a tip stays up while its moment lasts, unless dismissed
  // tips wait while a pop-up or the chat is open
  if (ui.tip && (!inGame || ui.modal || chatCovers() || !TIPS[ui.tip].when(v))) ui.tip = null;
  if (inGame && ui.tour == null && !ui.tip && !ui.modal && !chatCovers() && !store.get('tipsOff', false)) {
    const seen = store.get('tipsSeen', []);
    const key = Object.keys(TIPS).find((k) => !seen.includes(k) && TIPS[k].when(v));
    if (key) {
      ui.tip = key;
      store.set('tipsSeen', [...seen, key]);
      stats.track('tip', { tip: key });
    }
  }
  const showing = ui.tour != null ? `tour:${ui.tour}` : ui.tip ? `tip:${ui.tip}` : null;
  let layer = document.getElementById('guide');
  if (!showing) {
    if (layer) layer.remove();
    return;
  }
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'guide';
    layer.addEventListener('click', onGuideClick);
    document.body.appendChild(layer);
  }
  const tour = ui.tour != null;
  const item = tour ? tourSteps()[ui.tour] : TIPS[ui.tip];
  const fresh = layer.dataset.showing !== showing;
  if (fresh) {
    layer.dataset.showing = showing;
    layer.className = tour ? 'tour' : 'tip';
    const last = tour && ui.tour === tourSteps().length - 1;
    const foot = tour
      ? `<button class="guide-skip" data-guide="skip">Skip tour</button><span class="guide-steps">${ui.tour + 1} of ${tourSteps().length}</span>
        <button class="primary" data-guide="next">${last ? 'Play!' : 'Next'}</button>`
      : '<button class="guide-skip" data-guide="tipsOff">Turn off tips</button><button class="primary" data-guide="gotIt">Got it</button>';
    layer.innerHTML = `${tour ? '<div class="guide-block"></div>' : ''}<div class="guide-spot"></div>
      <div class="guide-bubble"><p>${item.html(v)}</p><div class="guide-foot">${foot}</div></div>`;
  }
  const spot = layer.querySelector('.guide-spot');
  const bubble = layer.querySelector('.guide-bubble');
  const els = guideTarget(item.at);
  // a target in a pop-up's scrolling middle is brought into view when the tip first shows
  if (els && fresh && item.reveal) els[0].scrollIntoView({ block: 'center' });
  if (!els) {
    // nothing to point at (e.g. scrolled away): just the note, in the middle
    spot.hidden = true;
    spot.removeAttribute('style');
    bubble.className = 'guide-bubble';
    bubble.style.top = `${Math.max(16 + safeTop(), (innerHeight - bubble.offsetHeight) / 2)}px`;
    return;
  }
  const pad = 6;
  // the area it covers, kept on screen (the player row can be wider than the screen)
  const r = els
    .map((e) => e.getBoundingClientRect())
    .reduce((a, b) => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) }), {
      left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity,
    });
  r.left = Math.max(r.left, pad + 4);
  r.right = Math.min(r.right, document.documentElement.clientWidth - pad - 4);
  spot.hidden = false;
  Object.assign(spot.style, {
    left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.right - r.left + 2 * pad}px`, height: `${r.bottom - r.top + 2 * pad}px`,
  });
  const h = bubble.offsetHeight;
  const fitsAbove = r.top - pad - 14 - h >= 8 + safeTop();
  const fitsBelow = r.bottom + pad + 14 + h <= innerHeight - 8;
  // the tour reads top to bottom; a tip goes above when it can, so it doesn't cover the cards it's about
  const below = tour ? fitsBelow || !fitsAbove : !fitsAbove;
  bubble.className = `guide-bubble ${below ? 'below' : 'above'}`;
  bubble.style.top = `${below ? Math.min(r.bottom + pad + 14, innerHeight - h - 8) : r.top - pad - 14 - h}px`;
  const b = bubble.getBoundingClientRect();
  bubble.style.setProperty('--arrow-x', `${Math.max(24, Math.min(b.width - 24, (r.left + r.right) / 2 - b.left))}px`);
}

function onGuideClick(e) {
  const act = e.target.closest('[data-guide]')?.dataset.guide;
  if (act === 'skip') stats.track('tour', { finished: false, step: ui.tour + 1 });
  if (act === 'next' && ui.tour + 1 >= tourSteps().length) stats.track('tour', { finished: true, step: tourSteps().length });
  if (act === 'tipsOff') stats.track('tips_off', { tip: ui.tip });
  if (act === 'next') ui.tour = ui.tour + 1 < tourSteps().length ? ui.tour + 1 : null;
  if (act === 'skip' || (act === 'next' && ui.tour == null)) {
    ui.tour = null;
    store.set('tourDone', true);
  }
  if (act === 'gotIt') ui.tip = null;
  if (act === 'tipsOff') {
    ui.tip = null;
    store.set('tipsOff', true);
  }
  if (act) render();
}

// ---------- events ----------
function startHost(solo) {
  ui.name = ui.name.trim();
  if (!ui.name) {
    ui.homeError = 'Enter your name first.';
    return render();
  }
  store.set('name', ui.name);
  ui.homeError = null;
  try {
    startSession(new HostSession({ name: ui.name, clientId, solo }));
    applyLastRules();
  } catch (err) {
    ui.homeError = 'Could not start: ' + err.message;
    render();
  }
}

function startJoin() {
  ui.name = ui.name.trim();
  const code = ui.joinCode.trim().toUpperCase();
  if (!ui.name) {
    ui.homeError = 'Enter your name first.';
    return render();
  }
  if (code.length < 4) {
    ui.homeError = 'Enter the room code from the host.';
    return render();
  }
  store.set('name', ui.name);
  ui.homeError = null;
  const u = new URL(location.href);
  u.searchParams.set('join', code);
  history.replaceState(null, '', u);
  startSession(new ClientSession({ code, name: ui.name, clientId, join: joinRoom }));
}

function leave() {
  const snap = ui.snap;
  ui.rulesOpen = false; // the house rules start folded in every new lobby
  if (snap && snap.view && snap.view.phase !== 'gameOver') stats.track('game_left', { ...whereInGame(snap), how: 'went home' });
  clearTimeout(gameStats.idleTimer);
  gameStats.key = null;
  if (snap && snap.isHost && snap.view && snap.view.phase !== 'gameOver' && !snap.solo) {
    if (!confirm("Everyone's game will pause until you come back to it from Your games. Leave anyway?")) return;
  }
  if (ui.session) ui.session.close();
  if (snap && snap.isHost && snap.view && snap.view.phase === 'gameOver') HostSession.clearSaved(ui.session.gameId);
  ui.session = null;
  ui.snap = null;
  ui.modal = null;
  ui.chatOpen = false;
  ui.chatPops = [];
  ui.joinCode = '';
  const u = new URL(location.href);
  u.searchParams.delete('join');
  history.replaceState(null, '', u);
  render();
  reloadIfIdle();
}

async function share() {
  const code = ui.snap.lobby.code;
  const link = inviteLink(code);
  const text = `Come play Shanghai with me! Room code ${code}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Shanghai', text, url: link });
      return;
    }
  } catch {
    return;
  }
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied!');
  } catch {
    prompt('Copy this link:', link);
  }
}

// With cards selected, a tap on nothing (the felt, the space around the hand) clears them, like Clear. A tap that lands
// just beside something you can tap doesn't: that was meant for it.
const TAPPABLE = 'a, button, input, select, textarea, label, [data-act], [data-card], [data-drop], [data-drag], [data-meld], ' +
  '[data-staged-card], [data-grip], .card, .meld';
const TAP_GRACE = 18;
function nearTappable(x, y) {
  const pts = [[0, 0]];
  for (let i = 0; i < 8; i++) pts.push([Math.cos((i * Math.PI) / 4) * TAP_GRACE, Math.sin((i * Math.PI) / 4) * TAP_GRACE]);
  return pts.some(([dx, dy]) => document.elementsFromPoint(x + dx, y + dy).some((el) => el.closest(TAPPABLE)));
}
function tapOffClears(e) {
  if (!ui.selected.size || ui.modal || ui.drag || !ui.snap || !ui.snap.view) return;
  if (e.target.closest(TAPPABLE) || nearTappable(e.clientX, e.clientY)) return;
  ui.selected.clear();
  render();
}

function onClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) {
    if (ui.swallowClick) ui.swallowClick = false;
    else tapOffClears(e);
    return;
  }
  if (ui.swallowClick) {
    ui.swallowClick = false;
    return;
  }
  // clicks inside a modal shouldn't hit the backdrop's close handler
  if (t.classList.contains('overlay') && e.target.closest('[data-stop]')) return;
  const act = t.dataset.act;
  const v = ui.snap && ui.snap.view;
  const isWild = v ? wildTest(v.options) : null;

  switch (act) {
    case 'host':
      return startHost(false);
    case 'solo':
      return startHost(true);
    case 'resume': {
      const saved = HostSession.saved(t.dataset.id);
      if (!saved) return render();
      startSession(new HostSession({ name: ui.name, clientId, solo: saved.solo, restore: saved }));
      return;
    }
    case 'viewAllGames':
      ui.allGames = true;
      window.scrollTo(0, 0);
      return render();
    case 'homeBack':
      ui.allGames = false;
      return render();
    case 'rejoin':
      ui.joinCode = t.dataset.code;
      return startJoin();
    case 'forgetGame': {
      const saved = HostSession.saved(t.dataset.id);
      const what = saved && !saved.solo ? `the game in room ${saved.lobby.code}` : 'this game against the computer';
      if (saved && !confirm(`Delete ${what}? You won't be able to finish it.`)) return;
      HostSession.clearSaved(t.dataset.id);
      return render();
    }
    case 'forgetJoined':
      forgetJoined(t.dataset.code);
      if (ui.session) return leave();
      return render();
    case 'join':
      return startJoin();
    case 'leave':
      return leave();
    case 'share':
      return share();
    case 'rules':
      ui.modal = 'rules';
      return render();
    case 'replayTour':
      // starts the tour (and the tips) over: now if you're in a game, else in your next one
      store.set('tourDone', false);
      store.set('tipsSeen', []);
      store.set('tipsOff', false);
      ui.modal = null;
      if (v && v.you != null) {
        ui.tour = 0;
        ui.dockCollapsed = false;
      } else toast('The tour will start in your next game.');
      return render();
    case 'modal':
      // a tap meant for buy buttons that just went away
      if (t.dataset.m === 'log' && t.closest('.activity') && logHeld()) return;
      ui.modal = t.dataset.m;
      if (ui.modal === 'feedback') ui.fbPhotos = [];
      return render();
    case 'sendFeedback':
      return sendFeedback(t);
    case 'removeFbPhoto':
      ui.fbPhotos.splice(Number(t.dataset.i), 1);
      return showFeedbackPhotos();
    case 'saveCrop':
      return saveCrop();
    case 'cancelCrop':
      ui.crop = null;
      ui.modal = 'settings';
      return render();
    case 'sheetToggle':
      return toggleSheet();
    case 'peekTable':
      ui.peekTable = !!t.dataset.on;
      return render();
    case 'closeModal':
      ui.crop = null;
      ui.quickEdit = null;
      ui.modal = null;
      ui.wildPrompt = null;
      return render();
    case 'showContract':
      // the contract is cut short on a narrow phone: tapping it says it in full
      if (t.scrollWidth > t.clientWidth + 1) toast(`This round: ${t.textContent}`);
      return;
    case 'toggleDock':
      if (ui.dockCollapsed) return raiseHand();
      return lowerHand(t.closest('.dock'));
    case 'addToHome':
      return addToHome();
    case 'setSound':
      ui.sound = t.dataset.val === '1';
      store.set('sound', ui.sound);
      return render();
    case 'setChatPopups':
      ui.chatPopups = t.dataset.val === '1';
      store.set('chatPopups', ui.chatPopups);
      if (!ui.chatPopups) ui.chatPops = [];
      return render();
    case 'chat':
      // beside the game, the 💬 closes it again too
      return ui.chatOpen && chatDocks() ? closeChat() : openChat();
    case 'quickEmoji':
      ui.quickEdit = { kind: 'emoji', i: Number(t.dataset.i) };
      return render();
    case 'quickAdd':
      ui.quickEdit = { kind: 'saying' };
      return render();
    case 'quickCancel':
      ui.quickEdit = null;
      return render();
    case 'quickIdea':
      return quickMsg(addSaying(t.textContent));
    case 'quickOwn':
      return quickMsg(addSaying(document.querySelector('#quick-sheet [data-field="quickSaying"]').value));
    case 'quickChange':
      ui.quickEdit = { kind: 'saying', i: Number(t.dataset.i) };
      return render();
    case 'quickRemove':
      ui.quickSayings = ui.quickSayings.filter((_, i) => i !== Number(t.dataset.i));
      ui.quickEdit = null;
      saveQuick();
      return render();
    case 'quickReset':
      ui.quickEmoji = [...CHAT_EMOJI];
      ui.quickSayings = [...CHAT_SAYINGS];
      saveQuick();
      return render();
    case 'setCardBack':
      ui.cardBack = t.dataset.val;
      store.set('cardBack', ui.cardBack);
      applyCardBack();
      return render();
    case 'setSortDesc':
      ui.sortDesc = t.dataset.val === '1';
      store.set('sortDesc', ui.sortDesc);
      if (v && ui.sortMode && ui.sortMode !== 'manual') {
        const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
        ui.order = sortIds(v.hand, ui.sortMode).sort((a, b) => Number(stagedIds.has(a)) - Number(stagedIds.has(b)));
      }
      return render();
    case 'addBot':
    case 'start':
    case 'nextRound':
    case 'playAgain':
    case 'drawDeck':
    case 'drawDiscard':
    case 'allowBuy':
    case 'ready':
    case 'undo':
      ui.modal = null;
      if (act === 'start' || act === 'playAgain') ui.rulesOpen = false; // a new lobby starts with the house rules folded
      if (act === 'start' && ui.snap?.isHost && ui.snap.lobby) rememberRules(ui.snap.lobby);
      send({ type: act });
      return render();
    case 'removeSeat':
    case 'toggleBot':
      ui.modal = null;
      send({ type: act, seat: Number(t.dataset.seat) });
      return render();
    case 'toggleRules':
      ui.rulesOpen = !ui.rulesOpen;
      render();
      if (ui.rulesOpen) document.querySelector('.house-rules')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    case 'noop':
      return;
    case 'pickRules': {
      const mine = t.dataset.key ? savedRules().find((r) => r.key === t.dataset.key) : null;
      if (mine) useSavedRules(mine);
      else if (t.dataset.id) send({ type: 'setRules', id: t.dataset.id });
      return render();
    }
    case 'rulesSave':
      ui.rulesEdit = { kind: 'save' };
      return render();
    case 'rulesRename':
    case 'rulesRemove':
      ui.rulesEdit = { kind: act === 'rulesRename' ? 'rename' : 'remove', key: t.dataset.key };
      return render();
    case 'rulesUpdate': {
      const list = savedRules();
      const r = list.find((x) => x.key === t.dataset.key);
      if (!r) return render();
      r.rules = rulesIn(ui.snap.lobby.options);
      store.set('savedRules', list);
      useSavedRules(r);
      return render();
    }
    case 'rulesCancel':
      ui.rulesEdit = null;
      return render();
    case 'rulesSaveYes': {
      const sheet = document.getElementById('rules-sheet');
      if (sheet) sheet.say(saveRulesAs(sheet.querySelector('[data-field="rulesName"]').value));
      return;
    }
    case 'rulesRemoveYes':
      return removeSavedRules(t.dataset.key);
    case 'setMode':
      send({ type: 'setMode', mode: t.dataset.mode });
      return render();
    case 'setTables':
      send({ type: 'setTables', count: Number(t.dataset.count) });
      return render();
    case 'shuffleTables':
      send({ type: 'shuffleTables' });
      return render();
    case 'moveSeat':
      ui.moveSeat = Number(t.dataset.seat);
      ui.modal = 'moveSeat';
      return render();
    case 'moveTo':
      ui.modal = null;
      send({ type: 'moveSeat', seat: ui.moveSeat, table: Number(t.dataset.table) });
      return render();
    case 'swapWith':
      ui.modal = null;
      send({ type: 'moveSeat', seat: ui.moveSeat, with: Number(t.dataset.seat) });
      return render();
    case 'watch':
      ui.modal = null;
      send({ type: 'watch', table: t.dataset.table === '' ? null : Number(t.dataset.table) });
      return render();
    case 'tieDraw':
      send({ type: 'tieDraw' });
      return render();
    case 'nextTab':
      ui.nextTab = t.dataset.tab;
      return render();
    case 'buyAnswer':
      if (t.disabled || (t.dataset.buy !== 'clear' && buyLocked())) return;
      send({ type: 'buyAnswer', buy: t.dataset.buy === 'clear' ? null : t.dataset.buy === '1', card: t.dataset.card ? Number(t.dataset.card) : undefined });
      return render();
      return render();
    case 'swapOrAdd': {
      const wp = ui.wildPrompt;
      ui.modal = null;
      ui.wildPrompt = null;
      if (wp) {
        const res =
          t.dataset.choice === 'swap'
            ? send({ type: 'swapWild', meldId: wp.meldId, id: wp.ids[0] })
            : send({ type: 'addToMeld', meldId: wp.meldId, ids: wp.ids });
        if (res.ok) ui.selected.clear();
      }
      return render();
    }
    case 'callShanghai':
      send({ type: 'shanghai' });
      return;
    case 'arm':
      ui.armed = !ui.armed;
      if (ui.armed) toast('Your next discard is declared dead: no penalty, but nobody can pick it up.');
      return render();
    case 'stage':
      stageGroup(t.dataset.type, selectedCards(v), isWild);
      return render();
    case 'moveWild':
    case 'stagedWhy':
      // with cards selected, a tap on the group still adds them to it
      if (ui.selected.size) {
        addToStaged(v, Number(t.dataset.i), selectedCards(v), isWild);
        return render();
      }
      if (t.dataset.act === 'stagedWhy') return toast(stagedProblem(v, ui.staged[Number(t.dataset.i)], isWild), false, undefined, true);
      moveWild(v, Number(t.dataset.i), Number(t.dataset.id), isWild);
      return render();
    case 'addToStaged': {
      const added = selectedCards(v);
      if (!added.length) return toast('Select cards to add to this group. Drag a card out to take it back, or tap ✕ to put them all back.');
      addToStaged(v, Number(t.dataset.i), added, isWild);
      return render();
    }
    case 'unstage':
      ui.staged.splice(Number(t.dataset.i), 1);
      return render();
    case 'layDown':
      // a run goes down as it's shown, jokers where they sit
      send({
        type: 'layDown',
        groups: ui.staged.map((g) => ({ type: g.type, ids: g.type === 'run' ? stagedRun(g, stagedCards(v, g), isWild).cards.map((c) => c.id) : g.ids })),
      });
      return render();
    case 'discard':
      discard([...ui.selected][0]);
      return render();
    case 'clearSel':
      ui.selected.clear();
      return render();
    case 'sort': {
      const stagedIds = new Set(ui.staged.flatMap((g) => g.ids));
      ui.sortMode = t.dataset.how;
      ui.sortBy = t.dataset.how;
      ui.order = sortIds(v.hand, t.dataset.how).sort((a, b) => Number(stagedIds.has(a)) - Number(stagedIds.has(b)));
      return render();
    }
    case 'playOn':
      playOn(v, v.melds.find((m) => m.id === Number(t.dataset.meld)), selectedCards(v), isWild);
      return render();
    case 'wildEnd': {
      const wp = ui.wildPrompt;
      ui.modal = null;
      ui.wildPrompt = null;
      if (wp) {
        const res = send({ type: wp.swap ? 'swapWild' : 'addToMeld', meldId: wp.meldId, ids: wp.ids, wildEnd: t.dataset.end });
        if (res.ok) ui.selected.clear();
      }
      return render();
    }
  }
}

function onInput(e) {
  const f = e.target.dataset.field;
  if (f === 'name') ui.name = e.target.value;
  if (f === 'joinCode') ui.joinCode = e.target.value.toUpperCase();
}

function onChange(e) {
  if (e.target.dataset.field === 'fbPhotos') return addFeedbackPhotos(e.target);
  if (e.target.dataset.field === 'cardPhoto') return startCardPhoto(e.target);
  const key = e.target.dataset.opt;
  if (!key) return;
  send({ type: 'setOption', key, value: JSON.parse(e.target.value) });
  // changing a rule brings up Save these rules under the rows: make sure it's seen
  document.querySelector('.rules-save')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function onKey(e) {
  if (e.key === 'Enter' && e.target.dataset.field === 'joinCode') startJoin();
  if (e.key === 'Escape' && ui.chatOpen && ui.reactPick != null) return closeReactPick();
  if (e.key === 'Escape' && ui.chatOpen && !(chatDocks() && ui.modal)) return closeChat();
  if (e.key === 'Escape' && ui.modal) {
    ui.modal = null;
    render();
  }
}

// scroll events don't bubble, so listen while they pass down to the sideways rows
$app.addEventListener('scroll', (e) => {
  if (e.target.classList && e.target.classList.contains('hscroll')) markEdgeFade(e.target);
}, true);
$app.addEventListener('click', onClick);
$app.addEventListener('input', onInput);
$app.addEventListener('change', onChange);
// on the whole page, so Escape closes a pop-up or the chat wherever the focus is (the chat and the feedback form sit outside #app)
document.addEventListener('keydown', onKey);
$app.addEventListener('pointerdown', onPointerDown);
$app.addEventListener('touchstart', onHandTouchStart, { passive: true });
$app.addEventListener('touchmove', onHandTouchMove, { passive: false });
$app.addEventListener('touchend', onHandTouchEnd);
$app.addEventListener('touchcancel', onHandTouchEnd);
$app.addEventListener('touchstart', onSheetTouchStart, { passive: true });
$app.addEventListener('touchmove', onSheetTouchMove, { passive: false });
$app.addEventListener('touchend', onSheetTouchEnd);
$app.addEventListener('touchcancel', onSheetTouchEnd);
window.addEventListener('pointermove', onPointerMove);
window.addEventListener('pointerup', onPointerUp);
window.addEventListener('pointercancel', (e) => {
  if (ui.drag && e.pointerId === ui.drag.pointerId) {
    endDrag(ui.drag);
    render();
  }
});
window.addEventListener('resize', () => {
  layoutHand();
  markTableOverflow();
  fitHomeGames();
  placeTapSpots();
  placePeekBar();
  placeChatPops();
  placeGuide();
  placeDockedChat();
  unscrollGame();
});
// The game screen is exactly the screen's height and never scrolls the page. An iPhone turned sideways and back can
// leave the page scrolled anyway (the top bar and ☰ under the status bar, a blank strip under the hand), so put it
// back at the top, also a little later since the phone settles its size after the turn. Not while typing: the
// keyboard scrolls the page on purpose.
function unscrollGame() {
  const fix = () => {
    const el = document.activeElement;
    if (!$app.querySelector('.game') || (el && el.matches('input, textarea, select'))) return;
    if (scrollX || scrollY) scrollTo(0, 0);
  };
  fix();
  setTimeout(fix, 150);
  setTimeout(fix, 600);
}
window.addEventListener('orientationchange', unscrollGame);
window.addEventListener('scroll', () => scrollY > 0 && unscrollGame(), { passive: true });
window.visualViewport && visualViewport.addEventListener('resize', unscrollGame);
// Keep the page at 100%: Safari ignores user-scalable=no, so block pinch gestures directly
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => e.touches.length > 1 && e.preventDefault(), { passive: false });
setInterval(() => {
  if (!ui.windowDeadline) return;
  document.querySelectorAll('[data-countdown]').forEach((el) => (el.textContent = secondsLeft()));
}, 250);

// ---------- usage stats ----------
// What gets counted, from this player's side of the game (TELEMETRY.md has the list). Rounds and games are counted on
// every device in the game; `role` tells the host's count (solo or host) from the players who joined.
const IDLE_MS = 90 * 1000;
const gameStats = { key: null, phase: null, status: null, since: 0, roundSince: 0, refused: new Set(), idleTimer: null, idleSent: null, input: 0 };

function statsRole(snap) {
  return snap.solo ? 'vs computer' : snap.isHost ? 'host' : 'joined';
}

function whereInGame(snap) {
  const v = snap.view;
  const people = v.players.filter((p) => !p.bot).length;
  return {
    role: statsRole(snap),
    round: v.round + 1,
    phase: v.phase,
    minutes: Math.round((Date.now() - gameStats.since) / 60000),
    people,
    computers: v.players.length - people,
    ...(snap.tour ? { tables: snap.tour.tables.length } : {}),
  };
}

function trackOpen() {
  stats.pageView();
  stats.track('open', {
    app: isStandalone() ? 'home screen' : 'browser',
    device: isIOS ? 'iPhone or iPad' : isAndroid ? 'Android' : 'computer',
    returning: !!ui.name,
    invite: !!ui.joinCode,
    savedGames: HostSession.savedGames().length + joinedGames().length,
  });
}

function trackSnapshot(snap) {
  const g = gameStats;
  if (snap.status !== g.status) {
    if (['slow', 'no-host', 'error'].includes(snap.status)) stats.track('connect_trouble', { status: snap.status });
    if (snap.status === 'kicked' && g.key) stats.track('game_left', { role: 'joined', how: 'removed' });
    g.status = snap.status;
  }
  const v = snap.view;
  if (!v || v.you == null) return;
  const key = handGameKey();
  if (key !== g.key) {
    Object.assign(g, { key, phase: null, since: Date.now(), roundSince: Date.now(), refused: new Set() });
    const fresh = v.round === 0 && v.phase === 'ready';
    const o = v.options || {};
    const where = whereInGame(snap);
    stats.track(fresh ? 'game_start' : 'game_resumed', {
      ...where,
      ...(where.computers ? { skill: botLevelFor(o) } : {}),
      decks: decksFor(o),
      ...(snap.lobby && snap.lobby.rules ? { rules: snap.lobby.rules.changed ? 'own' : snap.lobby.rules.id } : {}),
    });
  }
  const done = ['roundOver', 'gameOver', 'tieVote'];
  if (g.phase === 'ready' && v.phase !== 'ready') g.roundSince = Date.now();
  // only rounds seen ending here: opening a saved game that's already between rounds isn't one
  if (g.phase && !done.includes(g.phase) && done.includes(v.phase) && v.roundResult) {
    const w = v.roundResult.winner;
    stats.track('round_end', {
      ...whereInGame(snap),
      outcome: w == null ? 'nobody went out' : w === v.you ? 'you' : v.players[w].bot ? 'computer' : 'person',
      roundMinutes: Math.round((Date.now() - g.roundSince) / 60000),
      tiebreaker: inTiebreaker(v),
    });
  }
  if (g.phase && g.phase !== 'gameOver' && v.phase === 'gameOver') {
    const winners = v.winners || [];
    stats.track('game_end', {
      ...whereInGame(snap),
      result: !winners.includes(v.you) ? 'lost' : winners.length > 1 ? 'shared the win' : 'won',
      tiebreaker: !!v.tiebreak,
    });
  }
  g.phase = v.phase;
  watchIdle(v);
}

// A turn of yours with nothing happening for a while: maybe stuck. Touching the screen counts as something happening,
// and a pop-up being open or the app being in the background doesn't count as stuck.
function watchIdle(v) {
  const g = gameStats;
  clearTimeout(g.idleTimer);
  const turnKey = `${g.key}:${v.round}:${v.turn}`;
  if (v.turn !== v.you || !['draw', 'play'].includes(v.phase) || g.idleSent === turnKey) return;
  const check = () => {
    if (handGameKey() !== g.key) return;
    const quiet = Date.now() - Math.max(g.input, g.lastChange);
    if (quiet < IDLE_MS || ui.modal || document.visibilityState !== 'visible') {
      g.idleTimer = setTimeout(check, Math.max(IDLE_MS - quiet, 5000));
      return;
    }
    g.idleSent = turnKey;
    if (ui.snap && ui.snap.view) stats.track('idle_turn', { ...whereInGame(ui.snap), laidDown: !!v.players[v.you].laid });
  };
  g.lastChange = Date.now();
  g.idleTimer = setTimeout(check, IDLE_MS);
}
window.addEventListener('pointerdown', () => (gameStats.input = Date.now()), { capture: true, passive: true });

// A move the game turned down. The same message is counted once per round, so a tap repeated ten times is one row.
function trackRefused(text) {
  const v = ui.snap.view;
  const error = plainError(text);
  const key = `${v.round}:${error}`;
  if (!error || gameStats.refused.has(key)) return;
  gameStats.refused.add(key);
  stats.track('refused', { error, round: v.round + 1, phase: v.phase, role: statsRole(ui.snap) });
}

// Closing the page mid-game (a phone app swiped away may not get the chance to say so)
window.addEventListener('pagehide', () => {
  const snap = ui.snap;
  if (snap && snap.view && snap.view.you != null && snap.view.phase !== 'gameOver') stats.trackNow('game_left', { ...whereInGame(snap), how: 'closed' });
});

let errorsSent = 0;
function trackError(message, where = '') {
  if (errorsSent++ >= 5) return;
  stats.track('js_error', { message: String(message || 'unknown').slice(0, 200), where });
}
window.addEventListener('error', (e) => trackError(e.message, `${(e.filename || '').split('/').pop().split('?')[0]}:${e.lineno || 0}`));
window.addEventListener('unhandledrejection', (e) => trackError(e.reason && (e.reason.message || e.reason), 'promise'));

// ---------- updates ----------
// Phones keep the game's files, and a home screen app is often just resumed from memory, so a new release can stay
// out of sight for a long time. When the page opens or comes back into view, ask the site which release is live
// (version.json, never from a saved copy). If it's newer, reload, but only from the home screen and not while typing,
// so a game is never interrupted: in a game it waits until you're back home.
async function checkForUpdate() {
  if (!APP_VERSION) return;
  try {
    const res = await fetch('version.json', { cache: 'no-store' });
    const { version } = await res.json();
    if (version && version !== APP_VERSION) ui.updateReady = version;
  } catch {}
  reloadIfIdle();
}

function reloadIfIdle() {
  if (!ui.updateReady || ui.session || ui.modal === 'feedback' || ui.modal === 'cropPhoto') return;
  const el = document.activeElement;
  if (el && el.matches('input, textarea')) return;
  // once per release: if the reload still brought the old page, wait for the next time the game is opened rather
  // than reloading over and over
  try {
    if (sessionStorage.getItem('shanghai.updatedTo') === ui.updateReady) return;
    sessionStorage.setItem('shanghai.updatedTo', ui.updateReady);
  } catch {
    return;
  }
  // a new address the phone has no saved copy of, so the page itself comes fresh too
  const u = new URL(location.href);
  u.searchParams.set('v', ui.updateReady);
  location.replace(u);
}

document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkForUpdate());

// Test hook: ?debug exposes UI state to automated browser tests
if (new URLSearchParams(location.search).has('debug')) window.__shanghai = ui;

trackOpen();
// Opening an invite link with a saved name joins straight away
if (ui.joinCode && ui.name) startJoin();
else render();
checkForUpdate();
