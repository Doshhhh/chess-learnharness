/** Play vs engine: the backend operations with a scripted engine and model. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Chess } from "chess.js";
import type { Game } from "../src/play/game.ts";
import { GameError, createStore } from "../src/play/game.ts";
import { createPlayService } from "../src/play/service.ts";
import type { Engine } from "../src/play/uci.ts";

/** Best move = the first legal one; score = scoreFor(position), White's view. */
function fakeEngine(scoreFor: (chess: Chess) => number): Engine {
  return {
    async analyse(fen, { multipv = 1 }) {
      const chess = new Chess(fen);
      const cp = (chess.turn() === "w" ? 1 : -1) * scoreFor(chess);
      return chess.moves({ verbose: true }).slice(0, multipv).map((move) => ({ move: move.lan, cp, mate: null, pv: [move.lan] }));
    },
    async play(fen) {
      return new Chess(fen).moves({ verbose: true })[0]!.lan;
    },
    dispose() {},
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !check(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), "background work finished");
}

function setup() {
  const store = createStore(fs.mkdtempSync(path.join(os.tmpdir(), "chess-service-")));
  const events: string[] = [];
  let ids = 0;
  const queenOut = (chess: Chess): number => (chess.get("h5")?.type === "q" && chess.get("h5")?.color === "w" ? -500 : 0);
  const service = createPlayService({
    store,
    engine: fakeEngine(queenOut),
    emit: (gameId) => events.push(gameId),
    complete: async (system) => (system.includes("JSON") ? JSON.stringify({ summary: "Хорошая борьба.", moments: [] }) : "Ферзь под боем."),
    random: () => 0.5,
    newId: () => `game-${++ids}`,
  });
  return { store, service, events };
}

test("a game: learner move, bot reply, badges, a coached blunder, hint, take back, resign, review", async () => {
  const { store, service, events } = setup();
  let game = (await service.newGame({ color: "white", elo: 1500, lang: "ru" })) as Game;
  assert.equal(game.moves.length, 0);
  assert.ok(game.evals[0]?.best);
  assert.equal(store.current()?.id, game.id);

  game = (await service.move({ gameId: game.id, uci: "e2e4" })) as Game;
  assert.deepEqual(game.moves.map((move) => move.by), ["learner", "bot"]);
  assert.equal(game.moves[0]!.cls, "good");
  assert.ok(game.evals.every((value) => value !== null));
  await assert.rejects(service.move({ gameId: game.id, uci: "e4e6" }), GameError);

  game = (await service.move({ gameId: game.id, uci: "d1h5" })) as Game;
  assert.equal(game.moves[2]!.cls, "blunder");
  assert.deepEqual(game.moves[2]!.comment, { status: "pending" });
  await until(() => store.load(game.id)!.moves[2]!.comment?.status === "ok");
  assert.equal(store.load(game.id)!.moves[2]!.comment!.text, "Ферзь под боем.");
  assert.ok(events.includes(game.id));

  const hint = (await service.hint({ gameId: game.id })) as { game: Game; move: string | null };
  assert.equal(hint.move, hint.game.evals.at(-1)!.best);
  assert.equal(hint.game.hints, 1);

  game = (await service.takeback({ gameId: game.id })) as Game;
  assert.equal(game.moves.length, 2);
  assert.equal(game.takebacks, 1);

  game = (await service.resign({ gameId: game.id })) as Game;
  assert.deepEqual(game.result, { winner: "black", reason: "resign" });
  await assert.rejects(service.takeback({ gameId: game.id }), GameError);

  game = (await service.review({ gameId: game.id })) as Game;
  assert.equal(game.review?.status, "running");
  await until(() => store.load(game.id)!.review?.status === "done");
  const review = store.load(game.id)!.review!;
  assert.equal(review.summary, "Хорошая борьба.");
  assert.equal(typeof review.accuracy?.learner, "number");
  assert.equal(review.suggestion, 1500, "a loss with good accuracy keeps the rating");
});

test("a weak bot playing White moves first; bad input is refused", async () => {
  const { service } = setup();
  const game = (await service.newGame({ color: "black", elo: 400, lang: "en" })) as Game;
  assert.equal(game.moves[0]?.by, "bot");
  assert.equal(game.elo, 400);
  await assert.rejects(service.move({ gameId: game.id, uci: "zz" }), GameError);
  await assert.rejects(service.move({ gameId: "../x", uci: "e7e5" }), GameError);
  await assert.rejects(service.review({ gameId: game.id }), /Finish the game first/);
});
