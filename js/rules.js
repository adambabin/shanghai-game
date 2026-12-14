// House rules and round setup. Edit this file to change how the game plays.

// One entry per round. `deal` is how many cards each player gets.
export const ROUNDS = [
  { sets: 2, runs: 0, deal: 11 },
  { sets: 1, runs: 1, deal: 11 },
  { sets: 0, runs: 2, deal: 11 },
  { sets: 3, runs: 0, deal: 11 },
  { sets: 2, runs: 1, deal: 11 },
  { sets: 1, runs: 2, deal: 11 },
  { sets: 0, runs: 3, deal: 11 },
];

// The game used to have 11 rounds. Games saved before it went to 7 may still be in one of these; they end after it.
const RETIRED_ROUNDS = [
  { sets: 3, runs: 1, deal: 11 },
  { sets: 1, runs: 3, deal: 11 },
  { sets: 4, runs: 0, deal: 13 },
  { sets: 0, runs: 4, deal: 13 },
];

// A round's contract and deal, including the retired rounds older saved games may still be playing
export function roundCfg(round) {
  return ROUNDS[round] || RETIRED_ROUNDS[round - ROUNDS.length];
}

// The last round of a game: round 7, or the round an older saved game was already in past it
export function isLastRound(round) {
  return round >= ROUNDS.length - 1;
}

export const SET_MIN = 3; // cards of the same rank
export const RUN_MIN = 4; // cards in a row, same suit
// Every set and run needs more real cards than wild cards (see melds.js).

export const MAX_PLAYERS = 8;

// Defaults for the options the host can change in the lobby.
export const DEFAULT_OPTIONS = {
  buyLimit: 2, // buys per player per round
  buyPenalty: 2, // extra cards from the deck on top of the card you buy
  twoClubsWild: false, // jokers are always wild; optionally the 2 of clubs too
  shanghaiPenalty: 2, // cards the discarder picks up when Shanghai is called on them
  falseCallPenalty: 0, // cards picked up for calling Shanghai when there isn't one (0 = no penalty)
  botSpeed: 1, // 0.5 = fast, 1 = normal, 2 = slow
  botLevel: 'normal', // computer skill: 'easy', 'normal' or 'hard'
  decks: 3, // standard decks shuffled together, each with its 2 jokers; 2 to 6
  deal: 11, // cards dealt each round: 11, or '10-12' (10 in rounds 1 to 4, then 12)
  shanghaiCalls: true, // false: nobody calls Shanghai, and any discard can be bought or taken
};

export const BOT_LEVELS = [
  ['easy', 'Easy', 'Makes slips. Often leaves you a card to Shanghai.'],
  ['normal', 'Normal', 'Plays well, but now and then leaves an opening.'],
  ['hard', 'Hard', 'Plays to win. Rarely gives you a Shanghai.'],
];

// The computer skill a game uses. Older saved games have no setting and get Normal.
export function botLevelFor(options = {}) {
  return BOT_LEVELS.some(([k]) => k === options.botLevel) ? options.botLevel : DEFAULT_OPTIONS.botLevel;
}

export const MIN_DECKS = 2;
export const MAX_DECKS = 6;

// How many decks a game uses (3 by default, 162 cards; 2 to 6). Older saved games have no setting and get the default.
export function decksFor(options = {}) {
  const n = Number(options.decks) || DEFAULT_OPTIONS.decks;
  return Math.min(MAX_DECKS, Math.max(MIN_DECKS, n));
}

export function contractText(round) {
  const r = roundCfg(round);
  const parts = [];
  if (r.sets) parts.push(`${r.sets} Set${r.sets > 1 ? 's' : ''}`);
  if (r.runs) parts.push(`${r.runs} Run${r.runs > 1 ? 's' : ''}`);
  return parts.join(' + ');
}

export const DEALS = [
  [11, '11'],
  ['10-12', '10, then 12'],
];

// Cards dealt in a round. Older saved games have no setting and get 11 (13 in the retired rounds 10 and 11).
export function dealFor(options = {}, round = 0) {
  if (options.deal === '10-12') return round < 4 ? 10 : 12;
  return roundCfg(round).deal;
}

// Can anyone call Shanghai in this game? Older saved games have no setting: yes.
export function callsOn(options = {}) {
  return options.shanghaiCalls !== false;
}

// ---------- rule sets: the presets, and what a set of saved rules holds ----------

// The rules a preset or a saved set carries. Computer speed and skill aren't among them: they stay with each game.
export const RULE_VALUES = {
  decks: [2, 3, 4, 5, 6],
  deal: DEALS.map(([v]) => v),
  buyLimit: [0, 1, 2, 3, 4],
  buyPenalty: [0, 1, 2, 3],
  twoClubsWild: [false, true],
  shanghaiCalls: [true, false],
  shanghaiPenalty: [2, 3, 4],
  falseCallPenalty: [0, 1, 2, 3],
};
export const RULE_KEYS = Object.keys(RULE_VALUES);

const BASE_RULES = Object.fromEntries(RULE_KEYS.map((k) => [k, DEFAULT_OPTIONS[k]]));

// `decks` can be a function of how many sit at a table: Liverpool uses 2 decks, 3 from 5 players.
export const PRESETS = [
  { id: 'default', name: 'Default', about: 'The rules this game was made for: 3 decks, a buy costs 2 cards, and anyone can call Shanghai.', rules: BASE_RULES },
  {
    id: 'liverpool',
    name: 'Liverpool',
    about: 'The most common way to play: fewer decks, a buy costs 1 card, and nobody calls Shanghai.',
    rules: { ...BASE_RULES, decks: (n) => (n >= 5 ? 3 : 2), deal: '10-12', buyLimit: 3, buyPenalty: 1, shanghaiCalls: false },
  },
  { id: 'classic', name: 'Classic Shanghai', about: 'Shanghai as most rule books have it: 3 buys a round, and a buy costs 1 card.', rules: { ...BASE_RULES, buyLimit: 3, buyPenalty: 1 } },
];

// Any rules made safe to use: unknown values (a set saved by a newer version, or a bad message) fall back to the default.
export function cleanRules(rules = {}) {
  return Object.fromEntries(RULE_KEYS.map((k) => [k, RULE_VALUES[k].includes(rules[k]) ? rules[k] : DEFAULT_OPTIONS[k]]));
}

// A rule set's rules for a table of `players` (a preset's decks can depend on it)
export function rulesOf(set, players) {
  const rules = { ...set.rules };
  if (typeof rules.decks === 'function') rules.decks = rules.decks(players);
  return cleanRules(rules);
}

// The rules among a game's options
export function rulesIn(options = {}) {
  return cleanRules({ ...options, decks: decksFor(options) });
}

// Which rules differ between two sets of rules
export function rulesChanged(a, b) {
  return RULE_KEYS.filter((k) => a[k] !== b[k]);
}

// The preset nearest to these rules (fewest rules changed; the first on a tie)
export function nearestPreset(rules, players) {
  let best = PRESETS[0];
  for (const p of PRESETS) if (rulesChanged(rulesOf(p, players), rules).length < rulesChanged(rulesOf(best, players), rules).length) best = p;
  return best;
}

export const RULES_NAME_MAX = 20;
// A name someone typed for their saved rules: one line, 20 characters
export function cleanRulesName(name) {
  return String(name ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202f\u2060\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, RULES_NAME_MAX);
}
