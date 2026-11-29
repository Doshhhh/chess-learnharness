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
