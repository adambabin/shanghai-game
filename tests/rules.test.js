// The rules a host can change, the presets, and how the lobby keeps track of which rule set is in use.
import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
globalThis.localStorage = {
  get length() {
    return data.size;
  },
  key: (i) => [...data.keys()][i] ?? null,
  getItem: (k) => (data.has(k) ? data.get(k) : null),
  setItem: (k, v) => data.set(k, String(v)),
  removeItem: (k) => data.delete(k),
};

const { HostSession } = await import('../js/host.js');
const { PRESETS, RULE_KEYS, DEFAULT_OPTIONS, dealFor, callsOn, cleanRules, cleanRulesName, rulesOf, rulesChanged, nearestPreset } = await import('../js/rules.js');
const { createGame, applyAction, startRound } = await import('../js/engine.js');

const host = () => new HostSession({ name: 'Ann', clientId: 'me', solo: true }); // Ann and 2 computers
const rules = (h) => h.snapshot(0).lobby.rules;

test('the Default preset is the game as it always was', () => {
  const d = rulesOf(PRESETS[0], 4);
  for (const k of RULE_KEYS) assert.equal(d[k], DEFAULT_OPTIONS[k], k);
  assert.equal(PRESETS[0].name, 'Default');
});

test('cards dealt: 11 every round, or 10 then 12; older saves get 11', () => {
  assert.equal(dealFor({}, 0), 11);
  assert.equal(dealFor({ deal: 11 }, 6), 11);
  assert.deepEqual([0, 3, 4, 6].map((r) => dealFor({ deal: '10-12' }, r)), [10, 10, 12, 12]);
  assert.equal(dealFor({}, 9), 13, 'a retired round an old save is still in');
  const g = createGame([{ name: 'A' }, { name: 'B' }], { deal: '10-12' }, () => 0.5);
  assert.equal(g.hands[0].length, 10);
  g.round = 3;
  startRound(g);
  assert.equal(g.hands[1].length, 12);
});

test('with Shanghai calls off nobody can call or declare one, and the discard stays live', () => {
  assert.equal(callsOn({}), true);
  let n = 5000;
  const c = (r, s) => ({ id: n++, r, s });
  const g = createGame([{ name: 'A' }, { name: 'B' }, { name: 'C' }], { shanghaiCalls: false }, () => 0.5);
  g.hands[0] = [c(7, 'S'), c(9, 'D'), c(3, 'H')];
  g.melds = [{ id: 1, type: 'set', owner: 1, rank: 7, cards: [c(7, 'H'), c(7, 'D'), c(7, 'C')] }];
  g.turn = 0;
  g.phase = 'play';
  assert.ok(applyAction(g, 0, { type: 'discard', id: g.hands[0][0].id, declare: true }).ok);
  assert.equal(g.topDead, false, 'the 7 fits a pile but stays live');
  assert.equal(g.lastDiscard.eligible, false);
  const call = applyAction(g, 2, { type: 'shanghai' });
  assert.equal(call.ok, false);
  assert.match(call.error, /off/);
  assert.equal(g.hands[0].length, 2, 'no penalty cards');
});

test('picking a preset sets every rule; Liverpool takes its decks from the head count', () => {
  const h = host();
  assert.deepEqual(rules(h), { id: 'default', key: null, name: 'Default', changed: 0 });
  assert.ok(h.act(0, { type: 'setRules', id: 'liverpool' }).ok);
  const o = h.lobby.options;
  assert.deepEqual([o.decks, o.deal, o.buyLimit, o.buyPenalty, o.shanghaiCalls], [2, '10-12', 3, 1, false]);
  assert.equal(rules(h).name, 'Liverpool');
  h.act(0, { type: 'addBot' });
  assert.equal(h.lobby.options.decks, 2, '4 players');
  h.act(0, { type: 'addBot' });
  assert.equal(h.lobby.options.decks, 3, '5 players');
  assert.equal(rules(h).changed, 0);
  h.act(0, { type: 'removeSeat', seat: 4 });
  assert.equal(h.lobby.options.decks, 2);
  // once the host picks the decks they stay put
  h.act(0, { type: 'setOption', key: 'decks', value: 4 });
  h.act(0, { type: 'addBot' });
  assert.equal(h.lobby.options.decks, 4);
  assert.equal(rules(h).changed, 1);
  h.close();
});

test('changing a rule counts as a change; matching a preset exactly becomes that preset', () => {
  const h = host();
  h.act(0, { type: 'setOption', key: 'buyLimit', value: 4 });
  assert.deepEqual(rules(h), { id: 'default', key: null, name: 'Default', changed: 1 });
  h.act(0, { type: 'setOption', key: 'buyLimit', value: 3 });
  h.act(0, { type: 'setOption', key: 'buyPenalty', value: 1 });
  assert.equal(rules(h).id, 'classic');
  assert.equal(rules(h).changed, 0);
  assert.equal(h.act(0, { type: 'setOption', key: 'decks', value: 9 }).ok, false, 'not a value the lobby offers');
  assert.equal(h.act(1, { type: 'setRules', id: 'liverpool' }).ok, false, 'only the host');
  // computer speed and skill are not rules
  h.act(0, { type: 'setOption', key: 'botLevel', value: 'hard' });
  assert.equal(rules(h).changed, 0);
  h.close();
});

test("the host's saved rules: used, cleaned, and counted from the nearest preset once removed", () => {
  const h = host();
  const mine = { ...rulesOf(PRESETS[1], 3), buyLimit: 4, decks: 99, extra: 'x' };
  assert.ok(h.act(0, { type: 'setRules', key: 'r1', name: "  Grandma's\n rules that go on and on ", rules: mine }).ok);
  assert.equal(rules(h).id, 'saved');
  assert.equal(rules(h).key, 'r1');
  assert.equal(rules(h).name, "Grandma's rules that");
  assert.equal(h.lobby.options.buyLimit, 4);
  assert.equal(h.lobby.options.decks, 3, 'a bad value falls back to the default');
  assert.equal('extra' in h.lobby.options, false);
  assert.equal(h.act(0, { type: 'setRules', name: '', rules: mine }).ok, false);
  h.act(0, { type: 'setOption', key: 'decks', value: 2 });
  h.act(0, { type: 'clearRules' });
  assert.equal(rules(h).name, 'Liverpool');
  assert.equal(rules(h).changed, 1);
  h.act(0, { type: 'start' });
  assert.equal(h.act(0, { type: 'setRules', id: 'default' }).ok, false, 'not once the game has started');
  h.close();
});

test('a game saved before presets resumes on the nearest one', () => {
  data.clear();
  const h = host();
  h.act(0, { type: 'setOption', key: 'buyLimit', value: 4 });
  h.act(0, { type: 'start' });
  h.close();
  const saved = HostSession.savedGames()[0];
  delete saved.lobby.ruleSet;
  delete saved.lobby.options.deal;
  delete saved.lobby.options.shanghaiCalls;
  const again = new HostSession({ name: 'Ann', clientId: 'me', solo: true, restore: saved });
  assert.deepEqual(rules(again), { id: 'default', key: null, name: 'Default', changed: 1 });
  assert.equal(again.lobby.options.deal, 11);
  again.close();
});

test('rule cleanup and names', () => {
  assert.deepEqual(cleanRules({ deal: 12, buyLimit: '3' }), rulesOf(PRESETS[0], 2));
  assert.equal(cleanRulesName('  Our​  rules \n'), 'Our rules');
  assert.equal(nearestPreset({ ...rulesOf(PRESETS[2], 4), twoClubsWild: true }, 4).id, 'classic');
  assert.deepEqual(rulesChanged(rulesOf(PRESETS[0], 4), rulesOf(PRESETS[2], 4)), ['buyLimit', 'buyPenalty']);
});
