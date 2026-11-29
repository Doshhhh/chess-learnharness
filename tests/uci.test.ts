/** Play vs engine: the real Stockfish process over UCI. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Chess } from "chess.js";
import { START_FEN } from "../src/engine.ts";
import { createEngine, parseInfo, spawnNode } from "../src/play/uci.ts";

const ENGINE = fileURLToPath(new URL("../node_modules/stockfish/bin/stockfish-19-lite-single.js", import.meta.url));
const legal = (fen: string): string[] => new Chess(fen).moves({ verbose: true }).map((move) => move.lan);

test("info lines become scored lines; bounds are skipped", () => {
  assert.deepEqual(parseInfo("info depth 12 seldepth 14 multipv 2 score cp -34 nodes 1 nps 1 hashfull 31 time 380 pv c7c5 g1f3"), {
    multipv: 2, move: "c7c5", pv: ["c7c5", "g1f3"], cp: -34, mate: null,
  });
  assert.equal(parseInfo("info depth 5 score mate -2 pv a1a2")!.mate, -2);
  assert.equal(parseInfo("info depth 5 score cp 20 lowerbound pv e2e4"), null);
  assert.equal(parseInfo("info string NNUE enabled"), null);
});

test("the engine analyses, finds a mate in one and plays at a rating", { timeout: 60_000 }, async () => {
  const engine = createEngine(ENGINE);
  try {
    const lines = await engine.analyse(START_FEN, { depth: 8, multipv: 3 });
    assert.equal(lines.length, 3);
    assert.equal(new Set(lines.map((line) => line.move)).size, 3);
    for (const line of lines) assert.ok(legal(START_FEN).includes(line.move));

    const [mate] = await engine.analyse("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", { depth: 8 });
    assert.equal(mate!.mate, 1);
    assert.equal(mate!.move, "a1a8");

    assert.ok(legal(START_FEN).includes(await engine.play(START_FEN, { elo: 1500, movetime: 200 })));
  } finally {
    engine.dispose();
  }
});

test("a crashed engine is restarted for the next request", { timeout: 60_000 }, async () => {
  const children: ChildProcessWithoutNullStreams[] = [];
  const engine = createEngine(ENGINE, (path) => {
    const child = spawnNode(path);
    children.push(child);
    return child;
  });
  try {
    await engine.analyse(START_FEN, { depth: 4 });
    children[0]!.kill();
    await new Promise((resolve) => children[0]!.once("exit", resolve));
    const [line] = await engine.analyse(START_FEN, { depth: 4 });
    assert.ok(legal(START_FEN).includes(line!.move));
    assert.equal(children.length, 2);
  } finally {
    engine.dispose();
  }
});
