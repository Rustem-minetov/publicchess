import {
  DISCONNECT_DETECT_MS,
  DISCONNECT_TOTAL_MS,
  NEXT_MATCH_DELAY_MS,
  STARTING_FEN,
  applyClockTick,
  isFinishedStatus,
  oppositeColor,
  replayMoves,
} from "./game-logic";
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

/** Throttle Redis heartbeat writes to at most once every 5s for seated players. */
export const PLAYER_HEARTBEAT_WRITE_INTERVAL_MS = 5 * 1000;
/** Throttle Redis heartbeat writes to at most once every 15s for queued spectators. */
export const HEARTBEAT_WRITE_INTERVAL_MS = 15 * 1000;
/** Drop inactive spectators from the queue after 45s without a heartbeat. */
export const SPECTATOR_TTL_MS = 45 * 1000;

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
    endReason: null,
    whiteTimeMs: MAIN_BASE_TIME_MS,
    blackTimeMs: MAIN_BASE_TIME_MS,
    lastClockUpdateAt: null,
    white: null,
    black: null,
    queue: [],
    finishedAt: null,
    disconnectedSide: null,
    disconnectForfeitAt: null,
    drawOffer: null,
    takebackOffer: null,
    rematchGameId: null,
    creatorToken: MAIN_GAME_ID,
  };
}

function getSlotLastSeen(slot: PlayerSlot | null): number {
  if (!slot) return 0;
  return slot.lastSeenAt || slot.joinedAt || 0;
}

export function isSlotActive(slot: PlayerSlot | null, now: number): boolean {
  if (!slot) return false;
  return now - getSlotLastSeen(slot) <= SPECTATOR_TTL_MS;
}

export function ensureQueue(game: GameState): PlayerSlot[] {
  if (!Array.isArray(game.queue)) {
    game.queue = [];
  }
  return game.queue;
}

export function resetBoardState(
  game: GameState,
  swapColors: boolean,
  now?: number
) {
  if (typeof now === "number") {
    if (game.white && !isSlotActive(game.white, now)) {
      game.white = null;
    }
    if (game.black && !isSlotActive(game.black, now)) {
      game.black = null;
    }
  }
  if (swapColors) {
    const oldWhite = game.white;
    game.white = game.black;
    game.black = oldWhite;
  }
  if (game.white) game.white.name = "белые";
  if (game.black) game.black.name = "чёрные";
  game.fen = STARTING_FEN;
  game.pgn = "";
  game.moves = [];
  game.lastMove = null;
  game.turn = "w";
  game.status = game.white && game.black ? "playing" : "waiting";
  game.winner = null;
  game.endReason = null;
  game.whiteTimeMs = game.baseTimeMs;
  game.blackTimeMs = game.baseTimeMs;
  game.lastClockUpdateAt = null;
  game.finishedAt = null;
  game.disconnectedSide = null;
  game.disconnectForfeitAt = null;
  game.drawOffer = null;
  game.takebackOffer = null;
  game.rematchGameId = null;
}

function pruneStaleQueue(game: GameState, now: number): boolean {
  const queue = ensureQueue(game);
  const before = queue.length;
  const seenTokens = new Set<string>();
  if (game.white) seenTokens.add(game.white.token);
  if (game.black) seenTokens.add(game.black.token);

  game.queue = queue.filter((slot) => {
    if (!slot || !slot.token) return false;
    if (seenTokens.has(slot.token)) return false;
    if (now - getSlotLastSeen(slot) > SPECTATOR_TTL_MS) return false;
    seenTokens.add(slot.token);
    return true;
  });

  return game.queue.length !== before;
}

/**
 * Rotates the next two queued players onto the board once the finished match
 * cooldown expires. The pair that just finished moves to the back of the queue.
 */
function advanceToNextMatch(game: GameState, now: number): boolean {
  const queue = ensureQueue(game).filter((slot) => isSlotActive(slot, now));
  game.queue = queue;
  if (!isFinishedStatus(game.status)) return false;
  if (typeof game.finishedAt !== "number") return false;
  if (queue.length === 0) return false;
  if (now < game.finishedAt + NEXT_MATCH_DELAY_MS) return false;

  const oldWhite = game.white;
  const oldBlack = game.black;
  const nextQueue = [...queue];

  // Don't re-queue a player who just forfeited due to disconnect or stopped responding
  const whiteDisconnectedOut =
    game.endReason === "disconnect" && game.winner === "b";
  const blackDisconnectedOut =
    game.endReason === "disconnect" && game.winner === "w";

  const keepWhite = Boolean(
    oldWhite && !whiteDisconnectedOut && isSlotActive(oldWhite, now)
  );
  const keepBlack = Boolean(
    oldBlack && !blackDisconnectedOut && isSlotActive(oldBlack, now)
  );

  // If only one active player remained (e.g. opponent left or closed tab) and
  // 1 player is waiting, keep the remaining player's color instead of swapping them.
  if (queue.length === 1 && keepWhite !== keepBlack) {
    const challenger = queue.shift()!;
    challenger.lastSeenAt = now;
    if (keepWhite && oldWhite) {
      oldWhite.lastSeenAt = now;
      game.white = oldWhite;
      game.black = challenger;
    } else if (keepBlack && oldBlack) {
      oldBlack.lastSeenAt = now;
      game.white = challenger;
      game.black = oldBlack;
    }
    game.queue = queue;
    resetBoardState(game, false);
    return true;
  }

  if (keepWhite && oldWhite) {
    oldWhite.lastSeenAt = now;
    nextQueue.push(oldWhite);
  }
  if (keepBlack && oldBlack) {
    oldBlack.lastSeenAt = now;
    nextQueue.push(oldBlack);
  }

  if (nextQueue.length >= 2) {
    const newWhite = nextQueue.shift()!;
    const newBlack = nextQueue.shift()!;
    newWhite.name = "белые";
    newWhite.lastSeenAt = now;
    newBlack.name = "чёрные";
    newBlack.lastSeenAt = now;
    game.white = newWhite;
    game.black = newBlack;
    game.queue = nextQueue;
    resetBoardState(game, false);
    return true;
  }

  const sole = nextQueue.shift() ?? null;
  if (sole) {
    sole.name = "белые";
    sole.lastSeenAt = now;
  }
  game.white = sole;
  game.black = null;
  game.queue = [];
  resetBoardState(game, false);
  return true;
}

function checkDisconnectTimeout(game: GameState, now: number): boolean {
  if (game.status !== "playing" || !game.white || !game.black) {
    if (game.disconnectedSide || game.disconnectForfeitAt) {
      game.disconnectedSide = null;
      game.disconnectForfeitAt = null;
      return true;
    }
    return false;
  }

  const whiteLastSeen = getSlotLastSeen(game.white);
  const blackLastSeen = getSlotLastSeen(game.black);
  const whiteSilentMs = Math.max(0, now - whiteLastSeen);
  const blackSilentMs = Math.max(0, now - blackLastSeen);

  const whiteForfeitAt = whiteLastSeen + DISCONNECT_TOTAL_MS;
  const blackForfeitAt = blackLastSeen + DISCONNECT_TOTAL_MS;

  // Auto-forfeit the player who has been disconnected past the grace window
  if (whiteSilentMs >= DISCONNECT_TOTAL_MS || blackSilentMs >= DISCONNECT_TOTAL_MS) {
    const loser: PieceColor =
      whiteForfeitAt <= blackForfeitAt ? "w" : "b";
    game.status = "resigned";
    game.winner = oppositeColor(loser);
    game.endReason = "disconnect";
    game.drawOffer = null;
    game.takebackOffer = null;
    game.lastClockUpdateAt = now;
    game.finishedAt = now;
    game.disconnectedSide = null;
    game.disconnectForfeitAt = null;
    return true;
  }

  // Show live connection warning & countdown when a player goes quiet
  const whiteWarn = whiteSilentMs >= DISCONNECT_DETECT_MS;
  const blackWarn = blackSilentMs >= DISCONNECT_DETECT_MS;

  if (whiteWarn || blackWarn) {
    const side: PieceColor =
      whiteWarn && blackWarn
        ? whiteLastSeen <= blackLastSeen
          ? "w"
          : "b"
        : whiteWarn
          ? "w"
          : "b";
    const forfeitAt = side === "w" ? whiteForfeitAt : blackForfeitAt;
    if (
      game.disconnectedSide !== side ||
      game.disconnectForfeitAt !== forfeitAt
    ) {
      game.disconnectedSide = side;
      game.disconnectForfeitAt = forfeitAt;
      return true;
    }
    return false;
  }

  if (game.disconnectedSide || game.disconnectForfeitAt) {
    game.disconnectedSide = null;
    game.disconnectForfeitAt = null;
    return true;
  }

  return false;
}

/**
 * Checks clock timeouts, disconnect grace timers, prunes inactive queued spectators,
 * and automatically starts the next match when the previous pair finishes.
 */
export function maintainMainGame(game: GameState, now: number): boolean {
  ensureQueue(game);
  let changed = false;

  if (applyClockTick(game, now)) {
    game.disconnectedSide = null;
    game.disconnectForfeitAt = null;
    changed = true;
  }

  if (checkDisconnectTimeout(game, now)) {
    changed = true;
  }

  if (isFinishedStatus(game.status) && typeof game.finishedAt !== "number") {
    game.finishedAt = game.lastClockUpdateAt || now;
    changed = true;
  }

  if (pruneStaleQueue(game, now)) {
    changed = true;
  }

  if (advanceToNextMatch(game, now)) {
    changed = true;
  }

  return changed;
}

/**
 * Removes a player who explicitly chose to leave.
 * - If a game is in progress (moves made), they forfeit so the opponent wins.
 * - Otherwise their seat is freed (and immediately filled from the queue if waiting).
 */
export function leavePlayerSeat(game: GameState, color: PieceColor, now: number) {
  const queue = ensureQueue(game);
  const isPlayingWithMoves = game.status === "playing" && game.moves.length > 0;

  if (isPlayingWithMoves) {
    game.status = "resigned";
    game.winner = color === "w" ? "b" : "w";
    game.endReason = "left";
    game.drawOffer = null;
    game.takebackOffer = null;
    game.lastClockUpdateAt = now;
    game.finishedAt = now;
    game.disconnectedSide = null;
    game.disconnectForfeitAt = null;
  }

  if (color === "w") {
    game.white = null;
  } else {
    game.black = null;
  }

  if (!isPlayingWithMoves) {
    if (game.status === "playing" || game.status === "waiting") {
      // Fill the open seat immediately if someone is waiting in queue
      if (queue.length > 0) {
        const nextPlayer = queue.shift()!;
        nextPlayer.lastSeenAt = now;
        if (color === "w") {
          nextPlayer.name = "белые";
          game.white = nextPlayer;
        } else {
          nextPlayer.name = "чёрные";
          game.black = nextPlayer;
        }
      }
      if (game.white) game.white.lastSeenAt = now;
      if (game.black) game.black.lastSeenAt = now;
      resetBoardState(game, false);
    } else if (!game.white && !game.black && queue.length === 0) {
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
 * Touches a seated player's or queued spectator's heartbeat timestamp.
 * Immediately clears any active disconnect warning when the player returns.
 */
export function touchPlayerHeartbeat(
  game: GameState,
  token: string | null | undefined,
  now: number
): { changed: boolean; bumpVersion: boolean } {
  if (!token) return { changed: false, bumpVersion: false };

  const seatedColor: PieceColor | null =
    game.white?.token === token
      ? "w"
      : game.black?.token === token
        ? "b"
        : null;

  if (seatedColor) {
    const slot = seatedColor === "w" ? game.white! : game.black!;
    const wasDisconnected =
      game.status === "playing" && game.disconnectedSide === seatedColor;

    if (wasDisconnected) {
      slot.lastSeenAt = now;
      game.disconnectedSide = null;
      game.disconnectForfeitAt = null;
      return { changed: true, bumpVersion: true };
    }

    if (now - getSlotLastSeen(slot) >= PLAYER_HEARTBEAT_WRITE_INTERVAL_MS) {
      slot.lastSeenAt = now;
      return { changed: true, bumpVersion: false };
    }
    return { changed: false, bumpVersion: false };
  }

  const queue = ensureQueue(game);
  const queuedSlot = queue.find((p) => p.token === token) ?? null;
  if (!queuedSlot) return { changed: false, bumpVersion: false };

  if (now - getSlotLastSeen(queuedSlot) >= HEARTBEAT_WRITE_INTERVAL_MS) {
    queuedSlot.lastSeenAt = now;
    return { changed: true, bumpVersion: false };
  }
  return { changed: false, bumpVersion: false };
}

/**
 * Accepts a pending takeback offer by undoing back to the requester's last move
 * (1 ply if the requester moved last, 2 plies if the opponent already replied).
 */
export function applyTakeback(game: GameState, requester: PieceColor, now: number): boolean {
  const lastIndex = [...game.moves]
    .map((m) => m.color)
    .lastIndexOf(requester);
  if (lastIndex < 0) {
    game.takebackOffer = null;
    return false;
  }

  game.moves = game.moves.slice(0, lastIndex);
  const chess = replayMoves(game.moves);
  game.fen = chess.fen();
  game.pgn = game.moves.length > 0 ? chess.pgn() : "";
  game.turn = chess.turn();
  const prevMove = game.moves[game.moves.length - 1] ?? null;
  game.lastMove = prevMove ? { from: prevMove.from, to: prevMove.to } : null;
  game.lastClockUpdateAt = game.moves.length > 0 ? now : null;
  game.takebackOffer = null;
  game.drawOffer = null;
  return true;
}

export async function mutateMainGame<T>(
  mutator: (
    game: GameState,
    now: number
  ) => { changed: boolean; bumpVersion?: boolean; result: T }
): Promise<MutateResult<T>> {
  return mutateGame(MAIN_GAME_ID, createMainGame, mutator);
}
