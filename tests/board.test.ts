/** The board keeps piece elements between positions, so every change can slide. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { START_FEN } from "../src/engine.ts";
import { createBoard } from "../src/view/board.ts";

const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const AFTER_EXD5 = "rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2";
const BEFORE_EXD5 = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

function mount() {
  const { document } = parseHTML("<html><body></body></html>");
  const board = createBoard(document as never, new AbortController().signal);
  document.body.append(board.element as never);
  const at = (square: string) => board.element.querySelector<HTMLElement>(`.ch-piece[data-square="${square}"]`);
  return { board, at };
}

test("a move keeps the piece's element and moves it, forward and back", () => {
  const { board, at } = mount();
  board.set({ fen: START_FEN, orientation: "white" });
  const pawn = at("e2")!;
  board.set({ fen: AFTER_E4, orientation: "white" });
  assert.ok(at("e4") === pawn, "the e2 pawn element itself moved to e4");
  assert.equal(pawn.style.left, "50%");
  assert.equal(pawn.style.top, "50%");
  board.set({ fen: START_FEN, orientation: "white" });
  assert.ok(at("e2") === pawn, "stepping back moves it back");
});

test("the same position again changes nothing; a captured piece fades out", () => {
  const { board, at } = mount();
  board.set({ fen: BEFORE_EXD5, orientation: "white" });
  const all = [...board.element.querySelectorAll(".ch-piece")];
  board.set({ fen: BEFORE_EXD5, orientation: "white" });
  const again = [...board.element.querySelectorAll(".ch-piece")];
  assert.ok(again.length === all.length && again.every((node, index) => node === all[index]), "no element was replaced");

  const pawn = at("e4")!;
  const captured = at("d5")!;
  board.set({ fen: AFTER_EXD5, orientation: "white" });
  assert.ok(at("d5") === pawn, "the e4 pawn moved to d5");
  assert.ok(captured.classList.contains("ch-fade"), "the captured pawn fades");
  assert.equal(captured.dataset.square, "");
});
