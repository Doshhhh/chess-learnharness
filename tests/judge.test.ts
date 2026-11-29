/** Play vs engine: move quality, accuracy and rating advice. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MATE_CP, classify, gameAccuracy, keyMoments, moveAccuracy, suggestElo, whiteCp, winChance, winDrop } from "../src/play/judge.ts";

test("win chance follows the Lichess curve and is capped at ±1000 cp", () => {
  assert.equal(winChance(0), 50);
  assert.ok(winChance(1000) > 97 && winChance(1000) < 98);
  assert.equal(winChance(5000), winChance(1000));
  assert.ok(Math.abs(winChance(-300) - 24.88) < 0.05);
});

test("engine scores become White's centipawns; mate counts as MATE_CP", () => {
  assert.equal(whiteCp({ cp: 30, mate: null }, false), -30);
  assert.equal(whiteCp({ cp: 0, mate: 2 }, true), MATE_CP);
  assert.equal(whiteCp({ cp: 0, mate: -1 }, true), -MATE_CP);
  assert.equal(whiteCp({ cp: 0, mate: 0 }, false), MATE_CP, "Black to move and mated");
});

test("moves are classed by the mover's win-chance drop", () => {
  assert.equal(classify(winDrop(0, -100, true), "a2a3", "e2e4"), "inaccuracy");
  assert.equal(classify(winDrop(0, -300, true), "a2a3", "e2e4"), "blunder");
  assert.equal(classify(winDrop(0, 300, false), "a7a6", "e7e5"), "blunder");
  assert.equal(classify(winDrop(0, -120, true), "a2a3", "e2e4"), "mistake");
  assert.equal(classify(winDrop(0, 50, true), "a2a3", "e2e4"), "good");
  assert.equal(classify(30, "e2e4", "e2e4"), "best");
  assert.equal(winDrop(0, 200, true), 0, "a gain is not a drop");
});

test("accuracy: per move and per game", () => {
  assert.ok(moveAccuracy(0) > 99.9);
  assert.ok(Math.abs(moveAccuracy(50) - 8.53) < 0.05);
  assert.equal(moveAccuracy(500), 0);
  assert.equal(gameAccuracy([]), null);
  assert.equal(gameAccuracy([0, 0]), 100);
  assert.ok(gameAccuracy([0, 30])! < 60);
});

test("key moments are the three biggest drops, in game order", () => {
  const moves = [{ ply: 1, drop: 2 }, { ply: 3, drop: 20 }, { ply: 5, drop: 8 }, { ply: 7, drop: 30 }, { ply: 9, drop: 6 }];
  assert.deepEqual(keyMoments(moves), [3, 5, 7]);
  assert.deepEqual(keyMoments([{ ply: 1, drop: 4 }]), []);
});

test("rating advice: up after a win, down after a weak loss, inside 400–2800", () => {
  assert.equal(suggestElo(1200, "win", 80), 1300);
  assert.equal(suggestElo(1200, "loss", 40), 1100);
  assert.equal(suggestElo(1200, "loss", 70), 1200);
  assert.equal(suggestElo(1200, "draw", 90), 1200);
  assert.equal(suggestElo(2800, "win", 90), 2800);
  assert.equal(suggestElo(400, "loss", 10), 400);
});
