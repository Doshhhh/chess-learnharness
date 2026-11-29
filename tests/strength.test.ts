/** Play vs engine: how the bot picks moves below Stockfish's own rating floor. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickWeakMove, usesEngineElo, weakDepth } from "../src/play/strength.ts";

/** Deterministic random numbers (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const CANDIDATES = [{ move: "a", win: 60 }, { move: "b", win: 45 }, { move: "c", win: 20 }];
const LEGAL = ["a", "b", "c", "d"];

function shares(elo: number): Record<string, number> {
  const random = seeded(7);
  const counts: Record<string, number> = { a: 0, b: 0, c: 0, d: 0 };
  for (let index = 0; index < 4000; index += 1) counts[pickWeakMove(CANDIDATES, LEGAL, elo, random)]! += 1;
  return Object.fromEntries(Object.entries(counts).map(([move, count]) => [move, count / 4000]));
}

test("Stockfish's own UCI_Elo is used from 1320; search depth grows with rating below it", () => {
  assert.equal(usesEngineElo(1320), true);
  assert.equal(usesEngineElo(1300), false);
  assert.equal(weakDepth(400), 1);
  assert.equal(weakDepth(1200), 6);
  assert.equal(weakDepth(1300), 7);
});

test("lower ratings pick worse moves more often and sometimes any legal move", () => {
  const strong = shares(1300);
  const weak = shares(400);
  assert.ok(strong.a! > 0.95, `1300 plays the best move: ${strong.a}`);
  assert.ok(weak.a! < 0.8, `400 often misses it: ${weak.a}`);
  assert.ok(weak.b! > strong.b!);
  assert.ok(weak.d! > 0.01, "400 sometimes plays a move the engine did not suggest");
  assert.ok(strong.d! < 0.01);
});

test("without candidates the bot still plays a legal move", () => {
  assert.equal(pickWeakMove([], ["e2e4"], 800, () => 0.5), "e2e4");
});
