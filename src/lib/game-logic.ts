import { Chess } from "chess.js";
import type { GameState, GameStatus, MoveRecord, PieceColor, PublicGameState } from "./types";
import { getStorageMode } from "./store";

export const STARTING_FEN = new Chess().fen();

/**
 * Reconstructs a Chess instance with full move history so repetition draws
 * (threefold repetition) and full PGN generation work accurately.
 */
export function replayMoves(
  moves: Pick<MoveRecord, "san">[],
  fallbackFen?: string
): Chess {
  const chess = new Chess();
  if (!Array.isArray(moves) || moves.length === 0) {
    return fallbackFen ? new Chess(fallbackFen) : chess;
  }
  try {
    for (const record of moves) {
      chess.move(record.san);
    }
    if (fallbackFen && chess.fen() !== fallbackFen) {
      return new Chess(fallbackFen);
    }
    return chess;
  } catch {
    return fallbackFen ? new Chess(fallbackFen) : new Chess();
  }
}
export const NEXT_MATCH_DELAY_MS = 5 * 1000;
/** Show connection warning after 15s without a heartbeat during an active game. */
export const DISCONNECT_DETECT_MS = 15 * 1000;
/** Grace period after warning before auto-forfeit (15 seconds countdown). */
export const DISCONNECT_GRACE_MS = 15 * 1000;
export const DISCONNECT_TOTAL_MS = DISCONNECT_DETECT_MS + DISCONNECT_GRACE_MS;

export function isFinishedStatus(status: GameStatus): boolean {
  return status !== "waiting" && status !== "playing";
}

export function oppositeColor(color: PieceColor): PieceColor {
  return color === "w" ? "b" : "w";
}

/**
 * Updates the active player's remaining clock time in place.
 * Clock only starts ticking after the first move is played,
 * so neither player loses time waiting for the link to load.
 * Returns true if the game state changed (e.g., timeout occurred).
 */
export function applyClockTick(game: GameState, now: number): boolean {
  if (game.status !== "playing") return false;
  if (game.moves.length === 0 || game.lastClockUpdateAt === null) {
    return false;
  }

  const elapsed = Math.max(0, now - game.lastClockUpdateAt);
  if (elapsed === 0) return false;

  if (game.turn === "w") {
    const nextTime = game.whiteTimeMs - elapsed;
    if (nextTime <= 0) {
      game.whiteTimeMs = 0;
      game.status = "timeout";
      game.winner = "b";
      game.drawOffer = null;
      game.takebackOffer = null;
      game.lastClockUpdateAt = now;
      game.finishedAt = now;
      return true;
    }
    return false;
  } else {
    const nextTime = game.blackTimeMs - elapsed;
    if (nextTime <= 0) {
      game.blackTimeMs = 0;
      game.status = "timeout";
      game.winner = "w";
      game.drawOffer = null;
      game.takebackOffer = null;
      game.lastClockUpdateAt = now;
      game.finishedAt = now;
      return true;
    }
    return false;
  }
}

export function getLiveClocks(
  game: GameState,
  now: number
): { whiteTimeMs: number; blackTimeMs: number } {
  let whiteTimeMs = game.whiteTimeMs;
  let blackTimeMs = game.blackTimeMs;

  if (
    game.status === "playing" &&
    game.moves.length > 0 &&
    game.lastClockUpdateAt !== null
  ) {
    const elapsed = Math.max(0, now - game.lastClockUpdateAt);
    if (game.turn === "w") {
      whiteTimeMs = Math.max(0, whiteTimeMs - elapsed);
    } else {
      blackTimeMs = Math.max(0, blackTimeMs - elapsed);
    }
  }

  return { whiteTimeMs, blackTimeMs };
}

export function getViewerRole(
  game: GameState,
  token?: string | null
): PieceColor | "spectator" | null {
  if (token) {
    if (game.white?.token === token) return "w";
    if (game.black?.token === token) return "b";
    if (game.queue?.some((p) => p.token === token)) return "spectator";
  }
  if (game.white && game.black) return "spectator";
  if (isFinishedStatus(game.status)) return "spectator";
  return null;
}

export function toPublicGame(
  game: GameState,
  viewerToken?: string | null,
  now = Date.now()
): PublicGameState {
  const clocks = getLiveClocks(game, now);
  const queue = Array.isArray(game.queue) ? game.queue : [];
  const queueIndex = viewerToken
    ? queue.findIndex((p) => p.token === viewerToken)
    : -1;
  const nextMatchAt =
    isFinishedStatus(game.status) &&
    typeof game.finishedAt === "number" &&
    queue.length > 0
      ? game.finishedAt + NEXT_MATCH_DELAY_MS
      : null;

  return {
    id: game.id,
    version: game.version,
    createdAt: game.createdAt,
    baseTimeMs: game.baseTimeMs,
    incrementMs: game.incrementMs,
    fen: game.fen,
    pgn: game.pgn,
    moves: game.moves,
    lastMove: game.lastMove,
    turn: game.turn,
    status: game.status,
    winner: game.winner,
    endReason: game.endReason ?? null,
    whiteTimeMs: clocks.whiteTimeMs,
    blackTimeMs: clocks.blackTimeMs,
    lastClockUpdateAt: game.lastClockUpdateAt,
    whiteName: game.white?.name ?? null,
    blackName: game.black?.name ?? null,
    hasWhite: Boolean(game.white),
    hasBlack: Boolean(game.black),
    drawOffer: game.drawOffer,
    takebackOffer: game.status === "playing" ? (game.takebackOffer ?? null) : null,
    rematchGameId: game.rematchGameId,
    you: getViewerRole(game, viewerToken),
    spectatorCount: queue.length,
    queuePosition: queueIndex >= 0 ? queueIndex + 1 : null,
    nextMatchAt,
    disconnectedSide:
      game.status === "playing" ? (game.disconnectedSide ?? null) : null,
    disconnectForfeitAt:
      game.status === "playing" ? (game.disconnectForfeitAt ?? null) : null,
    serverTime: now,
    storageMode: getStorageMode(),
  };
}

export function formatClock(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((safe % 1000) / 100);

  if (safe < 20000) {
    return `${minutes}:${seconds.toString().padStart(2, "0")}.${tenths}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
};

const START_COUNTS: Record<string, number> = {
  p: 8,
  n: 2,
  b: 2,
  r: 2,
  q: 1,
};

export interface MaterialInfo {
  capturedByWhite: string[]; // black pieces captured by white
  capturedByBlack: string[]; // white pieces captured by black
  whiteAdvantage: number;
  blackAdvantage: number;
}

export function getMaterialInfo(fen: string): MaterialInfo {
  const placement = fen.split(" ")[0] || "";
  const whiteCounts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };
  const blackCounts: Record<string, number> = { p: 0, n: 0, b: 0, r: 0, q: 0 };

  for (const ch of placement) {
    const lower = ch.toLowerCase();
    if (!(lower in START_COUNTS)) continue;
    if (ch === lower) {
      blackCounts[lower] += 1;
    } else {
      whiteCounts[lower] += 1;
    }
  }

  const order = ["q", "r", "b", "n", "p"];
  const capturedByWhite: string[] = [];
  const capturedByBlack: string[] = [];

  let whiteMaterial = 0;
  let blackMaterial = 0;

  for (const p of order) {
    whiteMaterial += whiteCounts[p] * PIECE_VALUES[p];
    blackMaterial += blackCounts[p] * PIECE_VALUES[p];

    const missingBlack = Math.max(0, START_COUNTS[p] - blackCounts[p]);
    const missingWhite = Math.max(0, START_COUNTS[p] - whiteCounts[p]);

    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(`b${p}`);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(`w${p}`);
  }

  const diff = whiteMaterial - blackMaterial;
  return {
    capturedByWhite,
    capturedByBlack,
    whiteAdvantage: diff > 0 ? diff : 0,
    blackAdvantage: diff < 0 ? Math.abs(diff) : 0,
  };
}

