/** Play vs engine: game rules and the game files. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GameError, addMove, createGame, createStore, isLearnerTurn, takeBack } from "../src/play/game.ts";

const fresh = (color: "white" | "black" = "white") => createGame({ id: "game-1", color, elo: 1200, lang: "ru", now: "2026-11-29T10:00:00.000Z" });

test("moves are validated, recorded in SAN and UCI, and end the game on mate", () => {
  let game = addMove(fresh(), "e2e4", "learner");
  assert.deepEqual(game.moves[0], { san: "e4", uci: "e2e4", by: "learner", fen: game.moves[0]!.fen });
  assert.equal(game.evals.length, 2);
  assert.equal(isLearnerTurn(game), false);
  assert.throws(() => addMove(game, "e2e4", "bot"), GameError);

  game = fresh();
  for (const move of ["f2f3", "e7e5", "g2g4", "d8h4"]) game = addMove(game, move, game.moves.length % 2 === 0 ? "learner" : "bot");
  assert.deepEqual(game.result, { winner: "black", reason: "checkmate" });
  assert.equal(isLearnerTurn(game), false);
});

test("take back removes the learner's last move and the reply to it", () => {
  let game = addMove(addMove(fresh(), "e2e4", "learner"), "e7e5", "bot");
  game = takeBack(game);
  assert.equal(game.moves.length, 0);
  assert.equal(game.evals.length, 1);
  assert.equal(game.takebacks, 1);

  let black = fresh("black");
  for (const [move, by] of [["e2e4", "bot"], ["e7e5", "learner"], ["g1f3", "bot"]] as const) black = addMove(black, move, by);
  black = takeBack(black);
  assert.deepEqual(black.moves.map((move) => move.uci), ["e2e4"]);
  assert.equal(black.evals.length, 2);
  assert.throws(() => takeBack(takeBack(black)), GameError);
});

test("the store keeps games, the current game and settings; bad ids are refused", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chess-play-"));
  const store = createStore(directory);
  assert.equal(store.current(), null);
  const game = addMove(fresh(), "e2e4", "learner");
  store.save(game);
  store.setCurrent(game.id);
  assert.deepEqual(store.current(), game);
  assert.equal(store.load("missing"), null);
  assert.throws(() => store.load("../escape"), GameError);
  assert.deepEqual(store.settings(), { model: null });
  store.saveSettings({ model: { provider: "anthropic", id: "claude-haiku-5-5" } });
  assert.deepEqual(store.settings(), { model: { provider: "anthropic", id: "claude-haiku-5-5" } });
});
