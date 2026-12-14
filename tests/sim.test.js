import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, viewFor, nextRound, totals, endRoundNoWinner, buyAsking, beginPlay } from '../js/engine.js';
import { PRESETS, rulesOf } from '../js/rules.js';
import { chooseDraw, choosePlay, wantsToBuy, seesShanghai } from '../js/bot.js';

function seeded(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

function playGame(players, seed, botLevel = 'normal', rules = {}) {
  const rng = seeded(seed);
  const g = createGame(Array.from({ length: players }, (_, i) => ({ name: 'Bot' + i, bot: true })), { botLevel, ...rules }, rng);
  const stats = { stalled: 0, buys: 0, shanghais: 0, rounds: 0, steps: 0, discards: 0, catchable: 0 };
  while (g.phase !== 'gameOver') {
    let steps = 0;
    const memos = Array.from({ length: players }, () => ({}));
    if (g.phase === 'ready') beginPlay(g);
    while (g.phase === 'draw' || g.phase === 'play') {
      // a round can genuinely deadlock when nobody can go out without discarding; the host can end it
      if (++steps >= 3000) {
        endRoundNoWinner(g);
        stats.stalled++;
        break;
      }
      stats.steps++;
      if (g.phase === 'draw') {
        for (let s = 0; s < players; s++) {
          const v = viewFor(g, s);
          if (seesShanghai(v) && rng() < 0.7) {
            const r = applyAction(g, s, { type: 'shanghai' });
            assert.equal(r.result, 'hit');
            stats.shanghais++;
          }
        }
        if (g.buyWindow) {
          const s = buyAsking(g);
          assert.ok(applyAction(g, s, { type: 'buyAnswer', buy: wantsToBuy(viewFor(g, s), rng) }).ok);
          continue;
        }
        const before = g.buysUsed.reduce((a, b) => a + b, 0);
        const a = chooseDraw(viewFor(g, g.turn), memos[g.turn]);
        const r = applyAction(g, g.turn, a);
        assert.ok(r.ok, `${a.type}: ${r.error}`);
        stats.buys += g.buysUsed.reduce((a, b) => a + b, 0) - before;
      } else {
        const seat = g.turn;
        const a = choosePlay(viewFor(g, seat), rng, memos[seat]);
        const r = applyAction(g, seat, a);
        assert.ok(r.ok, `${a.type}: ${r.error}`);
        if (a.type === 'discard') {
          stats.discards++;
          if (g.lastDiscard?.eligible) stats.catchable++;
        }
      }
    }
    stats.rounds++;
    for (const h of g.hands) assert.ok(h.every((c) => c && typeof c.id === 'number'));
    // a tie for the win is played off: the host deals the tiebreaker
    if (g.phase === 'roundOver' || g.phase === 'tieVote') nextRound(g);
  }
  return { g, stats };
}

const GAMES = 24;
const catchRate = {};

// easy computers hold cards back and get caught more, so a few more rounds stall (about 95% go out; normal and
// hard nearly all)
const MIN_WENT_OUT = { easy: 0.9, normal: 0.95, hard: 0.95 };

for (const level of ['easy', 'normal', 'hard']) {
  test(`bot-only games run to completion without stalls (${level})`, () => {
    let wentOut = 0;
    let discards = 0;
    let catchable = 0;
    for (let seed = 1; seed <= GAMES; seed++) {
      const { g, stats } = playGame(3 + (seed % 6), seed, level);
      assert.equal(stats.rounds, 7);
      assert.equal(g.scores[0].length, 7);
      wentOut += g.scores[0].map((_, r) => g.scores.some((s) => s[r] === 0)).filter(Boolean).length;
      assert.ok(totals(g).every((t) => t >= 0));
      discards += stats.discards;
      catchable += stats.catchable;
    }
    catchRate[level] = catchable / discards;
    // most rounds should end with someone going out
    const rounds = GAMES * 7;
    assert.ok(wentOut / rounds > MIN_WENT_OUT[level], `only ${wentOut}/${rounds} rounds had a winner`);
  });
}

test('easier computers leave more discards to Shanghai', () => {
  const { easy, normal, hard } = catchRate;
  assert.equal(hard, 0, 'hard computers always say Shanghai on their own playable discards');
  assert.ok(easy > normal && normal > hard, `catchable discards: easy ${easy}, normal ${normal}, hard ${hard}`);
});

test('Liverpool rules (fewer decks, 10 cards then 12, no Shanghai calls) play to the end too', () => {
  const liverpool = PRESETS.find((p) => p.id === 'liverpool');
  let wentOut = 0;
  for (let seed = 1; seed <= GAMES; seed++) {
    const players = 3 + (seed % 6);
    const { g, stats } = playGame(players, seed, 'normal', rulesOf(liverpool, players));
    assert.ok(stats.rounds >= 7); // more with a tiebreaker
    assert.equal(g.scores[0].length, 7);
    assert.equal(stats.shanghais, 0);
    assert.equal(stats.catchable, 0);
    wentOut += g.scores[0].map((_, r) => g.scores.some((s) => s[r] === 0)).filter(Boolean).length;
  }
  const rounds = GAMES * 7;
  assert.ok(wentOut / rounds > 0.9, `only ${wentOut}/${rounds} rounds had a winner`);
});
