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
