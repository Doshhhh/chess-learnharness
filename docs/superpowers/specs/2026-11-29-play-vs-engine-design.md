# Play vs engine — design

Date: 2026-11-29. Status: approved by the owner.

## Goal

A "Chess" page in the LearnHarness sidebar where the learner plays a full game
against Stockfish at a chosen rating, like playing a bot on Chess.com. Every
learner move gets a quality badge; mistakes get a short model-written comment;
the finished game gets a review. Existing lesson features (`chess_show`, move
questions, practice tasks) stay as they are.

## User flow

1. **Setup.** Color (white / black / random), opponent rating slider 400–2800
   (step 100, default 1200), "Play".
2. **Game.** Board on the left (the existing `createBoard`, click/drag moves,
   animation). Panel on the right: move list with badges, comment feed, and
   buttons Hint, Take back, Resign, New game.
   - Badges for learner moves: best, good, inaccuracy, mistake, blunder.
   - On a mistake or blunder the model writes 1–2 sentences into the feed.
   - Hint highlights the best move's from-square and draws an arrow.
   - Hints and take-backs used are counted and shown in the review.
3. **Review** (after mate, stalemate, draw or resignation): accuracy % for both
   sides, an evaluation graph (inline SVG line), three key moments (largest
   win-chance drops of the learner), a model-written summary and an
   explanation per key moment. Clicking a moment or a move sets the board to
   that position. Ends with a suggestion: raise / keep / lower the rating.
4. **Resume.** An unfinished game is saved; reopening the page continues it.

## Architecture

```
frontend (main.ts)                       backend (backend.ts)
 registerView("play")  ── ctx.call ──►   handle("play.*")
 action placed in sidebar                 game store  (dataDirectory/games/*.json)
 view/play.ts  (setup, game, review)      engine process (stockfish WASM, UCI)
 view/board.ts (reused)                   ctx.inference.complete  (comments)
          ◄── ctx.events.emit("play.update") ── progress / comment ready
```

### New units

| File | Purpose |
| --- | --- |
| `src/play/uci.ts` | Spawns the Stockfish lite single-threaded WASM build as a child Node process, speaks UCI over stdin/stdout, one request at a time (queue), restarts on crash. API: `analyse(fen, {depth, multipv})`, `bestMove(fen, {elo})`. |
| `src/play/strength.ts` | Pure. Chooses the bot move: `elo >= 1320` → Stockfish `UCI_LimitStrength`/`UCI_Elo`; below → MultiPV 5 at low depth, pick by softmax over win chance with a temperature that grows as rating drops. |
| `src/play/judge.ts` | Pure. Win chance 0–100 from centipawns (Lichess formula), move classification by the drop in the mover's win chance (Lichess thresholds: inaccuracy ≥ 5, mistake ≥ 10, blunder ≥ 15 points; best = engine's top move), per-move accuracy (Lichess formula), game accuracy (mean of the arithmetic and harmonic means of move accuracies), key-moment selection, rating suggestion. |
| `src/play/game.ts` | Game state and its JSON file: id, color, elo, moves (SAN + eval + class + comment), hints/takebacks used, result, review. Validates moves with chess.js. |
| `src/play/coach.ts` | Builds the model prompts (move comment, review summary, key moments) and calls `ctx.inference.complete`. Answers in the app language. |
| `src/play/service.ts` | Backend operations: `play.current`, `play.new`, `play.move`, `play.hint`, `play.takeback`, `play.resign`, `play.review`, `play.retryComment`. Emits `play.update` events. |
| `src/view/play.ts` | The page: setup, game and review screens. |

Settings: one row, "Comment model" (`ctx.ui.mountModelPicker`). When none is
picked, the host's cheap slot (`catalog().slots.cheap`) is used, as the
Statistics plugin does. Without any model, badges work and the feed shows
where to pick one.

### Engine

- npm `stockfish` 19 (GPL-3.0). Only the lite single-threaded build is copied
  into `dist/engine/` by `scripts/build.mjs`, with its license. It runs as a
  separate process, so the plugin code stays MIT; THIRD-PARTY.md lists it.
- Every position of the game is analysed once at depth 12 as it appears
  (about 0.4 s each). The eval before a learner move is the eval cached
  after the previous bot move, so a turn costs two analyses plus the bot move.
- Review reuses those evals, fills any gap, then makes one model call.
- The server already runs under `ELECTRON_RUN_AS_NODE=1`, so spawning
  `process.execPath` with the engine file starts plain Node.

### Data flow of one learner move

1. Frontend sends `play.move {gameId, from, to, promotion}`.
2. Backend validates, evaluates before/after, classifies, saves, picks and
   plays the bot reply, saves, returns the updated game.
3. If the class is mistake or blunder and a model is set, backend asks the
   model in the background and emits `play.update` when the comment is ready.

## Errors

- Engine crash: the process restarts, the pending request is retried once,
  the game file is untouched. A second failure returns an error the page shows
  with a Retry button.
- Model failure: the badge stays; the comment slot shows "Could not get a
  comment" with Retry (`play.retryComment`).
- Review interrupted (page closed, app restarted): progress is saved per move;
  `play.review` resumes from the first unanalysed position.
- Illegal move from the frontend: rejected, the page re-renders the saved game.

## Testing

- `tests/judge.test.ts`: win chance, classification thresholds, accuracy,
  key moments, rating suggestion.
- `tests/strength.test.ts`: low ratings pick worse moves more often (seeded
  random), high ratings use `UCI_Elo`.
- `tests/uci.test.ts`: spawns the real engine, gets a legal best move from the
  start position and a mate-in-one.
- Manual: install into LearnHarness, play a game at 800, take back, use a hint,
  resign, open the review.

## Out of scope

Clock, a list of past games in the UI (games are saved as files), "Review with
the teacher" hand-off to a lesson, named bot personalities.
