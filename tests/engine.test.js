import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSet, buildRun, addCards, fitsAnyMeld, runHi, placements, couldBeSet, couldBeRun, arrangeRun, layoutRun, runPlaces, wildSpots, swapCards } from '../js/melds.js';
import { wildTest } from '../js/cards.js';
import { ROUNDS } from '../js/rules.js';
import { createGame, applyAction, endIfPastLastRound, viewFor, totals, nextRound, buyTimeout, buyAsking, mustDecideOnDiscard, startRound, endRoundNoWinner, buyEligible } from '../js/engine.js';

const isWild = wildTest({ twoClubsWild: false });
let nid = 1000;
const c = (r, s) => ({ id: nid++, r, s });
const J = () => c(0, 'J');

test('sets need 3 cards with at least 2 naturals of one rank', () => {
  assert.ok(buildSet([c(7, 'S'), c(7, 'H'), c(7, 'D')], isWild));
  assert.ok(buildSet([c(7, 'S'), c(7, 'H'), J()], isWild));
  assert.equal(buildSet([c(7, 'S'), J(), J()], isWild), null);
  assert.equal(buildSet([c(7, 'S'), c(8, 'H'), c(7, 'D')], isWild), null);
  assert.equal(buildSet([c(7, 'S'), c(7, 'H')], isWild), null);
});

test('2 of clubs is not wild by default', () => {
  assert.equal(buildSet([c(7, 'S'), c(7, 'H'), c(2, 'C')], isWild), null);
  const wild2 = wildTest({ twoClubsWild: true });
  assert.ok(buildSet([c(7, 'S'), c(7, 'H'), c(2, 'C')], wild2));
});

test('runs: 4+ same suit, wilds fill gaps, aces only high', () => {
  const r = buildRun([c(5, 'H'), c(6, 'H'), c(8, 'H'), J()], isWild);
  assert.equal(r.lo, 5);
  assert.equal(runHi(r), 8);
  assert.equal(r.cards[3].r, 8);
  assert.equal(buildRun([c(1, 'S'), c(2, 'S'), c(3, 'S'), c(4, 'S')], isWild), null, 'ace is not low');
  const high = buildRun([c(11, 'S'), c(12, 'S'), c(13, 'S'), c(1, 'S')], isWild);
  assert.equal(runHi(high), 14);
  assert.equal(buildRun([c(12, 'S'), c(13, 'S'), c(1, 'S'), c(2, 'S')], isWild), null);
  assert.equal(buildRun([c(5, 'H'), c(6, 'D'), c(7, 'H'), c(8, 'H')], isWild), null);
  assert.equal(buildRun([c(5, 'H'), J(), J(), c(9, 'H')], isWild), null);
  assert.equal(buildRun([c(5, 'H'), c(6, 'H'), c(7, 'H')], isWild), null);
  // a spare wild can't sit below the 2
  const low = buildRun([c(2, 'C'), c(3, 'C'), c(4, 'C'), J()], isWild, 'low');
  assert.equal(low.lo, 2);
  assert.equal(runHi(low), 5);
  assert.deepEqual(placements(low, c(1, 'C'), isWild), []);
  assert.deepEqual(placements(low, J(), isWild), [], 'no joker next to a joker');
});

test('jokers stay where you put them; more real cards than jokers; no jokers side by side', () => {
  const front = buildRun([J(), c(8, 'H'), c(9, 'H'), c(10, 'H')], isWild);
  assert.equal(front.lo, 7, 'joker first means the joker is the 7');
  const back = buildRun([c(8, 'H'), c(9, 'H'), c(10, 'H'), J()], isWild);
  assert.equal(back.lo, 8);
  const desc = buildRun([c(10, 'H'), c(9, 'H'), c(8, 'H'), J()], isWild);
  assert.equal(desc.lo, 7, 'high-to-low order works too');
  assert.equal(buildRun([c(5, 'H'), c(6, 'H'), J(), J()], isWild), null, 'needs 3 real cards');
  const spread = buildRun([c(5, 'H'), c(6, 'H'), c(7, 'H'), J(), J()], isWild);
  assert.deepEqual(spread.cards.map((x) => x.r), [0, 5, 6, 7, 0], 'two jokers together are split onto both ends');
  assert.ok(buildRun([J(), c(5, 'H'), c(6, 'H'), c(7, 'H'), J()], isWild), 'jokers apart is fine');
  assert.equal(buildSet([c(7, 'S'), c(7, 'H'), J(), J()], isWild), null, 'set needs more real cards too');
  const set = buildSet([c(7, 'S'), c(7, 'H'), J()], isWild);
  assert.deepEqual(placements(set, J(), isWild), [], "can't add a joker that ties the count");
});

test('adding cards to melds', () => {
  const run = { ...buildRun([c(5, 'H'), c(6, 'H'), c(7, 'H'), c(8, 'H')], isWild), id: 1, owner: 0 };
  const more = addCards(run, [c(10, 'H'), J()], isWild);
  assert.equal(runHi(more), 10);
  assert.equal(addCards(run, [c(10, 'H')], isWild), null);
  assert.equal(addCards(run, [c(9, 'S')], isWild), null);
  const set = { ...buildSet([c(7, 'S'), c(7, 'H'), c(7, 'D')], isWild), id: 2, owner: 0 };
  assert.ok(addCards(set, [c(7, 'C')], isWild));
  assert.ok(fitsAnyMeld(c(4, 'H'), [run, set], isWild));
  assert.ok(fitsAnyMeld(c(7, 'C'), [run, set], isWild));
  assert.ok(!fitsAnyMeld(c(2, 'C'), [run, set], isWild));
});

// Draws from the deck, first letting others buy the discard (nobody does) as the rules require.
function deckDraw(g, seat) {
  if (mustDecideOnDiscard(g)) applyAction(g, seat, { type: 'allowBuy' });
  while (g.buyWindow) buyTimeout(g);
  return applyAction(g, seat, { type: 'drawDeck' });
}

// Builds a game, then overwrites hands and piles so a scenario is predictable.
function rigged(hands, { discard = [c(13, 'C')], deck } = {}) {
  const g = createGame(hands.map((_, i) => ({ name: 'P' + i })), {}, () => 0.5);
  g.hands = hands;
  g.discard = discard;
  g.deck = deck || Array.from({ length: 40 }, (_, i) => c((i % 13) + 1, 'S'));
  g.turn = 0;
  g.phase = 'draw';
  return g;
}

test('round 1 lay down, play on piles, and Shanghai call penalties', () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(4, 'C'), c(12, 'D'), c(3, 'H'), c(5, 'D'), c(6, 'D')];
  const p1 = Array.from({ length: 11 }, (_, i) => c((i % 6) + 2, 'H'));
  const p2 = Array.from({ length: 11 }, (_, i) => c((i % 6) + 2, 'D'));
  const g = rigged([p0, p1, p2]);
  g.options.falseCallPenalty = 2; // the host chose a penalty for wrong calls
  assert.ok(deckDraw(g, 0).ok);
  const lay = applyAction(g, 0, {
    type: 'layDown',
    groups: [
      { type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] },
      { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] },
    ],
  });
  assert.ok(lay.ok, lay.error);
  // discard the 4C, which would fit on the set of 4s: no declaration, so it's a Shanghai
  assert.ok(applyAction(g, 0, { type: 'discard', id: p0[6].id }).ok);
  const before = g.hands[0].length;
  // p0 themselves calling doesn't count
  assert.equal(applyAction(g, 0, { type: 'shanghai' }).result, 'miss');
  assert.equal(g.hands[0].length, before + 2);
  assert.ok(!g.blocked[0], 'no more blocking after a wrong call');
  assert.equal(applyAction(g, 2, { type: 'shanghai' }).result, 'hit');
  assert.equal(g.hands[0].length, before + 2 + 2);
  assert.ok(g.topDead);
  assert.ok(!applyAction(g, 1, { type: 'drawDiscard' }).ok, 'dead card cannot be picked up');
  assert.ok(!applyAction(g, 2, { type: 'buy' }).ok, 'dead card cannot be bought');
  // a second call on the same card was just too late: no penalty, no missed call, and it says who got it
  const hand1 = g.hands[1].length;
  const late = applyAction(g, 1, { type: 'shanghai' });
  assert.equal(late.result, 'late');
  assert.equal(late.why, `${g.players[2].name} already called Shanghai on the 4♣.`);
  assert.equal(g.hands[1].length, hand1);
  // counted for "How everyone played" at the end
  assert.deepEqual([g.stats[0].falseCalls, g.stats[1].falseCalls, g.stats[2].caught], [1, 0, 1]);
  assert.deepEqual([g.stats[0].caughtBy, g.stats[0].shanghaiCards], [1, 2]);
});

test("a lay down or play that would strand your last card is refused before anyone sees it", () => {
  // two sets of 4s and 9s, plus a K that fits nowhere and a 4 that fits the 4s
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(13, 'C')];
  const p1 = [c(2, 'H'), c(3, 'D'), c(6, 'C'), c(7, 'C'), c(8, 'S')];
  const g = rigged([p0, p1], { deck: [c(4, 'C')] });
  deckDraw(g, 0);
  const four = g.hands[0].find((x) => x.r === 4 && x.s === 'C');
  const sets = [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }];
  // laying down the 4C too would leave only the K
  const bad = applyAction(g, 0, { type: 'layDown', groups: [{ ...sets[0], ids: [...sets[0].ids, four.id] }, sets[1]] });
  assert.ok(!bad.ok);
  assert.match(bad.error, /only the K♣/);
  assert.equal(g.melds.length, 0);
  assert.ok(!g.laid[0]);
  assert.equal(g.hands[0].length, 8);
  // leaving 2 is fine, but playing the 4C on the pile then would strand the K
  assert.ok(applyAction(g, 0, { type: 'layDown', groups: sets }).ok);
  const play = applyAction(g, 0, { type: 'addToMeld', meldId: g.melds[0].id, ids: [four.id] });
  assert.match(play.error, /^Not yet\. Playing that/);
  assert.equal(g.melds[0].cards.length, 3);
  assert.equal(g.hands[0].length, 2);
});

test("leaving one card is fine when it goes on one of the new piles", () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(9, 'D')];
  const p1 = [c(2, 'H'), c(3, 'D'), c(6, 'C'), c(7, 'C'), c(8, 'S')];
  const g = rigged([p0, p1], { deck: [c(4, 'C')] });
  deckDraw(g, 0);
  const four = g.hands[0].find((x) => x.r === 4 && x.s === 'C');
  const sets = [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id, four.id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }];
  assert.ok(applyAction(g, 0, { type: 'layDown', groups: sets }).ok);
  assert.ok(applyAction(g, 0, { type: 'addToMeld', meldId: g.melds[1].id, ids: [p0[6].id] }).ok);
  assert.equal(g.phase, 'roundOver');
});

test('declared Shanghai discard is dead, no penalty, live again once covered and uncovered', () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(4, 'C'), c(12, 'D'), c(3, 'H')];
  const p1 = [c(2, 'H'), c(3, 'D'), c(6, 'C'), c(7, 'C'), c(8, 'S')];
  const g = rigged([p0, p1]);
  deckDraw(g, 0);
  applyAction(g, 0, { type: 'layDown', groups: [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }] });
  assert.ok(applyAction(g, 0, { type: 'discard', id: p0[6].id, declare: true }).ok);
  assert.ok(g.topDead);
  assert.equal(g.stats[0].ownShanghais, 1);
  // calling it after the discarder declared it isn't a missed call
  const late = applyAction(g, 1, { type: 'shanghai' });
  assert.equal(late.result, 'late');
  assert.equal(late.why, `${g.players[0].name} already declared the 4♣ dead.`);
  assert.equal(g.stats[1].falseCalls, 0);
  assert.ok(!applyAction(g, 1, { type: 'drawDiscard' }).ok);
  deckDraw(g, 1);
  applyAction(g, 1, { type: 'discard', id: p1[0].id });
  assert.ok(!g.topDead);
  // p0 takes the covering card; the formerly dead 4C is now on top and live
  assert.ok(applyAction(g, 0, { type: 'drawDiscard' }).ok);
  assert.ok(!g.topDead);
  assert.equal(g.discard[g.discard.length - 1].id, p0[6].id);
});

test('cannot discard your last card; undo takes plays back; going out on two piles ends the round', () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(4, 'C')];
  const p1 = [c(1, 'H'), c(13, 'D'), c(5, 'C'), c(0, 'J')];
  const g = rigged([p0, p1], { deck: [c(9, 'D')] });
  deckDraw(g, 0);
  assert.ok(applyAction(g, 0, { type: 'layDown', groups: [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }] }).ok);
  assert.equal(g.hands[0].length, 2);
  const four = g.hands[0].find((x) => x.r === 4);
  const nine = g.hands[0].find((x) => x.r === 9);
  assert.ok(applyAction(g, 0, { type: 'addToMeld', meldId: g.melds[0].id, ids: [four.id] }).ok);
  const d = applyAction(g, 0, { type: 'discard', id: nine.id });
  assert.ok(!d.ok);
  assert.match(d.error, /go out on a discard/);
  // undo puts the 4 back
  assert.ok(applyAction(g, 0, { type: 'undo' }).ok);
  assert.equal(g.hands[0].length, 2);
  assert.equal(g.melds[0].cards.length, 3);
  assert.ok(applyAction(g, 0, { type: 'undo' }).ok);
  assert.equal(g.melds.length, 0);
  assert.ok(!g.laid[0]);
  assert.equal(g.hands[0].length, 8);
  // redo it properly and go out across both piles
  applyAction(g, 0, { type: 'layDown', groups: [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }] });
  applyAction(g, 0, { type: 'addToMeld', meldId: g.melds[0].id, ids: [four.id] });
  assert.ok(applyAction(g, 0, { type: 'addToMeld', meldId: g.melds[1].id, ids: [nine.id] }).ok);
  assert.equal(g.phase, 'roundOver');
  assert.equal(g.stats[0].wentOut, 1);
  assert.deepEqual(g.scores[1], [20 + 10 + 5 + 50]);
  assert.equal(g.scores[0][0], 0);
  assert.ok(nextRound(g).ok);
  assert.equal(g.round, 1);
  assert.deepEqual(totals(g), [0, 85]);
});

test('allowing buying by mistake: the current player can still take the card until someone gets it', () => {
  const hands = [0, 1, 2, 3].map(() => Array.from({ length: 11 }, (_, i) => c((i % 13) + 1, 'D')));
  const top = c(7, 'S');
  const g = rigged(hands, { discard: [c(4, 'C'), top] });
  g.turn = 1;
  assert.ok(applyAction(g, 1, { type: 'allowBuy' }).ok);
  // seat 0 says Buy, but seats 2 and 3 are ahead of it, so the card hasn't gone yet
  assert.ok(applyAction(g, 0, { type: 'buyAnswer', buy: true }).ok);
  assert.ok(g.buyWindow);
  assert.ok(applyAction(g, 1, { type: 'drawDiscard' }).ok, 'takes it after all');
  assert.equal(g.buyWindow, null, 'nobody buys it');
  assert.equal(g.hands[1].at(-1).id, top.id);
  assert.equal(g.hands[0].length, 11);
  assert.equal(g.buysUsed[0], 0);
  assert.ok(!applyAction(g, 2, { type: 'buyAnswer', buy: true }).ok, 'a late answer finds nothing to buy');
  // undoing past the take puts the card back with the choice offered afresh
  assert.ok(applyAction(g, 1, { type: 'undo' }).ok);
  assert.equal(g.phase, 'draw');
  assert.ok(mustDecideOnDiscard(g));

  // once someone has got it, there's nothing to take back
  assert.ok(applyAction(g, 1, { type: 'allowBuy' }).ok);
  assert.ok(applyAction(g, 2, { type: 'buyAnswer', buy: true }).ok, 'first in line: the card goes at once');
  assert.ok(g.hands[2].some((x) => x.id === top.id));
  assert.notEqual(g.discard.at(-1).id, top.id);
});

test('everyone is asked to buy at once; the soonest in turn order wins; card + 2 extra; exposed card is offered again', () => {
  const hands = [0, 1, 2, 3].map(() => Array.from({ length: 11 }, (_, i) => c((i % 13) + 1, 'D')));
  const under = c(4, 'C');
  const g = rigged(hands, { discard: [under, c(7, 'S')] });
  g.turn = 1;
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: true }).ok, 'an early answer is kept…');
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: null }).ok, '…until taken back');
  assert.ok(applyAction(g, 1, { type: 'allowBuy' }).ok);
  assert.deepEqual(g.buyWindow.order, [2, 3, 0], 'clockwise from the player after the current one');
  assert.ok(!applyAction(g, 1, { type: 'drawDeck' }).ok, 'current player waits for buyers');
  assert.ok(!applyAction(g, 1, { type: 'buyAnswer', buy: true }).ok, "the current player can't buy");
  // seat 0 says Buy first, but seats 2 and 3 come before it
  assert.ok(applyAction(g, 0, { type: 'buyAnswer', buy: true }).ok);
  assert.ok(g.buyWindow, 'waits for the players ahead');
  assert.ok(applyAction(g, 0, { type: 'buyAnswer', buy: false }).ok, 'an answer can change while the card is still there');
  assert.equal(viewFor(g, 0).buyWindow.mine, false);
  assert.ok(applyAction(g, 0, { type: 'buyAnswer', buy: null }).ok, '…or be taken back');
  assert.equal(viewFor(g, 0).buyWindow.mine, undefined);
  assert.ok(applyAction(g, 0, { type: 'buyAnswer', buy: true }).ok);
  assert.equal(viewFor(g, 0).buyWindow.mine, true);
  assert.equal(viewFor(g, 2).buyWindow.mine, undefined, "others' answers stay hidden");
  assert.ok(applyAction(g, 2, { type: 'buyAnswer', buy: false }).ok);
  assert.ok(g.buyWindow);
  buyTimeout(g); // seat 3 doesn't answer: counts as No
  assert.equal(g.buyWindow, null);
  assert.equal(g.hands[0].length, 14, 'card + 2 extra');
  assert.equal(g.buysUsed[0], 1);
  assert.deepEqual([g.stats[0].buys, g.stats[0].buyExtra], [1, 2]);
  // the 4C underneath is exposed and offered again: take it, or allow buying again
  assert.equal(g.discard[g.discard.length - 1].id, under.id);
  assert.ok(mustDecideOnDiscard(g));
  // a Buy sent for the 7S that crossed with the buy doesn't count for the 4C now on top
  const late = applyAction(g, 3, { type: 'buyAnswer', buy: true, card: -999 });
  assert.ok(!late.ok, 'an answer for a card that already went is refused');
  assert.ok(!g.earlyBuy || g.earlyBuy.answers[3] === undefined);
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: true, card: under.id }).ok, 'an answer naming the card on top counts');
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: null }).ok);
  assert.ok(!applyAction(g, 1, { type: 'drawDeck' }).ok);
  assert.ok(applyAction(g, 1, { type: 'drawDiscard' }).ok, 'current player can take the exposed card');

  // nobody buys: current player can still take the discard
  applyAction(g, 1, { type: 'discard', id: g.hands[1][0].id });
  g.buysUsed[3] = 2;
  applyAction(g, 2, { type: 'allowBuy' });
  assert.deepEqual(g.buyWindow.order, [0], 'seat 3 is out of buys and seat 1 discarded it');
  applyAction(g, 0, { type: 'buyAnswer', buy: false });
  assert.equal(g.buyWindow, null);
  assert.ok(applyAction(g, 2, { type: 'drawDiscard' }).ok);
});

test('a bought-out dead card underneath comes back to life', () => {
  const hands = [0, 1, 2].map(() => Array.from({ length: 5 }, (_, i) => c(i + 2, 'H')));
  const g = rigged(hands, { discard: [c(9, 'C'), c(10, 'C')] });
  g.turn = 1;
  g.topDead = false;
  applyAction(g, 1, { type: 'allowBuy' });
  applyAction(g, 2, { type: 'buyAnswer', buy: true });
  assert.ok(!g.topDead);
  assert.ok(applyAction(g, 1, { type: 'drawDiscard' }).ok);
});

test('rounds start with everyone looking at their cards until all are ready', () => {
  const g = createGame([{ name: 'a' }, { name: 'b' }, { name: 'bot', bot: true }]);
  assert.equal(g.phase, 'ready');
  assert.ok(!applyAction(g, g.turn, { type: 'drawDeck' }).ok);
  applyAction(g, 0, { type: 'ready' });
  assert.equal(g.phase, 'ready');
  applyAction(g, 1, { type: 'ready' });
  assert.equal(g.phase, 'draw', 'computers are always ready');
});

test('Shanghai counts on anyone, laid down or not; a self-Shanghai that is not one stays live', () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(8, 'S'), c(12, 'D')];
  const p1 = [c(4, 'C'), c(3, 'D'), c(6, 'C'), c(7, 'C'), c(13, 'S')];
  const p2 = [c(2, 'H'), c(3, 'H'), c(6, 'S'), c(7, 'S'), c(10, 'S')];
  const g = rigged([p0, p1, p2]);
  deckDraw(g, 0);
  applyAction(g, 0, { type: 'layDown', groups: [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }] });
  applyAction(g, 0, { type: 'discard', id: p0[6].id });
  // p1 (not laid down) discards the 4C, which fits on p0's 4s
  deckDraw(g, 1);
  applyAction(g, 1, { type: 'discard', id: p1[0].id });
  assert.equal(applyAction(g, 2, { type: 'shanghai' }).result, 'hit');
  assert.equal(g.hands[1].length, 5 + 2);
  // p2 says Shanghai on the 2H, which fits nowhere: no penalty, card stays live
  deckDraw(g, 2);
  applyAction(g, 2, { type: 'discard', id: p2[0].id, declare: true });
  assert.ok(!g.topDead);
  assert.equal(g.log[g.log.length - 1].kind, 'notshanghai');
  assert.equal(g.stats[2].ownShanghais, 0, "saying Shanghai on a card that isn't one doesn't count");
  assert.ok(applyAction(g, 0, { type: 'drawDiscard' }).ok);
});

test('a discard that could swap out a joker is a Shanghai', () => {
  const run = { id: 1, owner: 0, type: 'run', suit: 'S', lo: 7, cards: [c(7, 'S'), c(8, 'S'), J(), c(10, 'S')] };
  assert.ok(fitsAnyMeld(c(9, 'S'), [run], isWild));
  assert.ok(!fitsAnyMeld(c(9, 'H'), [run], isWild));
});

test('swapping a natural card for a wild in a run, which then must be played', () => {
  const p0 = [c(5, 'H'), c(6, 'H'), c(0, 'J'), c(8, 'H'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(7, 'H'), c(3, 'D'), c(12, 'S')];
  const p1 = [c(2, 'H'), c(3, 'C'), c(6, 'C'), c(7, 'C')];
  const g = rigged([p0, p1]);
  g.round = 1; // 1 set + 1 run
  deckDraw(g, 0);
  assert.ok(!applyAction(g, 0, { type: 'swapWild', meldId: 1, id: p0[7].id }).ok);
  assert.ok(applyAction(g, 0, { type: 'layDown', groups: [{ type: 'run', ids: [p0[0].id, p0[1].id, p0[2].id, p0[3].id] }, { type: 'set', ids: [p0[4].id, p0[5].id, p0[6].id] }] }).ok);
  const run = g.melds.find((m) => m.type === 'run');
  assert.ok(!applyAction(g, 0, { type: 'swapWild', meldId: run.id, id: p0[8].id }).ok, '3D does not replace the joker');
  assert.ok(applyAction(g, 0, { type: 'swapWild', meldId: run.id, id: p0[7].id }).ok);
  assert.deepEqual(run.cards.map((x) => x.r), [5, 6, 7, 8]);
  assert.ok(g.hands[0].some((x) => x.r === 0));
  const d = applyAction(g, 0, { type: 'discard', id: p0[9].id });
  assert.ok(!d.ok);
  assert.match(d.error, /wild card you swapped/);
  // undo puts it back
  assert.ok(applyAction(g, 0, { type: 'undo' }).ok);
  assert.equal(run.cards[2].r, 0);
  assert.ok(applyAction(g, 0, { type: 'swapWild', meldId: run.id, id: p0[7].id }).ok);
  const joker = g.hands[0].find((x) => x.r === 0);
  assert.ok(applyAction(g, 0, { type: 'addToMeld', meldId: run.id, ids: [joker.id] }).ok);
  assert.ok(applyAction(g, 0, { type: 'discard', id: p0[9].id }).ok);
  assert.equal(g.stats[0].jokerSwaps, 1, 'a swap that was undone does not count');
});

test('several cards at once: the ones standing in for a joker swap in, the rest go on the ends', () => {
  // 8C J 10C on the table; 9C and JC take the joker's place and go on the high end in one go
  const run = { id: 1, owner: 0, type: 'run', suit: 'C', lo: 8, cards: [c(8, 'C'), J(), c(10, 'C')] };
  const res = swapCards(run, [c(11, 'C'), c(9, 'C')], isWild);
  assert.deepEqual(res.meld.cards.map((x) => x.r), [8, 9, 10, 11]);
  assert.equal(res.wilds.length, 1);
  assert.equal(res.added.length, 1);
  assert.equal(swapCards(run, [c(11, 'C'), c(12, 'C')], isWild), null, 'nothing swaps: an ordinary add');
  // the end of a run: 6C 7C 8C J plus 9C 10C
  const end = { id: 3, owner: 0, type: 'run', suit: 'C', lo: 6, cards: [c(6, 'C'), c(7, 'C'), c(8, 'C'), J()] };
  assert.deepEqual(swapCards(end, [c(9, 'C'), c(10, 'C')], isWild).meld.cards.map((x) => x.r), [6, 7, 8, 9, 10]);
  assert.equal(swapCards(run, [c(9, 'C'), c(13, 'C')], isWild), null, 'the KC still has a gap');
  // two jokers, both taken
  const two = { id: 2, owner: 0, type: 'run', suit: 'C', lo: 8, cards: [c(8, 'C'), J(), c(10, 'C'), J(), c(12, 'C')] };
  const both = swapCards(two, [c(9, 'C'), c(11, 'C')], isWild);
  assert.deepEqual(both.meld.cards.map((x) => x.r), [8, 9, 10, 11, 12]);
  assert.equal(both.wilds.length, 2);
});

test('swapping several cards into a run in one move, and undoing it', () => {
  const p0 = [c(8, 'C'), c(0, 'J'), c(10, 'C'), c(5, 'S'), c(5, 'H'), c(5, 'D'), c(9, 'C'), c(11, 'C'), c(0, 'J'), c(3, 'D'), c(12, 'S')];
  const p1 = [c(2, 'H'), c(3, 'C'), c(6, 'C'), c(7, 'C')];
  const g = rigged([p0, p1]);
  g.round = 1; // 1 set + 1 run
  deckDraw(g, 0);
  // lays down 8C J 10C JC
  assert.ok(applyAction(g, 0, { type: 'layDown', groups: [{ type: 'run', ids: [p0[0].id, p0[1].id, p0[2].id, p0[7].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }] }).ok);
  const run = g.melds.find((m) => m.type === 'run');
  assert.deepEqual(run.cards.map((x) => x.r), [8, 0, 10, 11]);
  const before = g.hands[0].length;
  // 9C swaps for the joker and the other joker goes on an end
  assert.ok(applyAction(g, 0, { type: 'swapWild', meldId: run.id, ids: [p0[6].id, p0[8].id], wildEnd: 'high' }).ok);
  assert.deepEqual(run.cards.map((x) => x.r), [8, 9, 10, 11, 0]);
  assert.equal(g.hands[0].length, before - 1, 'two cards out, the joker in');
  assert.equal(g.stats[0].jokerSwaps, 1);
  assert.match(g.log[g.log.length - 1].text, /played 9♣ Joker on .*run and took the Joker/);
  const d = applyAction(g, 0, { type: 'discard', id: p0[10].id });
  assert.match(d.error, /wild card you swapped/);
  assert.ok(applyAction(g, 0, { type: 'undo' }).ok);
  assert.deepEqual(run.cards.map((x) => x.r), [8, 0, 10, 11]);
  assert.equal(g.hands[0].length, before);
  assert.equal(g.mustPlay.length, 0);
  assert.equal(g.stats[0].jokerSwaps, 0);
});

test('staging partial groups', () => {
  assert.ok(couldBeSet([c(7, 'S'), c(7, 'H')], isWild));
  assert.ok(!couldBeSet([c(7, 'S'), c(8, 'S')], isWild));
  assert.ok(couldBeRun([c(7, 'S'), c(9, 'S')], isWild));
  assert.ok(!couldBeRun([c(7, 'S'), c(9, 'H')], isWild));
  assert.ok(!couldBeRun([c(7, 'S'), c(7, 'S')], isWild));
  assert.ok(couldBeSet([c(7, 'S'), J()], isWild) && couldBeRun([c(7, 'S'), J()], isWild), 'a joker and one card could be either');
  // J in front of 8, 9; then add a 10: joker stays in front
  const joker = J();
  const order = arrangeRun([joker, c(8, 'H'), c(9, 'H')], [c(10, 'H')], isWild);
  assert.deepEqual(order.map((x) => x.r), [0, 8, 9, 10]);
  assert.equal(buildRun(order, isWild).lo, 7);
  // adding a lower card slots it in before
  assert.deepEqual(arrangeRun([c(8, 'H'), c(9, 'H')], [c(6, 'H'), J()], isWild).map((x) => x.r), [6, 8, 9, 0]);
});

test('staged runs: jokers place themselves, and can move to the spots that work', () => {
  const ranks = (cards) => cards.map((x) => x.r);
  const spotsOf = (cards) => {
    const laid = layoutRun(cards, isWild);
    return wildSpots(laid, runPlaces(laid, isWild), laid.findIndex(isWild), isWild);
  };
  // a joker fills the gap, even before the run is long enough
  assert.deepEqual(ranks(layoutRun([c(8, 'H'), J(), c(5, 'H'), c(6, 'H')], isWild)), [5, 6, 0, 8]);
  assert.deepEqual(ranks(layoutRun([J(), c(9, 'H'), c(7, 'H')], isWild)), [7, 0, 9]);
  // no gap: it goes on the high end, or the low end past an ace
  assert.deepEqual(ranks(layoutRun([J(), c(6, 'H'), c(5, 'H'), c(7, 'H'), c(8, 'H')], isWild)), [5, 6, 7, 8, 0]);
  assert.deepEqual(ranks(layoutRun([J(), c(1, 'H'), c(13, 'H'), c(12, 'H')], isWild)), [0, 12, 13, 1]);
  // a run that can't work yet still lays out, joker in the lowest gap
  const broken = layoutRun([c(3, 'H'), c(5, 'H'), c(6, 'H'), c(8, 'H'), J(), c(9, 'H')], isWild);
  assert.deepEqual(ranks(broken), [3, 0, 5, 6, 8, 9]);
  assert.deepEqual(runPlaces(broken, isWild), [3, 4, 5, 6, 8, 9]);
  // where the joker can go: only spots that keep a run working, else any gap or end
  assert.deepEqual(spotsOf([c(5, 'H'), c(6, 'H'), c(8, 'H'), J()]), [7]);
  assert.deepEqual(spotsOf([c(5, 'H'), c(6, 'H'), c(7, 'H'), c(8, 'H'), J()]), [4, 9]);
  assert.deepEqual(spotsOf([c(12, 'H'), c(13, 'H'), c(1, 'H'), J()]), [11]);
  assert.deepEqual(spotsOf([c(3, 'H'), c(5, 'H'), c(6, 'H'), c(8, 'H'), J(), c(9, 'H')]), [2, 4, 7, 10]);
  // a run laid down in the order shown keeps the joker where it was put
  const low = [J(), c(5, 'H'), c(6, 'H'), c(7, 'H'), c(8, 'H')];
  assert.equal(buildRun(low, isWild).lo, 4);
});

test('view hides other hands', () => {
  const g = createGame([{ name: 'a' }, { name: 'b' }]);
  const v = viewFor(g, 0);
  assert.equal(v.hand.length, 11);
  assert.equal(v.players[1].cards, 11);
  assert.ok(!JSON.stringify(v).includes('"deck"'));
  assert.equal(v.stats, null, 'the stats only show once the game is over');
  g.phase = 'gameOver';
  assert.equal(viewFor(g, 1).stats[0].buys, 0);
});

test('undo puts a picked-up discard back so you can choose again', () => {
  const p0 = [c(4, 'S'), c(5, 'H'), c(9, 'D')];
  const p1 = [c(1, 'H'), c(13, 'D'), c(5, 'C')];
  const g = rigged([p0, p1], { deck: [c(9, 'C'), c(10, 'C')] });
  const top = g.discard[g.discard.length - 1];
  assert.ok(viewFor(g, 0).mustDecide);
  assert.ok(applyAction(g, 0, { type: 'drawDiscard' }).ok);
  assert.ok(viewFor(g, 0).canUndo);
  assert.ok(applyAction(g, 0, { type: 'undo' }).ok);
  assert.equal(g.phase, 'draw');
  assert.equal(g.hands[0].length, 3);
  assert.equal(g.discard[g.discard.length - 1].id, top.id);
  // back to the choice: no deck draw until others get the chance to buy
  assert.ok(viewFor(g, 0).mustDecide);
  assert.ok(!applyAction(g, 0, { type: 'drawDeck' }).ok);
  deckDraw(g, 0);
  assert.equal(g.phase, 'play');
  assert.equal(g.hands[0].length, 4);
});

test('the host can pick how many decks: 3 by default, 2 to 6, two jokers each', () => {
  const total = (g) => g.deck.length + g.discard.length + g.hands.reduce((n, h) => n + h.length, 0);
  const jokers = (g) => [...g.deck, ...g.discard, ...g.hands.flat()].filter((c) => c.r === 0).length;
  const players = [{ name: 'A' }, { name: 'B' }];
  const g3 = createGame(players, {}, () => 0.5);
  assert.equal(total(g3), 3 * 54);
  assert.equal(jokers(g3), 6);
  const g5 = createGame(players, { decks: 5 }, () => 0.5);
  assert.equal(total(g5), 5 * 54);
  assert.equal(jokers(g5), 10);
  // out-of-range values are clamped, and every card id is unique
  assert.equal(total(createGame(players, { decks: 1 }, () => 0.5)), 2 * 54);
  assert.equal(total(createGame(players, { decks: 2 }, () => 0.5)), 2 * 54);
  const g9 = createGame(players, { decks: 9 }, () => 0.5);
  assert.equal(total(g9), 6 * 54);
  const ids = [...g9.deck, ...g9.discard, ...g9.hands.flat()].map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('a wrong Shanghai call costs nothing by default, or what the host chose', () => {
  const players = [{ name: 'A' }, { name: 'B' }];
  const g = createGame(players, {}, () => 0.5);
  g.phase = 'draw';
  const before = g.hands[1].length;
  assert.equal(applyAction(g, 1, { type: 'shanghai' }).result, 'miss');
  assert.equal(g.hands[1].length, before);
  assert.equal(g.log[g.log.length - 1].text, "B called Shanghai, but there wasn't one.");
  const h = createGame(players, { falseCallPenalty: 1 }, () => 0.5);
  h.phase = 'draw';
  assert.equal(applyAction(h, 1, { type: 'shanghai' }).result, 'miss');
  assert.equal(h.hands[1].length, before + 1);
  assert.equal(h.log[h.log.length - 1].text, "B called Shanghai, but there wasn't one. B picks up 1 card.");
});

test('a Shanghai call that misses says why', () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(4, 'C'), c(12, 'D'), c(3, 'H'), c(5, 'D'), c(6, 'D')];
  const p1 = Array.from({ length: 11 }, (_, i) => c((i % 6) + 2, 'H'));
  const p2 = Array.from({ length: 11 }, (_, i) => c((i % 6) + 2, 'D'));
  const g = rigged([p0, p1, p2]);
  assert.ok(deckDraw(g, 0).ok);
  applyAction(g, 0, { type: 'layDown', groups: [{ type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] }, { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] }] });
  // the QD fits nowhere
  applyAction(g, 0, { type: 'discard', id: p0[7].id });
  assert.equal(applyAction(g, 1, { type: 'shanghai' }).why, "The Q♦ doesn't fit on any pile.");
  assert.equal(applyAction(g, 0, { type: 'shanghai' }).why, "You can't call Shanghai on your own discard.");
  assert.equal(g.log[g.log.length - 1].why, "You can't call Shanghai on your own discard.");

  // p1 lets others buy, p2 buys the QD, and the card underneath is uncovered: not a fresh discard
  assert.ok(applyAction(g, 1, { type: 'allowBuy' }).ok);
  assert.equal(buyAsking(g), 2);
  assert.ok(applyAction(g, 2, { type: 'buyAnswer', buy: true }).ok, 'first in line: settled at once');
  assert.equal(g.buyWindow, null);
  const r = applyAction(g, 1, { type: 'shanghai' });
  assert.equal(r.result, 'miss');
  assert.match(r.why, /^The .+ was uncovered by a buy, not just discarded\.$/);
});

test('laying down at the wrong time or with the wrong groups says what is wrong', () => {
  const p0 = [c(4, 'S'), c(4, 'H'), c(4, 'D'), c(9, 'S'), c(9, 'H'), c(9, 'C'), c(4, 'C'), c(12, 'D'), c(3, 'H'), c(5, 'D'), c(6, 'D')];
  const p1 = Array.from({ length: 11 }, (_, i) => c((i % 6) + 2, 'H'));
  const g = rigged([p0, p1]);
  const set1 = { type: 'set', ids: [p0[0].id, p0[1].id, p0[2].id] };
  const set2 = { type: 'set', ids: [p0[3].id, p0[4].id, p0[5].id] };
  assert.equal(applyAction(g, 1, { type: 'layDown', groups: [set1, set2] }).error, 'You can only lay down on your turn.');
  assert.equal(applyAction(g, 0, { type: 'layDown', groups: [set1, set2] }).error, 'Draw a card first, then lay down.');
  assert.ok(deckDraw(g, 0).ok);
  assert.equal(applyAction(g, 0, { type: 'layDown', groups: [set1] }).error, 'This round you need exactly 2 Sets.');
  const bad = { type: 'set', ids: [p0[3].id, p0[4].id, p0[7].id] };
  assert.match(applyAction(g, 0, { type: 'layDown', groups: [set1, bad] }).error, /^That isn't a valid set/);
  assert.ok(applyAction(g, 0, { type: 'layDown', groups: [set1, set2] }).ok);
});

// The last round, ended with everyone holding nothing, so the totals are just the earlier scores given here
function finalRound(players, earlier) {
  const g = createGame(players, {}, () => 0.3);
  g.round = ROUNDS.length - 2;
  startRound(g);
  g.scores = earlier.map((t) => [t]);
  g.hands = g.hands.map(() => []);
  endRoundNoWinner(g);
  return g;
}

test('lowest total wins the game; any tie for it goes to a tiebreaker the host deals', () => {
  const people = [{ name: 'Adam' }, { name: 'Rebecca' }, { name: 'Lou', bot: true }];
  const clear = finalRound(people, [30, 40, 50]);
  assert.equal(clear.phase, 'gameOver');
  assert.deepEqual(clear.winners, [0]);

  const tie = finalRound(people, [34, 34, 50]);
  assert.equal(tie.phase, 'tieVote');
  assert.deepEqual(tie.tiebreak.seats, [0, 1]);
  assert.equal(applyAction(tie, 0, { type: 'tieVote', choice: 'share' }).ok, false, 'no sharing any more');
  assert.ok(nextRound(tie).ok);
  assert.equal(tie.phase, 'ready');
  assert.ok(tie.tiebreak.playing);

  // computers tied with each other play it off too
  const bots = finalRound([{ name: 'Adam' }, { name: 'Lou', bot: true }, { name: 'Shark', bot: true }], [60, 20, 20]);
  assert.equal(bots.phase, 'tieVote');
  assert.deepEqual(bots.tiebreak.seats, [1, 2]);
  assert.ok(nextRound(bots).ok);
  assert.equal(bots.phase, 'draw', 'computers are ready at once');
  assert.equal(bots.hands[0].length, 0, 'Adam sits out');
});

test('a tiebreaker deals the last round again to just the tied players', () => {
  const g = finalRound([{ name: 'Adam' }, { name: 'Rebecca' }, { name: 'Lou', bot: true }, { name: 'Shark', bot: true }], [34, 50, 34, 60]);
  assert.deepEqual(g.tiebreak.seats, [0, 2], 'Adam and the computer Lou are tied');
  nextRound(g);
  assert.equal(g.round, 6, 'still round 7, the same contract');
  assert.equal(g.hands[0].length, 11);
  assert.equal(g.phase, 'ready');
  assert.equal(g.hands[1].length, 0, 'Rebecca sits out');
  assert.equal(g.hands[3].length, 0, 'Shark sits out');
  assert.ok(g.hands[0].length > 0 && g.hands[2].length > 0);
  assert.equal(viewFor(g, 1).players[1].out, true);
  applyAction(g, 0, { type: 'ready' });
  assert.equal(g.phase, 'draw');
  assert.ok([0, 2].includes(g.turn), 'the turn only goes to players in the tiebreaker');
  assert.equal(applyAction(g, 1, { type: 'shanghai' }).ok, false, 'sitting out means no Shanghai calls either');
  assert.ok(buyEligible(g).every((i) => i === 0 || i === 2));
  // scores stay as they were; the tiebreaker has its own
  g.hands[0] = [c(5, 'H')];
  g.hands[2] = [c(13, 'S'), c(12, 'S')];
  endRoundNoWinner(g);
  assert.equal(g.phase, 'gameOver');
  assert.deepEqual(g.winners, [0], 'lowest in the tiebreaker wins');
  assert.deepEqual(g.tiebreak.points, [5, null, 20, null]);
  assert.deepEqual(totals(g), [34, 50, 34, 60]);
});

test('the game is 7 rounds: round 7 is 3 runs and ends the game', () => {
  assert.equal(ROUNDS.length, 7);
  const g = finalRound([{ name: 'Adam' }, { name: 'Rebecca' }], [30, 40]);
  assert.equal(g.round, 6);
  assert.equal(g.phase, 'gameOver');
  assert.equal(nextRound(g).ok, false);
});

test('a game saved when there were 11 rounds ends after the round it is in', () => {
  const people = [{ name: 'Adam' }, { name: 'Rebecca' }, { name: 'Lou', bot: true }];
  // in round 9 (1 set + 3 runs): it can still be played, then it's over
  const g = createGame(people, {}, () => 0.3);
  g.round = 7;
  startRound(g);
  assert.equal(g.hands[0].length, 11);
  g.scores = [[10], [20], [30]];
  g.hands = g.hands.map(() => []);
  endRoundNoWinner(g);
  assert.equal(g.phase, 'gameOver');
  assert.deepEqual(g.winners, [0]);

  // between rounds 8 and 9: straight to the final scores, a tie going to the vote as usual
  const between = createGame(people, {}, () => 0.3);
  between.round = 7;
  between.phase = 'roundOver';
  between.scores = [[20], [20], [30]];
  assert.ok(endIfPastLastRound(between));
  assert.equal(between.phase, 'tieVote');
  assert.deepEqual(between.tiebreak.seats, [0, 1]);
  nextRound(between);
  assert.equal(between.phase, 'ready', 'the tiebreaker replays the round it was in');
  assert.equal(between.round, 7);

  // nextRound does the same for a host that taps Deal
  const deal = createGame(people, {}, () => 0.3);
  deal.round = 6;
  deal.phase = 'roundOver';
  deal.scores = [[5], [20], [30]];
  assert.ok(nextRound(deal).ok);
  assert.equal(deal.phase, 'gameOver');

  // an earlier round between rounds is left alone
  const early = createGame(people, {}, () => 0.3);
  early.round = 3;
  early.phase = 'roundOver';
  assert.equal(endIfPastLastRound(early), false);
  assert.equal(early.phase, 'roundOver');
});

test('a tiebreaker that ties again plays another, just the ones still tied', () => {
  const g = finalRound([{ name: 'Adam' }, { name: 'Rebecca' }, { name: 'Lou', bot: true }], [34, 34, 34]);
  nextRound(g);
  g.hands = [[c(5, 'H')], [c(5, 'S')], [c(9, 'S')]];
  endRoundNoWinner(g);
  assert.equal(g.phase, 'tieVote');
  assert.deepEqual(g.tiebreak.seats, [0, 1]);
  assert.deepEqual(g.tiebreak.points, [5, 5, 9]);
  assert.equal(g.tiebreak.count, 2);
  nextRound(g);
  assert.equal(g.hands[2].length, 0, 'Lou is out of it now');
  g.hands = [[c(3, 'H')], [c(8, 'S')], []];
  endRoundNoWinner(g);
  assert.equal(g.phase, 'gameOver');
  assert.deepEqual(g.winners, [0]);
});

test('others can say Buy or No before the current player chooses; counted on Allow buy, dropped on Take it', () => {
  const hands = [0, 1, 2, 3].map(() => Array.from({ length: 11 }, (_, i) => c((i % 13) + 1, 'D')));
  const g = rigged(hands, { discard: [c(4, 'C'), c(7, 'S')] });
  g.turn = 1;
  assert.ok(!applyAction(g, 1, { type: 'buyAnswer', buy: true }).ok, "the current player can't answer");
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: true }).ok);
  assert.equal(viewFor(g, 3).earlyBuy.mine, true);
  assert.equal(viewFor(g, 2).earlyBuy.mine, undefined, "others' answers stay hidden");
  assert.equal(viewFor(g, 1).earlyBuy, null);
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: null }).ok, 'take it back');
  assert.equal(viewFor(g, 3).earlyBuy.mine, undefined);
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: true }).ok);
  assert.ok(applyAction(g, 0, { type: 'buyAnswer', buy: true }).ok);
  // Take it: the early answers are dropped, nobody pays
  assert.ok(applyAction(g, 1, { type: 'drawDiscard' }).ok);
  assert.equal(g.earlyBuy, null);
  assert.deepEqual(g.buysUsed, [0, 0, 0, 0]);
  // next discard: seat 3 says Buy early, seat 2 (ahead) says No early, so Allow buy settles it at once
  applyAction(g, 1, { type: 'discard', id: g.hands[1][0].id });
  g.turn = 1; g.phase = 'draw';
  assert.ok(applyAction(g, 3, { type: 'buyAnswer', buy: true }).ok);
  assert.ok(applyAction(g, 2, { type: 'buyAnswer', buy: false }).ok);
  assert.ok(applyAction(g, 1, { type: 'allowBuy' }).ok);
  assert.equal(g.buyWindow, null);
  assert.equal(g.buysUsed[3], 1);
  // everyone said No early: Allow buy ends at once and the current player draws
  g.turn = 1; g.phase = 'draw'; g.buyOffered = false; g.topDead = false; g.lastDiscard = null;
  for (const s of [2, 3, 0]) assert.ok(applyAction(g, s, { type: 'buyAnswer', buy: false }).ok);
  assert.ok(applyAction(g, 1, { type: 'allowBuy' }).ok);
  assert.equal(g.buyWindow, null);
  assert.ok(applyAction(g, 1, { type: 'drawDeck' }).ok);
});
