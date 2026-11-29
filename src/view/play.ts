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
  function show(next: Game | null): void {
    const following = !game || game.id !== next?.id || viewPly >= game.moves.length;
    game = next;
    if (!game) screen = "setup";
    if (game && following) viewPly = game.moves.length;
    viewPly = Math.min(viewPly, game?.moves.length ?? 0);
    render();
  }

  async function load(): Promise<void> {
    const current = await call<Game | null>("play.current");
    if (signal.aborted) return;
    if (current && screen === "setup" && !game) screen = "game";
    show(current);
  }

  function render(): void {
    if (signal.aborted) return;
    if (screen === "setup" || !game) renderSetup();
    else renderGame(game);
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
          show(next);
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
    render();
    const next = await call<Game>("play.move", { gameId: before.id, uci: played.lan });
    if (signal.aborted) return;
    if (!next) {
      game = before;
      viewPly = before.moves.length;
      render();
      return;
    }
    game = next;
    viewPly = next.moves.length;
    render();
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

  function renderGame(current: Game): void {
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
    board.set({ fen: chess.fen(), orientation: current.color, arrows, highlights: [], lastMove: last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null });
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

  // ← → Home End step through the game; a click on the board's last move comes back to play.
  container.ownerDocument.addEventListener("keydown", (event) => {
    if (!game || screen !== "game" || (event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
    const target = { ArrowLeft: viewPly - 1, ArrowRight: viewPly + 1, Home: 0, End: game.moves.length }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    viewPly = Math.max(0, Math.min(game.moves.length, target));
    hint = null;
    render();
  }, { signal });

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
