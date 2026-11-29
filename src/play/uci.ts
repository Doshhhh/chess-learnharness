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
