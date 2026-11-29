# Play vs Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Chess" page in the LearnHarness sidebar where the learner plays Stockfish at a rating from 400 to 2800, gets a badge for every move, a coach comment on mistakes and blunders, and a review after the game.

**Architecture:** The plugin backend owns the game: chess.js validates moves, a Stockfish WASM child process (UCI) evaluates every position at depth 12 and plays the bot moves, and `ctx.inference` writes coach texts. Games are JSON files in the plugin data directory. The frontend page talks to the backend through `ctx.call("play.*")` and refreshes on the `play-changed` notification.

**Tech Stack:** TypeScript, chess.js 1.4, npm `stockfish` 19.0.1 (lite single-threaded WASM build), esbuild, `node --test`.

## Global Constraints

- Rating range 400–2800, step 100, default 1200. Stockfish `UCI_Elo` accepts 1320–3190 only.
- Analysis depth 12 for every position; bot think time 400 ms at ratings ≥ 1320.
- Move classes by drop of the mover's win chance (0–100): inaccuracy ≥ 5, mistake ≥ 10, blunder ≥ 15; "best" = the engine's top move.
- Win chance = `50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)`, cp capped at ±1000. Move accuracy = `103.1668 * exp(-0.04354 * drop) - 3.1669`, clamped 0–100.
- Stockfish is GPL-3.0: ship only `stockfish-19-lite-single.{js,wasm}` with its `Copying.txt` in `dist/engine/`, run it as a separate process; plugin code stays MIT.
- Spawn the engine with `process.execPath` and `ELECTRON_RUN_AS_NODE=1` (the LearnHarness server already runs that way).
- Interface strings in Russian and English through `T` in `src/view/text.ts`; coach texts in the language passed by the page.
- Game ids match `^[a-z0-9-]{1,64}$` (they become file names).
- Commands: `npm test`, `npm run typecheck`, `npm run build`. Run from `chess-learnharness/`.

## File Map

| File | Status | Responsibility |
| --- | --- | --- |
| `src/play/protocol.ts` | create | Constants shared by backend and page |
| `src/play/judge.ts` | create | Win chance, classes, accuracy, key moments, rating advice |
| `src/play/strength.ts` | create | Bot move choice below 1320 |
| `src/play/uci.ts` | create | Stockfish process over UCI |
| `src/play/game.ts` | create | Game state, rules, JSON store |
| `src/play/coach.ts` | create | Model prompts and parsing |
| `src/play/service.ts` | create | Backend operations |
| `src/view/play.ts` | create | The page and the settings body |
| `src/backend.ts` | modify | Wire the service to `ctx.handle` |
| `src/main.ts` | modify | Register view, sidebar action, settings |
| `src/view/text.ts` | modify | Strings, `LANG` |
| `src/styles.css` | modify | Page styles |
| `scripts/build.mjs` | modify | Copy the engine into `dist/engine/` |
| `tests/*.test.ts` | create/modify | Tests per unit |
| `README.md`, `THIRD-PARTY.md`, `manifest.json`, `package.json` | modify | Docs, license, version 0.2.0, dependency |

---

### Task 1: Judge (win chance, classes, accuracy)

**Files:**
- Create: `src/play/judge.ts`
- Test: `tests/judge.test.ts`

**Interfaces:**
- Produces: `MoveClass`, `MATE_CP`, `ELO_MIN`, `ELO_MAX`, `winChance(cp)`, `whiteCp(score, whiteToMove)`, `winDrop(beforeCp, afterCp, moverWhite)`, `classify(drop, played, best)`, `moveAccuracy(drop)`, `gameAccuracy(drops)`, `keyMoments(moves, count?)`, `suggestElo(elo, outcome, accuracy)`.

- [ ] **Step 1: Write the failing test** — `tests/judge.test.ts`

```ts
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
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/judge.test.ts`
Expected: FAIL, `Cannot find module '.../src/play/judge.ts'`.

- [ ] **Step 3: Implement** — `src/play/judge.ts`

```ts
/** Move quality, accuracy and rating advice from engine evaluations (pure). */

export type MoveClass = "best" | "good" | "inaccuracy" | "mistake" | "blunder";

/** Centipawns that stand for a forced mate. */
export const MATE_CP = 10_000;
export const ELO_MIN = 400;
export const ELO_MAX = 2800;

/** Win chance 0–100 for the side these centipawns belong to (Lichess formula, capped at ±1000 cp). */
export function winChance(cp: number): number {
  const capped = Math.max(-1000, Math.min(1000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * capped)) - 1);
}

/** An engine score (from the side to move) as centipawns from White's point of view. */
export function whiteCp(score: { readonly cp: number; readonly mate: number | null }, whiteToMove: boolean): number {
  const cp = score.mate !== null ? (Math.sign(score.mate) || -1) * MATE_CP : score.cp;
  return whiteToMove ? cp : -cp;
}

/** How much the mover's win chance fell between two White-POV evals (never negative). */
export function winDrop(beforeCp: number, afterCp: number, moverWhite: boolean): number {
  const sign = moverWhite ? 1 : -1;
  return Math.max(0, winChance(sign * beforeCp) - winChance(sign * afterCp));
}

export function classify(drop: number, played: string, best: string | null): MoveClass {
  if (best !== null && played === best) return "best";
  if (drop >= 15) return "blunder";
  if (drop >= 10) return "mistake";
  if (drop >= 5) return "inaccuracy";
  return "good";
}

export function moveAccuracy(drop: number): number {
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));
}

// ponytail: Lichess also weights moves by position volatility; add it if game scores feel off.
/** Mean of the arithmetic and harmonic means of move accuracies, one decimal. */
export function gameAccuracy(drops: readonly number[]): number | null {
  if (drops.length === 0) return null;
  const values = drops.map(moveAccuracy);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const harmonic = values.length / values.reduce((sum, value) => sum + 1 / Math.max(value, 1), 0);
  return Math.round(((mean + harmonic) / 2) * 10) / 10;
}

/** Plies of the biggest drops (at least an inaccuracy), in game order. */
export function keyMoments(moves: readonly { readonly ply: number; readonly drop: number }[], count = 3): number[] {
  return moves
    .filter((move) => move.drop >= 5)
    .sort((a, b) => b.drop - a.drop)
    .slice(0, count)
    .map((move) => move.ply)
    .sort((a, b) => a - b);
}

export function suggestElo(elo: number, outcome: "win" | "loss" | "draw", accuracy: number | null): number {
  const step = outcome === "win" ? 100 : outcome === "loss" && (accuracy ?? 0) < 60 ? -100 : 0;
  return Math.max(ELO_MIN, Math.min(ELO_MAX, elo + step));
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/judge.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add src/play/judge.ts tests/judge.test.ts
git commit -m "Play: move classes, accuracy and rating advice"
```

---

### Task 2: Bot strength below 1320

**Files:**
- Create: `src/play/strength.ts`
- Test: `tests/strength.test.ts`

**Interfaces:**
- Consumes: `ELO_MIN` from `src/play/judge.ts`.
- Produces: `ENGINE_ELO_MIN = 1320`, `Candidate { move: string; win: number }`, `usesEngineElo(elo): boolean`, `weakDepth(elo): number`, `pickWeakMove(candidates, legal, elo, random): string`.

- [ ] **Step 1: Write the failing test** — `tests/strength.test.ts`

```ts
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
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/strength.test.ts`
Expected: FAIL, cannot find `src/play/strength.ts`.

- [ ] **Step 3: Implement** — `src/play/strength.ts`

```ts
/** How the bot picks a move below Stockfish's own rating floor (pure). */
import { ELO_MIN } from "./judge.ts";

/** The lowest UCI_Elo Stockfish accepts. */
export const ENGINE_ELO_MIN = 1320;

export interface Candidate {
  readonly move: string;
  /** Win chance 0–100 for the side to move after this move. */
  readonly win: number;
}

export function usesEngineElo(elo: number): boolean {
  return elo >= ENGINE_ELO_MIN;
}

/** Search depth for the MultiPV candidates: 1 at 400, 7 at 1300. */
export function weakDepth(elo: number): number {
  return Math.max(1, Math.min(8, 1 + Math.round((elo - ELO_MIN) / 150)));
}

/** Pick among engine candidates by a softmax that flattens as the rating drops,
 * with a small chance of any legal move (15% at 400, almost none near 1320). */
export function pickWeakMove(candidates: readonly Candidate[], legal: readonly string[], elo: number, random: () => number): string {
  const gap = Math.max(0, ENGINE_ELO_MIN - elo);
  if (legal.length > 0 && (candidates.length === 0 || random() < gap / 6000)) return legal[Math.floor(random() * legal.length)]!;
  if (candidates.length === 0) throw new Error("No move to play.");
  const best = Math.max(...candidates.map((candidate) => candidate.win));
  const temperature = 2 + gap / 60;
  const weights = candidates.map((candidate) => Math.exp(-(best - candidate.win) / temperature));
  let roll = random() * weights.reduce((sum, weight) => sum + weight, 0);
  for (const [index, weight] of weights.entries()) {
    roll -= weight;
    if (roll <= 0) return candidates[index]!.move;
  }
  return candidates[candidates.length - 1]!.move;
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/strength.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/play/strength.ts tests/strength.test.ts
git commit -m "Play: human-like bot moves below 1320"
```

---

### Task 3: Stockfish over UCI

**Files:**
- Create: `src/play/uci.ts`
- Modify: `package.json` (dependency)
- Test: `tests/uci.test.ts`

**Interfaces:**
- Produces: `EngineLine { move; cp; mate: number | null; pv }` (scores from the side to move), `Engine { analyse(fen, { depth, multipv? }): Promise<EngineLine[]>; play(fen, { elo, movetime }): Promise<string>; dispose(): void }`, `SpawnEngine`, `spawnNode`, `parseInfo(line)`, `createEngine(enginePath, spawnEngine?)`.

- [ ] **Step 1: Add the dependency**

Run: `npm install stockfish@19.0.1 --save-exact`
Expected: `package.json` `dependencies` gains `"stockfish": "19.0.1"`; `node_modules/stockfish/bin/stockfish-19-lite-single.js` exists.

- [ ] **Step 2: Write the failing test** — `tests/uci.test.ts`

```ts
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
```

- [ ] **Step 3: Run to see it fail**

Run: `node --test tests/uci.test.ts`
Expected: FAIL, cannot find `src/play/uci.ts`.

- [ ] **Step 4: Implement** — `src/play/uci.ts`

```ts
/** Stockfish over UCI in a child process: one request at a time, restarted after a crash.
 * Stockfish (GPL-3.0) stays a separate program; this module only talks to it. */
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

export interface EngineLine {
  /** First move of the line, UCI. */
  readonly move: string;
  /** Score from the side to move; 0 when `mate` is set. */
  readonly cp: number;
  /** Moves to mate from the side to move (negative: getting mated), or null. */
  readonly mate: number | null;
  readonly pv: readonly string[];
}

export interface Engine {
  /** Best lines for the side to move, best first; empty when there is no legal move. */
  analyse(fen: string, options: { depth: number; multipv?: number }): Promise<EngineLine[]>;
  /** A move (UCI) at a limited strength; Stockfish accepts UCI_Elo 1320–3190. */
  play(fen: string, options: { elo: number; movetime: number }): Promise<string>;
  dispose(): void;
}

export type SpawnEngine = (enginePath: string) => ChildProcessWithoutNullStreams;

const TIMEOUT_MS = 30_000;

/** Run the engine file with the same Node (Electron runs as Node with ELECTRON_RUN_AS_NODE). */
export const spawnNode: SpawnEngine = (enginePath) =>
  spawn(process.execPath, [enginePath], { stdio: "pipe", windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });

export function parseInfo(line: string): (EngineLine & { multipv: number }) | null {
  if (!line.startsWith("info ") || / (lowerbound|upperbound)/.test(line)) return null;
  const score = / score (cp|mate) (-?\d+)/.exec(line);
  const pv = / pv (.+)$/.exec(line);
  if (!score || !pv) return null;
  const moves = pv[1]!.trim().split(/\s+/);
  const value = Number(score[2]);
  return {
    multipv: Number(/ multipv (\d+)/.exec(line)?.[1] ?? "1"),
    move: moves[0]!,
    pv: moves,
    cp: score[1] === "cp" ? value : 0,
    mate: score[1] === "mate" ? value : null,
  };
}

export function createEngine(enginePath: string, spawnEngine: SpawnEngine = spawnNode): Engine {
  let child: ChildProcessWithoutNullStreams | null = null;
  let ready: Promise<void> | null = null;
  let onLine: ((line: string) => void) | null = null;
  let onExit: (() => void) | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;

  const kill = (): void => {
    const proc = child;
    child = null;
    ready = null;
    proc?.kill();
  };

  /** Send commands and collect output lines until `done` matches one. */
  function exchange(commands: readonly string[], done: (line: string) => boolean): Promise<string[]> {
    const proc = child;
    if (!proc) return Promise.reject(new Error("The chess engine is not running."));
    return new Promise((resolve, reject) => {
      const lines: string[] = [];
      const finish = (): void => {
        clearTimeout(timer);
        onLine = null;
        onExit = null;
      };
      const timer = setTimeout(() => {
        finish();
        kill();
        reject(new Error("The chess engine took too long."));
      }, TIMEOUT_MS);
      onLine = (line) => {
        lines.push(line);
        if (!done(line)) return;
        finish();
        resolve(lines);
      };
      onExit = () => {
        finish();
        reject(new Error("The chess engine stopped."));
      };
      proc.stdin.write(`${commands.join("\n")}\n`);
    });
  }

  function start(): Promise<void> {
    const proc = spawnEngine(enginePath);
    child = proc;
    let buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      if (child !== proc) return;
      buffer += chunk;
      for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) onLine?.(line);
      }
    });
    proc.stdin.on("error", () => {});
    const gone = (): void => {
      if (child !== proc) return;
      child = null;
      ready = null;
      onExit?.();
    };
    proc.on("error", gone);
    proc.on("exit", gone);
    return exchange(["uci", "isready"], (line) => line === "readyok").then(() => undefined);
  }

  async function run(commands: readonly string[]): Promise<string[]> {
    for (let attempt = 0; ; attempt += 1) {
      if (disposed) throw new Error("The chess engine was shut down.");
      try {
        ready ??= start();
        await ready;
        return await exchange(commands, (line) => line.startsWith("bestmove"));
      } catch (error) {
        kill();
        if (attempt >= 1) throw error;
      }
    }
  }

  const enqueue = (commands: readonly string[]): Promise<string[]> => {
    const job = queue.then(() => run(commands));
    queue = job.catch(() => undefined);
    return job;
  };

  return {
    async analyse(fen, { depth, multipv = 1 }) {
      const lines = await enqueue([
        "setoption name UCI_LimitStrength value false",
        `setoption name MultiPV value ${multipv}`,
        `position fen ${fen}`,
        `go depth ${depth}`,
      ]);
      const best = new Map<number, EngineLine>();
      for (const line of lines) {
        const info = parseInfo(line);
        if (!info) continue;
        const { multipv: index, ...rest } = info;
        best.set(index, rest);
      }
      return [...best.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
    },
    async play(fen, { elo, movetime }) {
      const lines = await enqueue([
        "setoption name MultiPV value 1",
        "setoption name UCI_LimitStrength value true",
        `setoption name UCI_Elo value ${Math.max(1320, Math.min(3190, Math.round(elo)))}`,
        `position fen ${fen}`,
        `go movetime ${movetime}`,
      ]);
      const move = /^bestmove (\S+)/.exec(lines.at(-1) ?? "")?.[1];
      if (!move || move === "(none)") throw new Error("The chess engine found no move.");
      return move;
    },
    dispose() {
      disposed = true;
      kill();
    },
  };
}
```

- [ ] **Step 5: Run to see it pass**

Run: `node --test tests/uci.test.ts`
Expected: PASS, 3 tests (the engine tests take a few seconds).

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/play/uci.ts tests/uci.test.ts
git commit -m "Play: Stockfish process over UCI"
```

---

### Task 4: Game state and store

**Files:**
- Create: `src/play/protocol.ts`, `src/play/game.ts`
- Test: `tests/game.test.ts`

**Interfaces:**
- Consumes: `START_FEN` from `src/engine.ts`; `MoveClass` from `src/play/judge.ts`.
- Produces (`protocol.ts`): `PLAY_EVENT = "play-changed"`, `NO_MODEL = "no-model"`.
- Produces (`game.ts`): types `Side`, `Eval { cp; best: string | null; pv }`, `Comment { status: "pending" | "ok" | "error"; text? }`, `MoveRecord { san; uci; by: "learner" | "bot"; fen; cls?; drop?; comment? }`, `GameResult { winner: Side | null; reason }`, `Review`, `Game`, `Settings { model: { provider; id } | null }`, `GameStore`; class `GameError`; functions `createGame`, `replay`, `isLearnerTurn`, `addMove`, `takeBack`, `updateMove`, `createStore`.

- [ ] **Step 1: Write the failing test** — `tests/game.test.ts`

```ts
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
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/game.test.ts`
Expected: FAIL, cannot find `src/play/game.ts`.

- [ ] **Step 3: Implement** — `src/play/protocol.ts`

```ts
/** Names shared by the play backend and the play page. */
export const PLAY_EVENT = "play-changed";
/** Error text when no model is available for coach comments. */
export const NO_MODEL = "no-model";
```

- [ ] **Step 4: Implement** — `src/play/game.ts`

```ts
/** A game against the engine: its state, the rules applied to it, and its files. */
import fs from "node:fs";
import path from "node:path";
import { Chess } from "chess.js";
import { START_FEN } from "../engine.ts";
import type { MoveClass } from "./judge.ts";

export type Side = "white" | "black";

/** Engine view of one position: White-POV centipawns and the best move (UCI) for the side to move. */
export interface Eval {
  readonly cp: number;
  readonly best: string | null;
  readonly pv: readonly string[];
}

export interface Comment {
  readonly status: "pending" | "ok" | "error";
  readonly text?: string;
}

export interface MoveRecord {
  readonly san: string;
  readonly uci: string;
  readonly by: "learner" | "bot";
  /** Position after the move. */
  readonly fen: string;
  readonly cls?: MoveClass;
  readonly drop?: number;
  readonly comment?: Comment;
}

export interface GameResult {
  readonly winner: Side | null;
  readonly reason: "checkmate" | "stalemate" | "draw" | "resign";
}

export interface Review {
  readonly status: "running" | "done";
  readonly accuracy?: { readonly learner: number | null; readonly bot: number | null };
  readonly moments?: readonly { readonly ply: number; readonly text?: string }[];
  readonly summary?: string;
  readonly suggestion?: number;
  readonly error?: string;
}

export interface Game {
  readonly id: string;
  readonly createdAt: string;
  /** The learner's side. */
  readonly color: Side;
  readonly elo: number;
  readonly lang: string;
  readonly startFen: string;
  /** moves[i] is ply i + 1. */
  readonly moves: readonly MoveRecord[];
  /** evals[i] is the position after i plies; null until analysed. */
  readonly evals: readonly (Eval | null)[];
  readonly hints: number;
  readonly takebacks: number;
  readonly result: GameResult | null;
  readonly review: Review | null;
}

export interface Settings {
  readonly model: { readonly provider: string; readonly id: string } | null;
}

export class GameError extends Error {}

export function createGame(input: { id: string; color: Side; elo: number; lang: string; now: string }): Game {
  return {
    id: input.id,
    createdAt: input.now,
    color: input.color,
    elo: input.elo,
    lang: input.lang,
    startFen: START_FEN,
    moves: [],
    evals: [null],
    hints: 0,
    takebacks: 0,
    result: null,
    review: null,
  };
}

export function replay(game: Game): Chess {
  const chess = new Chess(game.startFen);
  for (const move of game.moves) chess.move(move.san);
  return chess;
}

export function isLearnerTurn(game: Game): boolean {
  return game.result === null && replay(game).turn() === (game.color === "white" ? "w" : "b");
}

function outcome(chess: Chess): GameResult | null {
  if (chess.isCheckmate()) return { winner: chess.turn() === "w" ? "black" : "white", reason: "checkmate" };
  if (chess.isStalemate()) return { winner: null, reason: "stalemate" };
  if (chess.isDraw()) return { winner: null, reason: "draw" };
  return null;
}

/** Play a UCI move for the side to move; throws GameError when it is illegal. */
export function addMove(game: Game, uci: string, by: "learner" | "bot"): Game {
  const chess = replay(game);
  let played;
  try {
    played = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? "q" });
  } catch {
    throw new GameError(`The move ${uci} is not legal here.`);
  }
  return {
    ...game,
    moves: [...game.moves, { san: played.san, uci: played.lan, by, fen: chess.fen() }],
    evals: [...game.evals, null],
    result: outcome(chess),
  };
}

/** Remove the learner's last move together with the bot reply that followed it. */
export function takeBack(game: Game): Game {
  let index = game.moves.length - 1;
  while (index >= 0 && game.moves[index]!.by !== "learner") index -= 1;
  if (index < 0) throw new GameError("There is no move of yours to take back.");
  return { ...game, moves: game.moves.slice(0, index), evals: game.evals.slice(0, index + 1), takebacks: game.takebacks + 1, result: null };
}

export function updateMove(game: Game, index: number, patch: Partial<MoveRecord>): Game {
  return { ...game, moves: game.moves.map((move, at) => (at === index ? { ...move, ...patch } : move)) };
}

export interface GameStore {
  load(id: string): Game | null;
  save(game: Game): void;
  current(): Game | null;
  setCurrent(id: string): void;
  settings(): Settings;
  saveSettings(settings: Settings): void;
}

const ID = /^[a-z0-9-]{1,64}$/;

/** Games as dataDirectory/games/<id>.json, the current game in current.json, settings in settings.json. */
export function createStore(directory: string): GameStore {
  const games = path.join(directory, "games");
  const safeId = (id: string): string => {
    if (!ID.test(id)) throw new GameError("Unknown game.");
    return id;
  };
  const read = (file: string): unknown => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };
  const write = (file: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value));
    fs.renameSync(temporary, file);
  };
  const load = (id: string): Game | null => read(path.join(games, `${safeId(id)}.json`)) as Game | null;
  return {
    load,
    save: (game) => write(path.join(games, `${safeId(game.id)}.json`), game),
    current() {
      const pointer = read(path.join(directory, "current.json")) as { id?: unknown } | null;
      return typeof pointer?.id === "string" && ID.test(pointer.id) ? load(pointer.id) : null;
    },
    setCurrent: (id) => write(path.join(directory, "current.json"), { id: safeId(id) }),
    settings() {
      const model = (read(path.join(directory, "settings.json")) as { model?: { provider?: unknown; id?: unknown } } | null)?.model;
      return { model: typeof model?.provider === "string" && typeof model.id === "string" ? { provider: model.provider, id: model.id } : null };
    },
    saveSettings: (settings) => write(path.join(directory, "settings.json"), settings),
  };
}
```

- [ ] **Step 5: Run to see it pass**

Run: `node --test tests/game.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 6: Commit**

```bash
git add src/play/protocol.ts src/play/game.ts tests/game.test.ts
git commit -m "Play: game state, rules and files"
```

---

### Task 5: Coach prompts

**Files:**
- Create: `src/play/coach.ts`
- Test: `tests/coach.test.ts`

**Interfaces:**
- Consumes: `Side` from `src/play/game.ts`.
- Produces: `Complete = (system: string, user: string) => Promise<string>`, `CommentInput`, `ReviewInput`, `ReviewText { summary; moments: { ply; text }[] }`, `commentMove(complete, input)`, `reviewGame(complete, input)`, `parseReview(text, plies)`.

- [ ] **Step 1: Write the failing test** — `tests/coach.test.ts`

```ts
/** Play vs engine: the coach prompts and the parsing of the model's review. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { commentMove, parseReview, reviewGame } from "../src/play/coach.ts";

test("a mistake comment names the move, the better move and the language", async () => {
  let seen = { system: "", user: "" };
  const text = await commentMove(async (system, user) => {
    seen = { system, user };
    return "  Ферзь под боем.  ";
  }, { lang: "ru-RU", fen: "start", played: "Qh5", cls: "blunder", best: "Nf3", line: ["Nf3", "Nc6"], before: 0.3, after: -4.2 });
  assert.equal(text, "Ферзь под боем.");
  assert.match(seen.system, /Russian/);
  assert.match(seen.system, /blunder/);
  assert.match(seen.user, /Learner played: Qh5/);
  assert.match(seen.user, /best move: Nf3; line: Nf3 Nc6/);
  assert.match(seen.user, /\+0\.3 before, -4\.2 after/);
});

test("the review is read from JSON, even inside a code fence; other text becomes the summary", async () => {
  const fenced = "```json\n{\"summary\": \"Good fight.\", \"moments\": [{\"ply\": 7, \"text\": \"Qh5 lost the queen.\"}, {\"ply\": 99, \"text\": \"x\"}]}\n```";
  assert.deepEqual(parseReview(fenced, [7]), { summary: "Good fight.", moments: [{ ply: 7, text: "Qh5 lost the queen." }] });
  assert.deepEqual(parseReview("Just prose.", [7]), { summary: "Just prose.", moments: [] });

  let user = "";
  const review = await reviewGame(async (_system, prompt) => {
    user = prompt;
    return "{\"summary\": \"S\", \"moments\": []}";
  }, { lang: "en", learner: "white", result: "loss by checkmate", accuracy: 61.5, moves: ["1. e4", "e5", "2. Qh5 (blunder)"], moments: [{ ply: 3, label: "2. Qh5", best: "Nf3", drop: 22 }] });
  assert.equal(review.summary, "S");
  assert.match(user, /Learner played white\. Result: loss by checkmate\. Learner accuracy: 61\.5%/);
  assert.match(user, /- ply 3: 2\. Qh5, best was Nf3, win chance dropped by 22%/);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/coach.test.ts`
Expected: FAIL, cannot find `src/play/coach.ts`.

- [ ] **Step 3: Implement** — `src/play/coach.ts`

```ts
/** Short coaching texts from the model: one comment per mistake, and the game review. */
import type { Side } from "./game.ts";

/** One model call: system prompt and user text in, answer text out. */
export type Complete = (system: string, user: string) => Promise<string>;

export interface CommentInput {
  readonly lang: string;
  /** Position before the learner's move. */
  readonly fen: string;
  readonly played: string;
  readonly cls: "mistake" | "blunder";
  readonly best: string;
  readonly line: readonly string[];
  /** Evaluation for the learner, in pawns. */
  readonly before: number;
  readonly after: number;
}

export interface ReviewInput {
  readonly lang: string;
  readonly learner: Side;
  readonly result: string;
  readonly accuracy: number | null;
  /** "1. e4", "e5", "2. Qh5 (blunder)" … */
  readonly moves: readonly string[];
  readonly moments: readonly { readonly ply: number; readonly label: string; readonly best: string; readonly drop: number }[];
}

export interface ReviewText {
  readonly summary: string;
  readonly moments: { ply: number; text: string }[];
}

const language = (lang: string): string => (lang.toLowerCase().startsWith("ru") ? "Russian" : "English");

const pawns = (value: number): string =>
  Math.abs(value) >= 90 ? (value > 0 ? "winning (mate)" : "losing (mate)") : `${value > 0 ? "+" : ""}${value.toFixed(1)}`;

export async function commentMove(complete: Complete, input: CommentInput): Promise<string> {
  const system =
    `You are a friendly chess coach. In ${language(input.lang)}, explain in one or two short sentences why the learner's move was a ${input.cls} ` +
    "and what the better move does. Use SAN for moves. No greetings, no lines longer than three moves.";
  const user = [
    `Position before the move (FEN): ${input.fen}`,
    `Learner played: ${input.played} (${input.cls})`,
    `Engine's best move: ${input.best}; line: ${input.line.join(" ")}`,
    `Evaluation for the learner: ${pawns(input.before)} before, ${pawns(input.after)} after (pawns).`,
  ].join("\n");
  return (await complete(system, user)).trim();
}

export async function reviewGame(complete: Complete, input: ReviewInput): Promise<ReviewText> {
  const system =
    `You are a friendly chess coach reviewing a learner's game against an engine. Write in ${language(input.lang)}. ` +
    'Reply with JSON only: {"summary": "2-4 sentences: how the game went and the main lesson", ' +
    '"moments": [{"ply": <number>, "text": "1-2 sentences: what went wrong and what to look for next time"}]}. Use SAN for moves.';
  const user = [
    `Learner played ${input.learner}. Result: ${input.result}. Learner accuracy: ${input.accuracy ?? "n/a"}%.`,
    `Moves (classes are for the learner's moves): ${input.moves.join(" ")}`,
    "Key moments:",
    ...input.moments.map((moment) => `- ply ${moment.ply}: ${moment.label}, best was ${moment.best}, win chance dropped by ${moment.drop.toFixed(0)}%`),
  ].join("\n");
  return parseReview(await complete(system, user), input.moments.map((moment) => moment.ply));
}

/** Read {"summary", "moments"} from the answer; anything else becomes the summary. */
export function parseReview(text: string, plies: readonly number[]): ReviewText {
  try {
    const value = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? "") as { summary?: unknown; moments?: unknown };
    const summary = typeof value.summary === "string" ? value.summary.trim() : "";
    const moments = Array.isArray(value.moments)
      ? value.moments.flatMap((entry: { ply?: unknown; text?: unknown }) =>
          typeof entry?.ply === "number" && plies.includes(entry.ply) && typeof entry.text === "string" ? [{ ply: entry.ply, text: entry.text.trim() }] : [])
      : [];
    if (summary) return { summary, moments };
  } catch {
    // Not JSON: fall through to plain text.
  }
  return { summary: text.trim(), moments: [] };
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/coach.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/play/coach.ts tests/coach.test.ts
git commit -m "Play: coach prompts for mistakes and the review"
```

---

### Task 6: Play service and backend wiring

**Files:**
- Create: `src/play/service.ts`
- Modify: `src/backend.ts` (imports at the top; new block before `return () => {` in `activate`)
- Modify: `tests/engine.test.ts` (fake `ctx` of the backend registration test)
- Test: `tests/play-service.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–5.
- Produces: `ANALYSIS_DEPTH = 12`, `BOT_MOVETIME_MS = 400`, `PlayDeps`, `createPlayService(deps)` returning `{ current, newGame, move, hint, takeback, resign, review, retryComment, settings, saveSettings }` (each `(input?: unknown) => Promise<…>`); `PLAY_OPS` mapping op names to service keys. Backend handles: `play.current`, `play.new {color, elo, lang}`, `play.move {gameId, uci}`, `play.hint {gameId}` → `{game, move}`, `play.takeback {gameId}`, `play.resign {gameId}`, `play.review {gameId}`, `play.retryComment {gameId, ply}`, `play.settings`, `play.settings.save {model}`. All game ops return a `Game`.

- [ ] **Step 1: Write the failing test** — `tests/play-service.test.ts`

```ts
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
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/play-service.test.ts`
Expected: FAIL, cannot find `src/play/service.ts`.

- [ ] **Step 3: Implement** — `src/play/service.ts`

```ts
/** The play page's backend: games against the engine, move judging and coaching.
 * Every operation runs one at a time; model calls run outside that lock. */
import { Chess } from "chess.js";
import { commentMove, reviewGame } from "./coach.ts";
import type { Complete } from "./coach.ts";
import { GameError, addMove, createGame, isLearnerTurn, replay, takeBack, updateMove } from "./game.ts";
import type { Comment, Eval, Game, GameStore, Review, Settings, Side } from "./game.ts";
import { ELO_MAX, ELO_MIN, MATE_CP, classify, gameAccuracy, keyMoments, suggestElo, whiteCp, winChance, winDrop } from "./judge.ts";
import { pickWeakMove, usesEngineElo, weakDepth } from "./strength.ts";
import type { Engine } from "./uci.ts";

export const ANALYSIS_DEPTH = 12;
export const BOT_MOVETIME_MS = 400;

export interface PlayDeps {
  readonly store: GameStore;
  readonly engine: Engine;
  readonly complete: Complete;
  /** Tell open pages that a game changed. */
  readonly emit: (gameId: string) => void;
  readonly random?: () => number;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/** Backend operation name → service method. */
export const PLAY_OPS = {
  "play.current": "current",
  "play.new": "newGame",
  "play.move": "move",
  "play.hint": "hint",
  "play.takeback": "takeback",
  "play.resign": "resign",
  "play.review": "review",
  "play.retryComment": "retryComment",
  "play.settings": "settings",
  "play.settings.save": "saveSettings",
} as const;

const NO_EVAL: Eval = { cp: 0, best: null, pv: [] };
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function fields(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new GameError("Bad request.");
  return input as Record<string, unknown>;
}

function gameIdOf(input: unknown): string {
  const id = fields(input).gameId;
  if (typeof id !== "string") throw new GameError("Bad request.");
  return id;
}

/** SAN for a UCI line from a position, stopping at the first illegal move. */
function sanLine(fen: string, line: readonly string[]): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const uci of line) {
    try {
      out.push(chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? "q" }).san);
    } catch {
      break;
    }
  }
  return out;
}

const label = (game: Game, index: number): string => `${index % 2 === 0 ? `${index / 2 + 1}. ` : ""}${game.moves[index]!.san}`;

export function createPlayService(deps: PlayDeps) {
  const random = deps.random ?? Math.random;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => `${now().toISOString().replace(/\D/g, "").slice(0, 14)}-${Math.floor(random() * 1e9).toString(36)}`);

  let chain: Promise<unknown> = Promise.resolve();
  const locked = <T>(work: () => Promise<T>): Promise<T> => {
    const job = chain.then(work);
    chain = job.catch(() => undefined);
    return job;
  };

  const mustLoad = (id: string): Game => {
    const game = deps.store.load(id);
    if (!game) throw new GameError("Unknown game.");
    return game;
  };

  async function evaluate(chess: Chess): Promise<Eval> {
    if (chess.isCheckmate()) return { cp: chess.turn() === "w" ? -MATE_CP : MATE_CP, best: null, pv: [] };
    if (chess.isGameOver()) return NO_EVAL;
    const [line] = await deps.engine.analyse(chess.fen(), { depth: ANALYSIS_DEPTH });
    return line ? { cp: whiteCp(line, chess.turn() === "w"), best: line.move, pv: line.pv.slice(0, 8) } : NO_EVAL;
  }

  /** Badge every learner move whose before/after evals are known. */
  function judge(game: Game): Game {
    const moves = game.moves.map((move, index) => {
      const before = game.evals[index];
      const after = game.evals[index + 1];
      if (move.by !== "learner" || move.cls || !before || !after) return move;
      const drop = Math.round(winDrop(before.cp, after.cp, game.color === "white") * 10) / 10;
      return { ...move, drop, cls: classify(drop, move.uci, before.best) };
    });
    return { ...game, moves };
  }

  async function fillEvals(game: Game): Promise<Game> {
    const evals = [...game.evals];
    const chess = new Chess(game.startFen);
    for (let ply = 0; ply < evals.length; ply += 1) {
      if (ply > 0) chess.move(game.moves[ply - 1]!.san);
      if (evals[ply] === null) evals[ply] = await evaluate(chess);
    }
    return judge({ ...game, evals });
  }

  async function botMove(game: Game): Promise<string> {
    const chess = replay(game);
    if (usesEngineElo(game.elo)) return deps.engine.play(chess.fen(), { elo: game.elo, movetime: BOT_MOVETIME_MS });
    const whiteToMove = chess.turn() === "w";
    const lines = await deps.engine.analyse(chess.fen(), { depth: weakDepth(game.elo), multipv: 5 });
    const candidates = lines.map((line) => ({ move: line.move, win: winChance((whiteToMove ? 1 : -1) * whiteCp(line, whiteToMove)) }));
    return pickWeakMove(candidates, chess.moves({ verbose: true }).map((move) => move.lan), game.elo, random);
  }

  /** Analyse new positions and let the bot answer when it is its move. */
  async function advance(game: Game): Promise<Game> {
    let next = await fillEvals(game);
    if (next.result === null && !isLearnerTurn(next)) next = await fillEvals(addMove(next, await botMove(next), "bot"));
    return next;
  }

  /** Mark new mistakes and blunders as waiting for a comment; return their indexes. */
  function markComments(game: Game): { game: Game; started: number[] } {
    const started: number[] = [];
    const moves = game.moves.map((move, index) => {
      if (move.by !== "learner" || move.comment || (move.cls !== "mistake" && move.cls !== "blunder")) return move;
      started.push(index);
      return { ...move, comment: { status: "pending" as const } };
    });
    return { game: { ...game, moves }, started };
  }

  async function runComment(gameId: string, index: number): Promise<void> {
    const game = deps.store.load(gameId);
    const move = game?.moves[index];
    const before = game?.evals[index];
    const after = game?.evals[index + 1];
    if (!game || !move || !before || !after || (move.cls !== "mistake" && move.cls !== "blunder")) return;
    let comment: Comment;
    try {
      const fen = index === 0 ? game.startFen : game.moves[index - 1]!.fen;
      const line = sanLine(fen, before.pv.slice(0, 4));
      const sign = game.color === "white" ? 1 : -1;
      const text = await commentMove(deps.complete, {
        lang: game.lang, fen, played: move.san, cls: move.cls, best: line[0] ?? "?", line, before: (sign * before.cp) / 100, after: (sign * after.cp) / 100,
      });
      comment = { status: "ok", text };
    } catch (error) {
      comment = { status: "error", text: message(error) };
    }
    await locked(async () => {
      const latest = deps.store.load(gameId);
      if (latest?.moves[index]?.uci !== move.uci) return;
      deps.store.save(updateMove(latest, index, { comment }));
      deps.emit(gameId);
    });
  }

  async function runReview(gameId: string): Promise<void> {
    let review: Review;
    try {
      const game = await locked(async () => {
        const filled = await fillEvals(mustLoad(gameId));
        deps.store.save(filled);
        return filled;
      });
      const learnerWhite = game.color === "white";
      const drops = (by: "learner" | "bot"): number[] =>
        game.moves.flatMap((move, index) => (move.by === by ? [winDrop(game.evals[index]!.cp, game.evals[index + 1]!.cp, by === "learner" ? learnerWhite : !learnerWhite)] : []));
      const learner = gameAccuracy(drops("learner"));
      const plies = keyMoments(game.moves.flatMap((move, index) => (move.by === "learner" ? [{ ply: index + 1, drop: move.drop ?? 0 }] : [])));
      const outcome = game.result!.winner === null ? "draw" : game.result!.winner === game.color ? "win" : "loss";
      review = { status: "done", accuracy: { learner, bot: gameAccuracy(drops("bot")) }, moments: plies.map((ply) => ({ ply })), suggestion: suggestElo(game.elo, outcome, learner) };
      try {
        const text = await reviewGame(deps.complete, {
          lang: game.lang,
          learner: game.color,
          result: `${outcome} by ${game.result!.reason}`,
          accuracy: learner,
          moves: game.moves.map((move, index) => `${label(game, index)}${move.cls ? ` (${move.cls})` : ""}`),
          moments: plies.map((ply) => ({
            ply,
            label: label(game, ply - 1),
            best: sanLine(ply === 1 ? game.startFen : game.moves[ply - 2]!.fen, game.evals[ply - 1]!.best ? [game.evals[ply - 1]!.best!] : [])[0] ?? "?",
            drop: game.moves[ply - 1]!.drop ?? 0,
          })),
        });
        review = { ...review, summary: text.summary, moments: plies.map((ply) => ({ ply, text: text.moments.find((moment) => moment.ply === ply)?.text })) };
      } catch (error) {
        review = { ...review, error: message(error) };
      }
    } catch (error) {
      review = { status: "done", error: message(error) };
    }
    await locked(async () => {
      const latest = deps.store.load(gameId);
      if (!latest) return;
      deps.store.save({ ...latest, review });
      deps.emit(gameId);
    });
  }

  return {
    current: (_input?: unknown) => locked(async () => deps.store.current()),

    newGame: (input?: unknown) =>
      locked(async () => {
        const request = fields(input);
        const color: Side | "random" = request.color === "white" || request.color === "black" ? request.color : "random";
        const rawElo = typeof request.elo === "number" && Number.isFinite(request.elo) ? request.elo : 1200;
        const elo = Math.round(Math.max(ELO_MIN, Math.min(ELO_MAX, rawElo)) / 100) * 100;
        const lang = typeof request.lang === "string" && request.lang ? request.lang.slice(0, 16) : "en";
        const side: Side = color === "random" ? (random() < 0.5 ? "white" : "black") : color;
        const created = createGame({ id: newId(), color: side, elo, lang, now: now().toISOString() });
        deps.store.save(created);
        deps.store.setCurrent(created.id);
        const game = await advance(created);
        deps.store.save(game);
        return game;
      }),

    move: (input?: unknown) =>
      locked(async () => {
        const uci = fields(input).uci;
        if (typeof uci !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new GameError("Bad move.");
        const game = mustLoad(gameIdOf(input));
        if (!isLearnerTurn(game)) throw new GameError("It is not your move.");
        const marked = markComments(await advance(addMove(game, uci, "learner")));
        deps.store.save(marked.game);
        for (const index of marked.started) void runComment(game.id, index);
        return marked.game;
      }),

    hint: (input?: unknown) =>
      locked(async () => {
        let game = mustLoad(gameIdOf(input));
        if (!isLearnerTurn(game)) throw new GameError("It is not your move.");
        if (!game.evals.at(-1)) game = await fillEvals(game);
        game = { ...game, hints: game.hints + 1 };
        deps.store.save(game);
        return { game, move: game.evals.at(-1)?.best ?? null };
      }),

    takeback: (input?: unknown) =>
      locked(async () => {
        const game = mustLoad(gameIdOf(input));
        if (game.result) throw new GameError("The game is over.");
        const next = takeBack(game);
        deps.store.save(next);
        return next;
      }),

    resign: (input?: unknown) =>
      locked(async () => {
        const game = mustLoad(gameIdOf(input));
        if (game.result) return game;
        const next: Game = { ...game, result: { winner: game.color === "white" ? "black" : "white", reason: "resign" } };
        deps.store.save(next);
        return next;
      }),

    review: (input?: unknown) =>
      locked(async () => {
        const game = mustLoad(gameIdOf(input));
        if (!game.result) throw new GameError("Finish the game first.");
        if (game.review?.status === "running") return game;
        const next: Game = { ...game, review: { status: "running" } };
        deps.store.save(next);
        void runReview(game.id);
        return next;
      }),

    retryComment: (input?: unknown) =>
      locked(async () => {
        const ply = fields(input).ply;
        if (typeof ply !== "number" || !Number.isInteger(ply) || ply < 1) throw new GameError("Bad request.");
        const game = mustLoad(gameIdOf(input));
        if (game.moves[ply - 1]?.comment?.status !== "error") return game;
        const next = updateMove(game, ply - 1, { comment: { status: "pending" } });
        deps.store.save(next);
        void runComment(game.id, ply - 1);
        return next;
      }),

    settings: (_input?: unknown) => locked(async () => deps.store.settings()),

    saveSettings: (input?: unknown) =>
      locked(async () => {
        const model = fields(input).model as { provider?: unknown; id?: unknown } | null | undefined;
        const settings: Settings = {
          model: model && typeof model.provider === "string" && typeof model.id === "string" ? { provider: model.provider.slice(0, 200), id: model.id.slice(0, 200) } : null,
        };
        deps.store.saveSettings(settings);
        return settings;
      }),
  };
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/play-service.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Wire the backend** — `src/backend.ts`

Add after the existing imports:

```ts
import path from "node:path";
import { createStore } from "./play/game.ts";
import { NO_MODEL, PLAY_EVENT } from "./play/protocol.ts";
import { PLAY_OPS, createPlayService } from "./play/service.ts";
import { createEngine } from "./play/uci.ts";

/** The Stockfish build copied into dist/engine/ by scripts/build.mjs. */
export const ENGINE_FILE = "stockfish-19-lite-single.js";
```

Add inside `activate`, right before `return () => {`:

```ts
  // The "Chess" page: games against Stockfish with coach comments.
  const store = createStore(ctx.dataDirectory);
  const engine = createEngine(path.join(ctx.directory, "engine", ENGINE_FILE));
  disposers.push(() => engine.dispose());
  const play = createPlayService({
    store,
    engine,
    emit: (gameId) => ctx.events.emit(PLAY_EVENT, { gameId }),
    complete: async (system, user) => {
      const chosen = store.settings().model;
      const pin = chosen ? { model: chosen } : (await ctx.inference.catalog()).slots?.cheap;
      if (!pin?.model) throw new Error(NO_MODEL);
      const message = await ctx.inference.complete({
        model: { provider: pin.model.provider, id: pin.model.id },
        purpose: "user",
        signal: ctx.signal,
        options: { maxTokens: 800, temperature: 0.3 },
        context: { systemPrompt: system, messages: [{ role: "user", content: user, timestamp: Date.now() }] },
      });
      if (message.stopReason === "error" || message.stopReason === "aborted") throw new Error(message.errorMessage ?? "The model call failed.");
      return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    },
  });
  for (const [name, method] of Object.entries(PLAY_OPS)) disposers.push(ctx.handle(name, (input) => play[method](input)));
```

- [ ] **Step 6: Update the backend registration test** — `tests/engine.test.ts`

In the test "the backend registers instructions, …", replace the `const ctx = { … };` block with:

```ts
  const handled: string[] = [];
  const ctx = {
    directory: "/plugin",
    dataDirectory: fs.mkdtempSync(path.join(os.tmpdir(), "chess-backend-")),
    signal: new AbortController().signal,
    events: { emit() {}, on: () => () => {} },
    inference: { catalog: async () => ({ slots: {} }), complete: async () => { throw new Error("unused"); } },
    handle: (name: string) => { handled.push(name); return () => {}; },
    registerInstructions: (value: unknown) => { registered.instructions!.push(value); return () => {}; },
    registerTools: (value: unknown) => { registered.tools!.push(value); return () => {}; },
    registerQuestionType: (value: unknown) => { registered.questions!.push(value); return () => {}; },
    registerProblemType: (value: unknown) => { registered.problems!.push(value); return () => {}; },
  };
```

Add right before `cleanup();` at the end of that test:

```ts
  assert.ok(handled.includes("play.move") && handled.includes("play.settings.save"));
```

Add to the imports at the top of `tests/engine.test.ts`:

```ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
```

- [ ] **Step 7: Run everything**

Run: `npm test && npm run typecheck`
Expected: all tests PASS; `tsc` prints nothing.

- [ ] **Step 8: Commit**

```bash
git add src/play/service.ts src/backend.ts tests/play-service.test.ts tests/engine.test.ts
git commit -m "Play: backend operations for games against Stockfish"
```

---

### Task 7: Ship the engine in the build

**Files:**
- Modify: `scripts/build.mjs` (after the assets copy loop)
- Modify: `THIRD-PARTY.md`, `manifest.json`, `package.json`

- [ ] **Step 1: Copy the engine** — in `scripts/build.mjs`, after the `for (const name of fs.readdirSync(path.join(root, "assets")))` loop, add:

```js
// Stockfish (GPL-3.0) runs as a separate process: ship only the lite single-threaded build and its license.
const engineSource = path.join(root, "node_modules", "stockfish");
fs.mkdirSync(path.join(output, "engine"), { recursive: true });
for (const name of ["stockfish-19-lite-single.js", "stockfish-19-lite-single.wasm"]) {
  fs.copyFileSync(path.join(engineSource, "bin", name), path.join(output, "engine", name));
}
fs.copyFileSync(path.join(engineSource, "Copying.txt"), path.join(output, "engine", "COPYING.txt"));
// The engine is CommonJS; keep a "type": "module" package above it from loading it as ESM.
fs.writeFileSync(path.join(output, "engine", "package.json"), `${JSON.stringify({ type: "commonjs" })}
`);
```

- [ ] **Step 2: Version** — set `"version": "0.2.0"` in `manifest.json` and `package.json`; in `manifest.json` change `description` to `"Chess boards for lessons and games against Stockfish: positions with arrows, move-by-move playback, tasks on the board, and a Chess page to play a bot at your rating with move badges, coach comments and a review."`

- [ ] **Step 3: License note** — append to `THIRD-PARTY.md`:

```md
## Stockfish 19 (stockfish.js)

`dist/engine/stockfish-19-lite-single.js` and `.wasm` are the Stockfish chess
engine compiled to WebAssembly by Nathan Rugg (https://github.com/nmrugg/stockfish.js),
licensed under the GNU General Public License v3.0 (`dist/engine/COPYING.txt`).
The plugin runs it as a separate program and talks to it over the UCI protocol;
its source is available at https://github.com/official-stockfish/Stockfish and
https://github.com/nmrugg/stockfish.js.
```

- [ ] **Step 4: Build and check the output**

Run: `npm run build && ls dist/engine`
Expected: `Built Chess plugin into …`; `COPYING.txt  stockfish-19-lite-single.js  stockfish-19-lite-single.wasm`.

Run: `printf 'uci\nisready\nquit\n' | node dist/engine/stockfish-19-lite-single.js | grep -c readyok`
Expected: `1`

- [ ] **Step 5: Commit**

```bash
git add scripts/build.mjs THIRD-PARTY.md manifest.json package.json
git commit -m "Build: ship the Stockfish lite engine with its license; 0.2.0"
```

---

### Task 8: The Chess page and its settings

**Files:**
- Create: `src/view/play.ts`
- Modify: `src/view/text.ts` (strings, `LANG`), `src/main.ts` (registrations), `src/styles.css` (append)

**Interfaces:**
- Consumes: `createBoard`, `Interaction` from `src/view/board.ts`; types `Game`, `MoveRecord` from `src/play/game.ts`; `MoveClass`, `ELO_MIN`, `ELO_MAX`, `winChance` from `src/play/judge.ts`; `PLAY_EVENT`, `NO_MODEL` from `src/play/protocol.ts`; backend ops from Task 6.
- Produces: `mountPlayView(ctx, container, signal)`, `mountPlaySettings(ctx, container, signal)`.

- [ ] **Step 1: Strings** — in `src/view/text.ts`, add after the `ru` constant:

```ts
/** The interface language, passed to the backend for coach texts. */
export const LANG = ru ? "ru" : "en";
```

and add these entries inside `T` (after `loading`):

```ts
  playView: ru ? "Шахматы" : "Chess",
  playTitle: ru ? "Партия против Stockfish" : "A game against Stockfish",
  white: ru ? "Белые" : "White",
  black: ru ? "Чёрные" : "Black",
  random: ru ? "Случайно" : "Random",
  opponentRating: ru ? "Рейтинг соперника" : "Opponent rating",
  playButton: ru ? "Играть" : "Play",
  backToGame: ru ? "Вернуться к партии" : "Back to the game",
  youPlay: (white: boolean) => (ru ? `Вы играете ${white ? "белыми" : "чёрными"}` : `You play ${white ? "White" : "Black"}`),
  hint: ru ? "Подсказка" : "Hint",
  takeback: ru ? "Взять ход назад" : "Take back",
  resign: ru ? "Сдаться" : "Resign",
  newGame: ru ? "Новая партия" : "New game",
  win: ru ? "Вы выиграли" : "You won",
  loss: ru ? "Вы проиграли" : "You lost",
  drawn: ru ? "Ничья" : "Draw",
  reason: (reason: string) =>
    (ru ? { checkmate: "мат", stalemate: "пат", draw: "ничья по правилам", resign: "сдача" } : { checkmate: "checkmate", stalemate: "stalemate", draw: "draw by rule", resign: "resignation" })[reason] ?? reason,
  reviewButton: ru ? "Разобрать партию" : "Review the game",
  analysing: ru ? "Разбираю партию…" : "Reviewing the game…",
  accuracy: (you: string, bot: string) => (ru ? `Точность: вы ${you}, соперник ${bot}` : `Accuracy: you ${you}, opponent ${bot}`),
  assists: (hints: number, takebacks: number) => (ru ? `Подсказок: ${hints}, ходов назад: ${takebacks}` : `Hints: ${hints}, take-backs: ${takebacks}`),
  keyMoments: ru ? "Ключевые моменты" : "Key moments",
  suggest: (elo: number) => (ru ? `Следующая партия: рейтинг ${elo}` : `Next game: rating ${elo}`),
  commentPending: ru ? "Тренер пишет…" : "The coach is writing…",
  commentFailed: ru ? "Не удалось получить комментарий" : "Could not get a comment",
  retry: ru ? "Повторить" : "Retry",
  noModel: ru ? "Нет модели для комментариев: выберите её в настройках плагина" : "No model for comments: pick one in the plugin settings",
  openSettings: ru ? "Открыть настройки" : "Open settings",
  commentModel: ru ? "Модель для комментариев тренера" : "Model for coach comments",
  commentModelHint: ru ? "Если не выбрана, берётся дешёвая модель из настроек LearnHarness." : "When none is picked, the cheap model from the LearnHarness settings is used.",
  cls: (cls: string) =>
    (ru ? { best: "лучший ход", good: "хороший ход", inaccuracy: "неточность", mistake: "ошибка", blunder: "зевок" } : { best: "best move", good: "good move", inaccuracy: "inaccuracy", mistake: "mistake", blunder: "blunder" })[cls] ?? cls,
```

- [ ] **Step 2: The page** — `src/view/play.ts`

```ts
/** The "Chess" page: play Stockfish at a chosen rating, with move badges,
 * coach comments on mistakes and a review after the game. */
import { Chess } from "chess.js";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Game, MoveRecord } from "../play/game.ts";
import { ELO_MAX, ELO_MIN, winChance } from "../play/judge.ts";
import type { MoveClass } from "../play/judge.ts";
import { NO_MODEL, PLAY_EVENT } from "../play/protocol.ts";
import { createBoard } from "./board.ts";
import type { Interaction } from "./board.ts";
import { LANG, T } from "./text.ts";

const BADGE: Record<MoveClass, string> = { best: "★", good: "✓", inaccuracy: "?!", mistake: "?", blunder: "??" };
type Slide = { from: string; to: string } | null;

export function mountPlayView(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const document = container.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (className: string, text: string, onClick: () => void, disabled = false): HTMLButtonElement => {
    const node = el("button", className, text);
    node.type = "button";
    node.disabled = disabled;
    node.addEventListener("click", onClick, { signal });
    return node;
  };

  const root = el("div", "ch-root ch-play");
  container.append(root);
  const board = createBoard(document, signal);

  let game: Game | null = null;
  let screen: "setup" | "game" = "setup";
  let setup = { color: "white" as "white" | "black" | "random", elo: 1200 };
  let viewPly = 0;
  let busy = false;
  let hint: string | null = null;
  let error: string | null = null;

  /** Call the backend; errors become the page's error line. Callers render. */
  async function call<T>(operation: string, input?: unknown): Promise<T | null> {
    busy = true;
    error = null;
    try {
      return await ctx.call<T>(operation, input);
    } catch (problem) {
      error = problem instanceof Error ? problem.message : String(problem);
      return null;
    } finally {
      busy = false;
    }
  }

  /** Show a game; keep following the newest move unless the learner is looking back. */
  function show(next: Game | null, slide: Slide = null): void {
    const following = !game || game.id !== next?.id || viewPly >= game.moves.length;
    game = next;
    if (!game) screen = "setup";
    if (game && following) viewPly = game.moves.length;
    viewPly = Math.min(viewPly, game?.moves.length ?? 0);
    render(slide);
  }

  async function load(): Promise<void> {
    const current = await call<Game | null>("play.current");
    if (signal.aborted) return;
    if (current && screen === "setup" && !game) screen = "game";
    show(current);
  }

  function render(slide: Slide = null): void {
    if (signal.aborted) return;
    if (screen === "setup" || !game) renderSetup();
    else renderGame(game, slide);
  }

  function renderSetup(): void {
    root.classList.add("ch-play-setup");
    const panel = el("div", "ch-setup");
    panel.append(el("h2", "ch-setup-title", T.playTitle));
    const colors = el("div", "ch-segment");
    for (const [value, text] of [["white", T.white], ["random", T.random], ["black", T.black]] as const) {
      colors.append(button(`ch-seg${setup.color === value ? " ch-on" : ""}`, text, () => {
        setup = { ...setup, color: value };
        render();
      }));
    }
    const rating = el("label", "ch-elo");
    const value = el("strong", "ch-elo-value", String(setup.elo));
    const slider = el("input", "ch-slider");
    Object.assign(slider, { type: "range", min: String(ELO_MIN), max: String(ELO_MAX), step: "100", value: String(setup.elo) });
    slider.addEventListener("input", () => {
      setup = { ...setup, elo: Number(slider.value) };
      value.textContent = slider.value;
    }, { signal });
    rating.append(el("span", "ch-elo-label", T.opponentRating), value, slider);
    const start = button("ch-btn ch-primary", busy ? T.loading : T.playButton, () => {
      void call<Game>("play.new", { color: setup.color, elo: setup.elo, lang: LANG }).then((next) => {
        if (signal.aborted) return;
        if (next) {
          screen = "game";
          game = null;
          hint = null;
          const first = next.moves[0];
          show(next, first ? { from: first.uci.slice(0, 2), to: first.uci.slice(2, 4) } : null);
        } else render();
      });
      render();
    }, busy);
    panel.append(colors, rating, start);
    if (game) panel.append(button("ch-text-btn", T.backToGame, () => { screen = "game"; render(); }));
    if (error) panel.append(el("p", "ch-error", error));
    root.replaceChildren(panel);
  }

  function interactionFor(chess: Chess): Interaction {
    return {
      targets(from) {
        const piece = chess.get(from as never);
        return piece && piece.color === chess.turn() ? chess.moves({ square: from as never, verbose: true }).map((move) => move.to) : [];
      },
      isPromotion: (from, to) => chess.get(from as never)?.type === "p" && (to[1] === "8" || to[1] === "1"),
      move: (from, to, promotion) => void playMove(`${from}${to}${promotion ?? ""}`),
    };
  }

  /** Show the learner's move at once, then the bot's reply when it arrives. */
  async function playMove(uci: string): Promise<void> {
    const before = game!;
    const local = new Chess(before.startFen);
    for (const move of before.moves) local.move(move.san);
    let played;
    try {
      played = local.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? "q" });
    } catch {
      render();
      return;
    }
    hint = null;
    const mine: MoveRecord = { san: played.san, uci: played.lan, by: "learner", fen: local.fen() };
    game = { ...before, moves: [...before.moves, mine], evals: [...before.evals, null] };
    viewPly = game.moves.length;
    busy = true;
    render({ from: played.from, to: played.to });
    const next = await call<Game>("play.move", { gameId: before.id, uci: played.lan });
    if (signal.aborted) return;
    if (!next) {
      game = before;
      viewPly = before.moves.length;
      render();
      return;
    }
    const reply = next.moves.length > before.moves.length + 1 ? next.moves.at(-1)! : null;
    game = next;
    viewPly = next.moves.length;
    render(reply ? { from: reply.uci.slice(0, 2), to: reply.uci.slice(2, 4) } : null);
  }

  async function act(operation: string, extra: Record<string, unknown> = {}): Promise<void> {
    const pending = call<Game>(operation, { gameId: game!.id, ...extra });
    render();
    const next = await pending;
    if (signal.aborted) return;
    hint = null;
    if (next) show(next);
    else render();
  }

  function renderGame(current: Game, slide: Slide): void {
    root.classList.remove("ch-play-setup");
    const chess = new Chess(current.startFen);
    for (const move of current.moves.slice(0, viewPly)) chess.move(move.san);
    const last = viewPly > 0 ? current.moves[viewPly - 1]! : null;
    const live = viewPly === current.moves.length;
    const learnerTurn = live && current.result === null && !busy && chess.turn() === (current.color === "white" ? "w" : "b");
    const before = viewPly > 0 ? current.evals[viewPly - 1] : null;
    const missed = last?.by === "learner" && (last.cls === "mistake" || last.cls === "blunder") && before?.best ? before.best : null;
    const arrows = [
      ...(hint && live ? [{ from: hint.slice(0, 2), to: hint.slice(2, 4), color: "green" as const }] : []),
      ...(missed && current.result ? [{ from: missed.slice(0, 2), to: missed.slice(2, 4), color: "blue" as const }] : []),
    ];
    board.set({ fen: chess.fen(), orientation: current.color, arrows, highlights: [], lastMove: last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null }, slide);
    board.setInteraction(learnerTurn ? interactionFor(chess) : null);

    const left = el("div", "ch-card ch-play-board");
    left.append(board.element);
    const panel = el("div", "ch-panel");
    const head = el("div", "ch-head");
    head.append(el("strong", "", `Stockfish · ${current.elo}`), el("span", "ch-muted", T.youPlay(current.color === "white")));
    panel.append(head, el("div", `ch-status${error ? " ch-error" : ""}`, error ?? statusText(current, learnerTurn, chess)));
    panel.append(moveList(current), feed(current));
    if (current.result === null) {
      const actions = el("div", "ch-buttons");
      actions.append(
        button("ch-btn", T.hint, () => void call<{ game: Game; move: string | null }>("play.hint", { gameId: current.id }).then((result) => {
          if (signal.aborted) return;
          if (result) {
            game = result.game;
            hint = result.move;
          }
          render();
        }), !learnerTurn),
        button("ch-btn", T.takeback, () => void act("play.takeback"), busy || !current.moves.some((move) => move.by === "learner")),
        button("ch-btn", T.resign, () => void act("play.resign"), busy),
      );
      panel.append(actions);
    } else panel.append(reviewBlock(current));
    panel.append(button("ch-text-btn", T.newGame, () => { screen = "setup"; render(); }));
    root.replaceChildren(left, panel);
  }

  function statusText(current: Game, learnerTurn: boolean, chess: Chess): string {
    if (busy) return T.opponent;
    if (current.result) return resultText(current);
    if (learnerTurn) return T.yourMove(chess.turn() === "w");
    return "";
  }

  function resultText(current: Game): string {
    const result = current.result!;
    const head = result.winner === null ? T.drawn : result.winner === current.color ? T.win : T.loss;
    return `${head} — ${T.reason(result.reason)}`;
  }

  function moveList(current: Game): HTMLElement {
    const list = el("div", "ch-movelist");
    current.moves.forEach((move, index) => {
      if (index % 2 === 0) list.append(el("span", "ch-num", `${index / 2 + 1}.`));
      const item = button(`ch-move${index + 1 === viewPly ? " ch-on" : ""}`, move.san, () => {
        viewPly = index + 1;
        hint = null;
        render();
      });
      if (move.cls) {
        const badge = el("span", `ch-badge ch-${move.cls}`, BADGE[move.cls]);
        badge.title = T.cls(move.cls);
        item.append(badge);
      }
      list.append(item);
    });
    return list;
  }

  function feed(current: Game): HTMLElement {
    const box = el("div", "ch-feed");
    current.moves.forEach((move, index) => {
      if (!move.comment) return;
      const item = el("div", `ch-feed-item ch-${move.cls ?? "good"}`);
      item.append(el("strong", "", `${index % 2 === 0 ? `${index / 2 + 1}. ` : `${Math.floor(index / 2) + 1}… `}${move.san} ${move.cls ? BADGE[move.cls] : ""}`));
      if (move.comment.status === "pending") item.append(el("p", "ch-muted", T.commentPending));
      else if (move.comment.status === "ok") item.append(el("p", "", move.comment.text ?? ""));
      else if (move.comment.text === NO_MODEL) item.append(el("p", "ch-muted", T.noModel), button("ch-text-btn", T.openSettings, () => ctx.app.openSettings()));
      else item.append(el("p", "ch-muted", T.commentFailed), button("ch-text-btn", T.retry, () => void act("play.retryComment", { ply: index + 1 })));
      item.addEventListener("click", (event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        viewPly = index + 1;
        render();
      }, { signal });
      box.append(item);
    });
    return box;
  }

  function graph(current: Game): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 100 40");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "ch-graph");
    svg.setAttribute("aria-hidden", "true");
    const sign = current.color === "white" ? 1 : -1;
    const span = Math.max(1, current.evals.length - 1);
    const mid = document.createElementNS(ns, "line");
    Object.entries({ x1: "0", y1: "20", x2: "100", y2: "20", class: "ch-graph-mid" }).forEach(([key, value]) => mid.setAttribute(key, value));
    const line = document.createElementNS(ns, "polyline");
    line.setAttribute("class", "ch-graph-line");
    line.setAttribute("points", current.evals.map((value, index) => `${((index / span) * 100).toFixed(2)},${(40 - (winChance(sign * (value?.cp ?? 0)) / 100) * 40).toFixed(2)}`).join(" "));
    svg.append(mid, line);
    return svg;
  }

  function reviewBlock(current: Game): HTMLElement {
    const box = el("div", "ch-review");
    box.append(el("p", "ch-assists", T.assists(current.hints, current.takebacks)));
    const review = current.review;
    if (!review) {
      box.append(button("ch-btn ch-primary", T.reviewButton, () => void act("play.review"), busy));
      return box;
    }
    if (review.status === "running") {
      box.append(el("p", "ch-muted", T.analysing));
      return box;
    }
    const percent = (value: number | null | undefined): string => (typeof value === "number" ? `${value}%` : "—");
    if (review.accuracy) box.append(el("p", "ch-accuracy", T.accuracy(percent(review.accuracy.learner), percent(review.accuracy.bot))));
    box.append(graph(current));
    if (review.summary) box.append(el("p", "ch-summary", review.summary));
    if (review.moments?.length) {
      box.append(el("h3", "ch-subtitle", T.keyMoments));
      for (const moment of review.moments) {
        const move = current.moves[moment.ply - 1];
        if (!move) continue;
        const item = button("ch-moment", "", () => { viewPly = moment.ply; render(); });
        item.append(el("strong", "", `${moment.ply % 2 === 1 ? `${(moment.ply + 1) / 2}. ` : `${moment.ply / 2}… `}${move.san} ${move.cls ? BADGE[move.cls] : ""}`));
        if (moment.text) item.append(el("span", "", moment.text));
        box.append(item);
      }
    }
    if (review.error) {
      box.append(el("p", "ch-muted", review.error === NO_MODEL ? T.noModel : review.error), button("ch-text-btn", T.retry, () => void act("play.review")));
    }
    if (typeof review.suggestion === "number") {
      box.append(button("ch-btn ch-primary", T.suggest(review.suggestion), () => {
        setup = { ...setup, elo: review.suggestion! };
        screen = "setup";
        render();
      }));
    }
    return box;
  }

  const off = ctx.onNotification((event) => {
    const id = (event.data as { gameId?: unknown } | undefined)?.gameId;
    if (event.topic === PLAY_EVENT && !busy && game && id === game.id) void load();
  });
  signal.addEventListener("abort", () => {
    off();
    root.remove();
  }, { once: true });
  render();
  void load();
}

/** Settings body: the model for coach comments. */
export function mountPlaySettings(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const document = container.ownerDocument;
  const root = document.createElement("div");
  root.className = "ch-root ch-settings";
  const title = document.createElement("h3");
  title.textContent = T.commentModel;
  const note = document.createElement("p");
  note.className = "ch-muted";
  note.textContent = T.commentModelHint;
  const host = document.createElement("div");
  root.append(title, note, host);
  container.append(root);
  let picker: { dispose(): void } | null = null;
  const mount = (value: { provider: string; id: string } | null): void => {
    if (signal.aborted) return;
    picker?.dispose();
    host.replaceChildren();
    picker = ctx.ui.mountModelPicker(host, {
      value: value ?? undefined,
      onChange: (next) => {
        const model = { provider: next.provider, id: next.id };
        void ctx.call("play.settings.save", { model }).then(() => mount(model), () => mount(value));
      },
    }, { signal });
  };
  void ctx.call<{ model: { provider: string; id: string } | null }>("play.settings").then((settings) => mount(settings.model), () => mount(null));
  signal.addEventListener("abort", () => {
    picker?.dispose();
    root.remove();
  }, { once: true });
}
```

- [ ] **Step 3: Register the page** — `src/main.ts`

Add to the imports:

```ts
import { mountPlaySettings, mountPlayView } from "./view/play.ts";
```

Add above `export function activate`:

```ts
const PLAY_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M8 2.5a2 2 0 1 0 0 4a2 2 0 1 0 0-4M6.5 6.5l-1 5h5l-1-5M4.5 13.5h7"/></svg>';
```

Add inside `activate`, right before `return () => {`:

```ts
  disposers.push(
    ctx.registerView({
      id: "play",
      name: T.playView,
      mount(container, signal) {
        mountPlayView(ctx, container, signal);
        return () => container.replaceChildren();
      },
    }),
  );
  disposers.push(ctx.registerAction({ id: "open-play", name: T.playView, icon: PLAY_ICON, run: () => ctx.app.openView("play") }));
  disposers.push(ctx.placeAction({ id: "play-sidebar", actionId: "open-play", location: "sidebar" }));
  disposers.push(
    ctx.registerSettings((container, signal) => {
      mountPlaySettings(ctx, container, signal);
      return () => container.replaceChildren();
    }),
  );
```

- [ ] **Step 4: Styles** — append to `src/styles.css`:

```css
/* ── The Chess page: a game against Stockfish ───────────────────── */

.ch-play {
  display: grid;
  grid-template-columns: minmax(0, 560px) minmax(260px, 360px);
  gap: 28px;
  align-items: start;
  max-width: 980px;
  margin: 0 auto;
  padding: 24px;
}

.ch-play.ch-play-setup {
  grid-template-columns: minmax(0, 420px);
  justify-content: center;
}

@media (max-width: 860px) {
  .ch-play {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ch-play .ch-play-board {
  width: 100%;
}

.ch-panel,
.ch-setup {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font: 14px "Inter", "Segoe UI", system-ui, sans-serif;
}

.ch-setup-title {
  margin: 0;
  font: 600 20px "Source Serif 4", Georgia, serif;
}

.ch-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ch-muted {
  margin: 0;
  color: var(--muted-foreground, #8d8d8d);
}

.ch-error {
  color: var(--lh-warning, #f59e0b);
}

.ch-segment {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  border: 1px solid var(--border, #434343);
  border-radius: 8px;
  overflow: hidden;
}

.ch-seg {
  padding: 8px 0;
  border: 0;
  background: transparent;
  color: var(--foreground, #e6e6e6);
  font: inherit;
  cursor: pointer;
}

.ch-seg.ch-on {
  background: var(--foreground, #e6e6e6);
  color: var(--background, #141414);
}

.ch-elo {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
  align-items: center;
}

.ch-slider {
  grid-column: 1 / -1;
  width: 100%;
  accent-color: var(--foreground, #e6e6e6);
}

.ch-elo-value {
  font-variant-numeric: tabular-nums;
}

.ch-btn {
  padding: 7px 12px;
  border: 1px solid var(--border, #434343);
  border-radius: 6px;
  background: transparent;
  color: var(--foreground, #e6e6e6);
  font: inherit;
  cursor: pointer;
}

.ch-btn:hover:not(:disabled) {
  background: var(--accent, #2a2a2a);
}

.ch-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.ch-btn.ch-primary {
  border-color: transparent;
  background: var(--foreground, #e6e6e6);
  color: var(--background, #141414);
  font-weight: 600;
}

.ch-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ch-movelist {
  display: grid;
  grid-template-columns: 2.4em 1fr 1fr;
  gap: 2px 4px;
  max-height: 260px;
  overflow-y: auto;
  font-family: "Source Serif 4", Georgia, serif;
  font-size: 15px;
}

.ch-num {
  align-self: center;
  color: var(--muted-foreground, #8d8d8d);
  font-variant-numeric: tabular-nums;
}

.ch-movelist .ch-move {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  text-align: left;
}

.ch-badge {
  font: 700 12px "Inter", "Segoe UI", system-ui, sans-serif;
}

.ch-best { color: #5fb36b; }
.ch-good { color: var(--muted-foreground, #8d8d8d); }
.ch-inaccuracy { color: #e2b33c; }
.ch-mistake { color: #e88a3c; }
.ch-blunder { color: #e5534b; }

.ch-move.ch-on .ch-badge {
  color: inherit;
}

.ch-feed {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 260px;
  overflow-y: auto;
}

.ch-feed:empty {
  display: none;
}

.ch-feed-item {
  padding: 8px 10px;
  border-left: 3px solid currentColor;
  border-radius: 4px;
  background: var(--accent, #1f1f1f);
  cursor: pointer;
}

.ch-feed-item p {
  margin: 4px 0 0;
  color: var(--foreground, #e6e6e6);
}

.ch-review {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ch-assists,
.ch-accuracy,
.ch-summary {
  margin: 0;
}

.ch-accuracy {
  font-weight: 600;
}

.ch-subtitle {
  margin: 4px 0 0;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted-foreground, #8d8d8d);
}

.ch-graph {
  width: 100%;
  height: 72px;
  border: 1px solid var(--border, #434343);
  border-radius: 6px;
}

.ch-graph-mid {
  stroke: var(--border, #434343);
  stroke-width: 0.4;
}

.ch-graph-line {
  fill: none;
  stroke: var(--foreground, #e6e6e6);
  stroke-width: 0.8;
  vector-effect: non-scaling-stroke;
}

.ch-moment {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--border, #434343);
  border-radius: 6px;
  background: transparent;
  color: var(--foreground, #e6e6e6);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ch-moment:hover {
  background: var(--accent, #2a2a2a);
}

.ch-settings h3 {
  margin: 0 0 4px;
}
```

- [ ] **Step 5: Typecheck, test, build**

Run: `npm run typecheck && npm test && npm run build`
Expected: no type errors; all tests PASS; `Built Chess plugin into …`.

- [ ] **Step 6: Commit**

```bash
git add src/view/play.ts src/view/text.ts src/main.ts src/styles.css
git commit -m "Play: the Chess page with badges, coach comments and review"
```

---

### Task 9: Try it in LearnHarness, document it

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Install locally**

Find the plugins directory: LearnHarness → Settings → Community plugins → copy the path. Then run:
`npm run install:local -- "<plugins-directory>"`
Expected: the script reports the copy; restart LearnHarness, enable Chess if needed.

- [ ] **Step 2: Manual check** (all must hold)

1. The sidebar shows "Шахматы"; it opens the setup screen.
2. Black at 800: the bot moves first with a slide; you can move by drag and by click.
3. Each of your moves gets a badge; a deliberate queen blunder gets "??" and, after a few seconds, a comment in the feed.
4. Hint draws a green arrow; Take back removes your move and the reply.
5. Resign → result line → "Разобрать партию" → accuracy, graph, key moments, summary; clicking a moment moves the board there and shows the missed move as a blue arrow.
6. Leave the page mid-game and come back: the game continues where it was.
7. Settings → Chess shows the model picker; the choice survives a restart.

- [ ] **Step 3: README** — add after the "What the AI can do with it" section:

```md
## Play against Stockfish

The **Chess** page in the sidebar is a game against Stockfish at a rating you
pick from 400 to 2800. Every move you make gets a badge (★ best, ✓ good,
?! inaccuracy, ? mistake, ?? blunder); on mistakes and blunders the coach model
explains in a sentence or two what went wrong. Hint and Take back are there and
are counted. After the game, the review shows both sides' accuracy, an
evaluation graph, the three key moments and a suggested rating for the next
game. Pick the coach model in **Settings → Chess**; without one, the app's cheap
model is used.

Below 1320 the bot picks among Stockfish's top five moves with human-like
randomness; from 1320 it uses Stockfish's own `UCI_Elo` limit.
```

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "README: playing against Stockfish"
```
