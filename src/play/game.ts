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
