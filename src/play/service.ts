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
