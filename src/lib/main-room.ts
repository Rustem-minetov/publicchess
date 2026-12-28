import { STARTING_FEN, applyClockTick } from "./game-logic";
import { mutateGame, type MutateResult } from "./store";
import type { GameState, PieceColor, PlayerSlot } from "./types";

export const MAIN_GAME_ID = "main";
export const MAIN_BASE_TIME_MS = 15 * 60 * 1000;
export const PLAYER_COOKIE_NAME = "publicchess_token";

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  Pragma: "no-cache",
} as const;

/** Throttle Redis heartbeat writes to at most once every 30s per player. */
export const HEARTBEAT_WRITE_INTERVAL_MS = 30 * 1000;

export function createMainGame(now = Date.now()): GameState {
  return {
    id: MAIN_GAME_ID,
    version: 1,
    createdAt: now,
    baseTimeMs: MAIN_BASE_TIME_MS,
    incrementMs: 0,
    fen: STARTING_FEN,
    pgn: "",
    moves: [],
    lastMove: null,
    turn: "w",
    status: "waiting",
    winner: null,
    whiteTimeMs: MAIN_BASE_TIME_MS,
    blackTimeMs: MAIN_BASE_TIME_MS,
    lastClockUpdateAt: null,
    white: null,
    black: null,
    drawOffer: null,
    rematchGameId: null,
    creatorToken: MAIN_GAME_ID,
  };
}

function getSlotLastSeen(slot: PlayerSlot | null): number {
  if (!slot) return 0;
  return slot.lastSeenAt || slot.joinedAt || 0;
}

export function resetBoardState(game: GameState, swapColors: boolean) {
  if (swapColors) {
    const oldWhite = game.white;
    game.white = game.black;
    game.black = oldWhite;
  }
  game.fen = STARTING_FEN;
  game.pgn = "";
  game.moves = [];
  game.lastMove = null;
  game.turn = "w";
  game.status = game.white && game.black ? "playing" : "waiting";
  game.winner = null;
  game.whiteTimeMs = game.baseTimeMs;
  game.blackTimeMs = game.baseTimeMs;
  game.lastClockUpdateAt = null;
  game.drawOffer = null;
  game.rematchGameId = null;
}

/**
 * Only checks clock timeouts. Seated players stay in the match across refreshes
 * and temporary disconnects until they explicitly leave or the game ends.
 */
export function maintainMainGame(game: GameState, now: number): boolean {
  return applyClockTick(game, now);
}

/**
 * Removes a player who explicitly chose to leave.
 * - If a game is in progress (moves made), they forfeit so the opponent wins.
 * - Otherwise their seat is simply freed for the next visitor.
 */
export function leavePlayerSeat(game: GameState, color: PieceColor, now: number) {
  const isPlayingWithMoves = game.status === "playing" && game.moves.length > 0;

  if (isPlayingWithMoves) {
    game.status = "resigned";
    game.winner = color === "w" ? "b" : "w";
    game.lastClockUpdateAt = now;
  }

  if (color === "w") {
    game.white = null;
  } else {
    game.black = null;
  }

  if (!isPlayingWithMoves) {
    // If game hasn't started yet or already ended, clean board when leaving
    if (game.status === "playing" || game.status === "waiting") {
      game.status = "waiting";
      game.fen = STARTING_FEN;
      game.pgn = "";
      game.moves = [];
      game.lastMove = null;
      game.turn = "w";
      game.whiteTimeMs = game.baseTimeMs;
      game.blackTimeMs = game.baseTimeMs;
      game.lastClockUpdateAt = null;
    } else if (!game.white && !game.black) {
      resetBoardState(game, false);
    }
  }
}

export function extractTokenFromRequest(
  req: Request,
  bodyToken?: unknown
): string | null {
  if (typeof bodyToken === "string" && bodyToken.length > 0 && bodyToken.length <= 128) {
    return bodyToken;
  }
  const headerToken = req.headers.get("x-player-token");
  if (headerToken && headerToken.length <= 128) {
    return headerToken;
  }
  const cookieHeader = req.headers.get("cookie") || "";
  const match = cookieHeader.match(
    new RegExp(`(?:^|;\\s*)${PLAYER_COOKIE_NAME}=([^;]+)`)
  );
  if (match && match[1]) {
    try {
      const decoded = decodeURIComponent(match[1]);
      if (decoded.length <= 128) return decoded;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Touches a seated player's heartbeat timestamp if it's older than the throttle interval.
 */
export function touchPlayerHeartbeat(
  game: GameState,
  token: string | null | undefined,
  now: number
): boolean {
  if (!token) return false;
  const slot =
    game.white?.token === token
      ? game.white
      : game.black?.token === token
        ? game.black
        : null;
  if (!slot) return false;

  if (now - getSlotLastSeen(slot) >= HEARTBEAT_WRITE_INTERVAL_MS) {
    slot.lastSeenAt = now;
    return true;
  }
  return false;
}

export async function mutateMainGame<T>(
  mutator: (
    game: GameState,
    now: number
  ) => { changed: boolean; bumpVersion?: boolean; result: T }
): Promise<MutateResult<T>> {
  return mutateGame(MAIN_GAME_ID, createMainGame, mutator);
}
