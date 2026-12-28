import { STARTING_FEN, applyClockTick } from "./game-logic";
import { mutateGame, type MutateResult } from "./store";
import type { GameState, PlayerSlot } from "./types";

export const MAIN_GAME_ID = "main";
export const MAIN_BASE_TIME_MS = 15 * 60 * 1000;

/** Throttle Redis heartbeat writes to at most once every 25s per player. */
export const HEARTBEAT_WRITE_INTERVAL_MS = 25 * 1000;

/** Free an idle seat if no player has started or if game ended. */
export const IDLE_SEAT_TIMEOUT_MS = 2 * 60 * 1000;

/** If a player vanishes completely mid-game (after moves started), forfeit them after 3 min. */
export const MIDGAME_ABANDON_TIMEOUT_MS = 3 * 60 * 1000;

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
 * Releases stale/abandoned seats and updates timeout state in place.
 * Returns whether game state changed meaningfully (requiring a version bump).
 */
export function maintainMainGame(game: GameState, now: number): boolean {
  let changed = false;

  // First check clock timeout
  if (applyClockTick(game, now)) {
    changed = true;
  }

  const whiteIdle = game.white
    ? now - getSlotLastSeen(game.white) >= IDLE_SEAT_TIMEOUT_MS
    : false;
  const blackIdle = game.black
    ? now - getSlotLastSeen(game.black) >= IDLE_SEAT_TIMEOUT_MS
    : false;

  const isOver = game.status !== "waiting" && game.status !== "playing";

  // Both players disappeared -> clean board for next pair of visitors
  if ((game.white || game.black) && (!game.white || whiteIdle) && (!game.black || blackIdle)) {
    const anyHadSeat = Boolean(game.white || game.black);
    if (anyHadSeat && (game.moves.length === 0 || isOver || (whiteIdle && blackIdle))) {
      game.white = null;
      game.black = null;
      resetBoardState(game, false);
      return true;
    }
  }

  // In waiting state or before move 1: release whichever single seat is AFK
  if (game.status === "waiting" || (game.status === "playing" && game.moves.length === 0)) {
    if (whiteIdle) {
      game.white = null;
      changed = true;
    }
    if (blackIdle) {
      game.black = null;
      changed = true;
    }
    if (changed && (!game.white || !game.black)) {
      game.status = "waiting";
    }
    return changed;
  }

  // Mid-game: if one player disappears completely for 3+ min, end by abandonment
  if (game.status === "playing" && game.moves.length > 0) {
    const whiteAbandoned = game.white
      ? now - getSlotLastSeen(game.white) >= MIDGAME_ABANDON_TIMEOUT_MS
      : false;
    const blackAbandoned = game.black
      ? now - getSlotLastSeen(game.black) >= MIDGAME_ABANDON_TIMEOUT_MS
      : false;

    if (whiteAbandoned && blackAbandoned) {
      game.white = null;
      game.black = null;
      resetBoardState(game, false);
      return true;
    }
    if (whiteAbandoned) {
      game.status = "resigned";
      game.winner = "b";
      game.white = null;
      game.lastClockUpdateAt = now;
      return true;
    }
    if (blackAbandoned) {
      game.status = "resigned";
      game.winner = "w";
      game.black = null;
      game.lastClockUpdateAt = now;
      return true;
    }
  }

  // Finished game: release whichever seat has been idle so someone new can play
  if (isOver) {
    if (whiteIdle) {
      game.white = null;
      changed = true;
    }
    if (blackIdle) {
      game.black = null;
      changed = true;
    }
    if (changed && (!game.white || !game.black)) {
      resetBoardState(game, false);
    }
  }

  return changed;
}

/**
 * Touches a seated player's heartbeat timestamp if it's older than the throttle interval.
 * Returns true if the game object was modified.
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
