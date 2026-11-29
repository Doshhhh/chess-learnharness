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
