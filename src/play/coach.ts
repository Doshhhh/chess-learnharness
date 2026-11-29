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
