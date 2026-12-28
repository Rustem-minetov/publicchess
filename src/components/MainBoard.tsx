"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Chess } from "chess.js";
import { ChessBoard, type PremoveData } from "./ChessBoard";
import { formatClock, oppositeColor } from "@/lib/game-logic";
import { playSound, unlockAndPreloadSounds } from "@/lib/sounds";
import type { PieceColor, PublicGameState } from "@/lib/types";

const TOKEN_KEY = "publicchess:main_token";
const COOKIE_NAME = "publicchess_token";

interface JoinResponse {
  game?: PublicGameState;
  token?: string | null;
  role?: PieceColor | "spectator";
}

function readStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const ls = localStorage.getItem(TOKEN_KEY);
    if (ls) return ls;
  } catch {
    // ignore
  }
  const match = document.cookie.match(
    new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`)
  );
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  return null;
}

function persistToken(token: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
      document.cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; path=/; max-age=${60 * 60 * 24 * 7}; SameSite=Lax`;
    } else {
      localStorage.removeItem(TOKEN_KEY);
      document.cookie = `${COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
    }
  } catch {
    // ignore
  }
}

// Single-flight guard so React Strict Mode double-mount in dev
// cannot claim both White and Black from a single tab.
let inFlightJoin: Promise<JoinResponse> | null = null;

function joinMainRoom(existingToken: string | null): Promise<JoinResponse> {
  if (inFlightJoin) return inFlightJoin;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (existingToken) {
    headers["x-player-token"] = existingToken;
  }

  inFlightJoin = fetch("/api/games/main", {
    method: "POST",
    headers,
    body: JSON.stringify({ token: existingToken || undefined }),
    cache: "no-store",
  })
    .then(async (res) => {
      if (!res.ok) throw new Error("Join failed");
      return (await res.json()) as JoinResponse;
    })
    .finally(() => {
      setTimeout(() => {
        inFlightJoin = null;
      }, 300);
    });

  return inFlightJoin;
}

function formatDisconnectCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function MainBoard() {
  const [game, setGame] = useState<PublicGameState | null>(null);
  const [premove, setPremove] = useState<PremoveData | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [clocks, setClocks] = useState({
    white: 15 * 60 * 1000,
    black: 15 * 60 * 1000,
  });
  const [nextMatchSeconds, setNextMatchSeconds] = useState<number | null>(null);
  const [disconnectSeconds, setDisconnectSeconds] = useState<number | null>(null);

  const tokenRef = useRef<string | null>(null);
  const versionRef = useRef<number | null>(null);
  const createdAtRef = useRef<number | null>(null);
  const roleRef = useRef<PieceColor | "spectator" | null>(null);
  const statusRef = useRef<string | null>(null);
  const movingRef = useRef(false);
  const premoveExecutingRef = useRef(false);
  const explicitlyLeftRef = useRef(false);
  const rejoiningRef = useRef(false);
  const joinedRef = useRef(false);
  const lastRejoinAttemptRef = useRef(0);
  const nextMatchLocalRef = useRef<number | null>(null);
  const disconnectForfeitLocalRef = useRef<number | null>(null);
  const hasQueueRef = useRef(false);
  const clockSyncRef = useRef<{
    whiteTimeMs: number;
    blackTimeMs: number;
    turn: PieceColor;
    status: string;
    movesCount: number;
    syncedAtLocal: number;
  } | null>(null);
  const prevMovesCountRef = useRef<number | null>(null);
  const lastSoundMoveCountRef = useRef<number>(0);
  const prevStatusRef = useRef<string | null>(null);
  const [showNoRedisHint, setShowNoRedisHint] = useState(false);

  // Unlock & preload Lichess audio files on first user gesture
  useEffect(() => {
    const unlock = () => unlockAndPreloadSounds();
    window.addEventListener("pointerdown", unlock, { once: true, passive: true });
    window.addEventListener("keydown", unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const applyServerGame = useCallback(
    (next: PublicGameState, force = false) => {
      const isDifferentGameInstance =
        createdAtRef.current !== null && next.createdAt !== createdAtRef.current;

      // Never let a stale out-of-order response revert a newer state of the same instance
      if (
        !force &&
        !isDifferentGameInstance &&
        versionRef.current !== null &&
        next.version < versionRef.current
      ) {
        return;
      }

      const prevRole = roleRef.current;
      createdAtRef.current = next.createdAt;
      versionRef.current = next.version;
      roleRef.current = next.you;
      statusRef.current = next.status;
      hasQueueRef.current = next.spectatorCount > 0;

      if (next.nextMatchAt !== null) {
        const remainingMs = Math.max(0, next.nextMatchAt - next.serverTime);
        nextMatchLocalRef.current = performance.now() + remainingMs;
        setNextMatchSeconds(Math.ceil(remainingMs / 1000));
      } else {
        nextMatchLocalRef.current = null;
        setNextMatchSeconds(null);
      }

      if (next.status === "playing" && next.disconnectForfeitAt !== null) {
        const remainingMs = Math.max(0, next.disconnectForfeitAt - next.serverTime);
        disconnectForfeitLocalRef.current = performance.now() + remainingMs;
        setDisconnectSeconds(Math.ceil(remainingMs / 1000));
      } else {
        disconnectForfeitLocalRef.current = null;
        setDisconnectSeconds(null);
      }

      if (isDifferentGameInstance) {
        setPremove(null);
        setConfirmLeave(false);
        lastSoundMoveCountRef.current = next.moves.length;
      } else if (
        prevRole !== null &&
        prevRole !== next.you
      ) {
        setPremove(null);
        setConfirmLeave(false);
      } else if (
        prevMovesCountRef.current !== null &&
        prevMovesCountRef.current > 0 &&
        next.moves.length === 0
      ) {
        setPremove(null);
        setConfirmLeave(false);
      }

      if (
        typeof window !== "undefined" &&
        next.storageMode === "memory" &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1"
      ) {
        setShowNoRedisHint(true);
      } else {
        setShowNoRedisHint(false);
      }

      clockSyncRef.current = {
        whiteTimeMs: next.whiteTimeMs,
        blackTimeMs: next.blackTimeMs,
        turn: next.turn,
        status: next.status,
        movesCount: next.moves.length,
        syncedAtLocal: performance.now(),
      };
      setClocks({ white: next.whiteTimeMs, black: next.blackTimeMs });

      const prevCount = prevMovesCountRef.current;
      const prevStatus = prevStatusRef.current;

      if (
        (prevStatus === "waiting" && next.status === "playing") ||
        (prevStatus !== null &&
          prevStatus !== "playing" &&
          prevStatus !== "waiting" &&
          next.status === "playing")
      ) {
        playSound("start", true);
      } else if (
        prevStatus === "playing" &&
        next.status !== "playing" &&
        next.status !== "waiting"
      ) {
        playSound("end", true);
      } else if (
        prevCount !== null &&
        next.moves.length > prevCount &&
        next.moves.length > lastSoundMoveCountRef.current
      ) {
        const last = next.moves[next.moves.length - 1];
        if (!last.san.includes("#")) {
          if (last.san.startsWith("O-O")) {
            playSound("castle", true);
          } else if (last.captured) {
            playSound("capture", true);
          } else {
            playSound("move", true);
          }
        }
      }

      if (next.moves.length < lastSoundMoveCountRef.current) {
        lastSoundMoveCountRef.current = next.moves.length;
      } else if (next.moves.length > lastSoundMoveCountRef.current) {
        lastSoundMoveCountRef.current = next.moves.length;
      }
      prevMovesCountRef.current = next.moves.length;
      prevStatusRef.current = next.status;
      setGame(next);
    },
    []
  );

  // Auto-seat on visit (and keep seat across refreshes) + smart visibility-aware polling
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let errorBackoffMs = 0;

    const getPollDelay = () => {
      if (document.visibilityState === "hidden") {
        const isSeated = roleRef.current === "w" || roleRef.current === "b";
        return Math.max(isSeated ? 5000 : 20000, errorBackoffMs);
      }
      if (errorBackoffMs > 0) return errorBackoffMs;
      const status = statusRef.current;
      if (status === "waiting") return 1800;
      if (status && status !== "playing") {
        return hasQueueRef.current ? 1000 : 4000;
      }
      return roleRef.current === "w" || roleRef.current === "b" ? 1000 : 1800;
    };

    const scheduleNext = () => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, getPollDelay());
    };

    const attemptJoin = async (existingToken: string | null) => {
      if (explicitlyLeftRef.current || rejoiningRef.current) return false;
      rejoiningRef.current = true;
      lastRejoinAttemptRef.current = Date.now();
      try {
        const joinData = await joinMainRoom(existingToken);
        if (!active) return false;

        if (joinData.token) {
          persistToken(joinData.token);
          tokenRef.current = joinData.token;
        }

        if (joinData.game) {
          applyServerGame(joinData.game, true);
        }

        joinedRef.current = true;
        errorBackoffMs = 0;
        return true;
      } catch {
        errorBackoffMs = Math.min(15000, (errorBackoffMs || 2000) * 2);
        return false;
      } finally {
        rejoiningRef.current = false;
      }
    };

    const poll = async () => {
      if (!active) return;

      if (movingRef.current) {
        scheduleNext();
        return;
      }

      if (!joinedRef.current && !explicitlyLeftRef.current) {
        await attemptJoin(tokenRef.current);
        scheduleNext();
        return;
      }

      try {
        const params = new URLSearchParams();
        if (versionRef.current !== null && createdAtRef.current !== null) {
          params.set("sinceVersion", String(versionRef.current));
          params.set("sinceCreatedAt", String(createdAtRef.current));
        }
        params.set("_t", String(Date.now()));
        const headers: Record<string, string> = {};
        if (tokenRef.current) {
          headers["x-player-token"] = tokenRef.current;
        }

        const res = await fetch(`/api/games/main?${params.toString()}`, {
          headers,
          cache: "no-store",
        });
        if (!active) return;

        if (res.ok) {
          errorBackoffMs = 0;
          const data = await res.json();
          if (data.game && !movingRef.current) {
            const serverGame = data.game as PublicGameState;
            applyServerGame(serverGame);

            const notSeatedOrQueued =
              serverGame.you !== "w" &&
              serverGame.you !== "b" &&
              serverGame.queuePosition === null;
            if (
              notSeatedOrQueued &&
              !explicitlyLeftRef.current &&
              !rejoiningRef.current &&
              Date.now() - lastRejoinAttemptRef.current >= 5000
            ) {
              await attemptJoin(tokenRef.current);
            }
          }
        } else {
          errorBackoffMs = Math.min(15000, (errorBackoffMs || 1500) * 2);
        }
      } catch {
        errorBackoffMs = Math.min(15000, (errorBackoffMs || 1500) * 2);
      }

      scheduleNext();
    };

    const handleVisibilityChange = () => {
      if (!active) return;
      if (document.visibilityState === "visible") {
        errorBackoffMs = 0;
        if (timer) clearTimeout(timer);
        poll();
      } else {
        scheduleNext();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    const init = async () => {
      const storedToken = readStoredToken();
      if (storedToken) {
        tokenRef.current = storedToken;
      }

      await attemptJoin(storedToken);

      scheduleNext();
    };

    init();

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (timer) clearTimeout(timer);
    };
  }, [applyServerGame]);

  // Smooth local clock ticker + next-match / disconnect countdowns
  useEffect(() => {
    const interval = setInterval(() => {
      const nowPerf = performance.now();

      const nextAt = nextMatchLocalRef.current;
      if (nextAt !== null) {
        const remaining = Math.max(0, Math.ceil((nextAt - nowPerf) / 1000));
        setNextMatchSeconds((prev) => (prev === remaining ? prev : remaining));
      }

      const disconnectAt = disconnectForfeitLocalRef.current;
      if (disconnectAt !== null) {
        const remaining = Math.max(0, Math.ceil((disconnectAt - nowPerf) / 1000));
        setDisconnectSeconds((prev) => (prev === remaining ? prev : remaining));
      }

      const sync = clockSyncRef.current;
      if (!sync) return;
      if (sync.status !== "playing" || sync.movesCount === 0) {
        setClocks({ white: sync.whiteTimeMs, black: sync.blackTimeMs });
        return;
      }
      const elapsed = Math.max(0, nowPerf - sync.syncedAtLocal);
      if (sync.turn === "w") {
        setClocks({
          white: Math.max(0, sync.whiteTimeMs - elapsed),
          black: sync.blackTimeMs,
        });
      } else {
        setClocks({
          white: sync.whiteTimeMs,
          black: Math.max(0, sync.blackTimeMs - elapsed),
        });
      }
    }, 100);

    return () => clearInterval(interval);
  }, []);

  const handleMove = useCallback(
    async (from: string, to: string, promotion?: "q" | "r" | "b" | "n") => {
      if (!game || !tokenRef.current) return;
      setPremove(null);
      movingRef.current = true;

      const prevGame = game;
      try {
        const chess = new Chess(game.fen);
        const moved = chess.move({ from, to, promotion: promotion || "q" });
        if (moved) {
          lastSoundMoveCountRef.current = game.moves.length + 1;
          if (!moved.san.includes("#")) {
            if (moved.san.startsWith("O-O")) {
              playSound("castle", true);
            } else if (moved.captured) {
              playSound("capture", true);
            } else {
              playSound("move", true);
            }
          }
          setGame({
            ...game,
            fen: chess.fen(),
            turn: chess.turn(),
            lastMove: { from: moved.from, to: moved.to },
          });
        }
      } catch {
        // Server validates authoritatively
      }

      try {
        const res = await fetch("/api/games/main/move", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-player-token": tokenRef.current,
          },
          body: JSON.stringify({ from, to, promotion }),
        });
        const data = await res.json();
        if (data.game) {
          applyServerGame(data.game as PublicGameState);
        } else if (!res.ok) {
          lastSoundMoveCountRef.current = prevGame.moves.length;
          setGame(prevGame);
        }
      } catch {
        lastSoundMoveCountRef.current = prevGame.moves.length;
        setGame(prevGame);
      } finally {
        movingRef.current = false;
      }
    },
    [game, applyServerGame]
  );

  // Auto-execute queued premove when turn flips to us
  useEffect(() => {
    if (!game || !premove || !tokenRef.current || premoveExecutingRef.current) {
      return;
    }
    const playerColor: PieceColor | null =
      game.you === "w" || game.you === "b" ? game.you : null;

    if (game.status !== "playing" || !playerColor) {
      setPremove(null);
      return;
    }

    if (game.turn !== playerColor) return;

    const pending = premove;
    premoveExecutingRef.current = true;
    setPremove(null);

    try {
      const chess = new Chess(game.fen);
      const valid = chess.move({
        from: pending.from,
        to: pending.to,
        promotion: pending.promotion || "q",
      });
      if (valid) {
        void handleMove(pending.from, pending.to, pending.promotion || "q");
      }
    } catch {
      // Cancelled if illegal
    } finally {
      premoveExecutingRef.current = false;
    }
  }, [game, premove, handleMove]);

  const handleReset = async () => {
    if (!tokenRef.current) return;
    try {
      const res = await fetch("/api/games/main/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-player-token": tokenRef.current,
        },
        body: JSON.stringify({ action: "reset" }),
      });
      const data = await res.json();
      if (data.game) {
        setPremove(null);
        setConfirmLeave(false);
        applyServerGame(data.game as PublicGameState, true);
      }
    } catch {
      // ignore
    }
  };

  const handleLeave = async () => {
    if (!tokenRef.current) return;
    setConfirmLeave(false);
    try {
      const res = await fetch("/api/games/main/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-player-token": tokenRef.current,
        },
        body: JSON.stringify({ action: "leave" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.game) {
          applyServerGame(data.game as PublicGameState, true);
        }
        return;
      }
      explicitlyLeftRef.current = true;
      tokenRef.current = null;
      persistToken(null);
      setPremove(null);
      if (data.game) {
        applyServerGame(data.game as PublicGameState, true);
      }
    } catch {
      // ignore
    }
  };

  const playerColor: PieceColor | null =
    game?.you === "w" || game?.you === "b" ? game.you : null;
  const orientation: PieceColor = playerColor === "b" ? "b" : "w";
  const topColor = oppositeColor(orientation);
  const bottomColor = orientation;

  const isGameOver =
    game !== null && game.status !== "waiting" && game.status !== "playing";
  const isMyTurn =
    game !== null &&
    game.status === "playing" &&
    playerColor !== null &&
    game.turn === playerColor;

  const renderClockRow = (side: PieceColor, isBottom: boolean) => {
    const ms = side === "w" ? clocks.white : clocks.black;
    const isActive =
      game?.status === "playing" &&
      game.turn === side &&
      game.moves.length > 0;
    const isLow = ms < 60000 && game?.status === "playing";
    const isWhiteSide = side === "w";

    const isMe = isBottom && playerColor === side;
    const isEmptyWaiting =
      !isBottom &&
      game?.status === "waiting" &&
      (side === "w" ? !game.hasWhite : !game.hasBlack);

    const roleLabel = isEmptyWaiting
      ? "ожидание"
      : isWhiteSide
        ? "белые"
        : "чёрные";

    // Distinct styling so White's clock and Black's clock are never confused
    const clockStyle =
      isLow && isActive
        ? "bg-[#C44D45] border-[#C44D45] text-white"
        : isActive
          ? isWhiteSide
            ? "bg-[#ECEAE4] border-[#ECEAE4] text-[#111110]"
            : "bg-[#242422] border-[#ECEAE4]/70 text-[#ECEAE4]"
          : isWhiteSide
            ? "bg-[#ECEAE4]/10 border-white/15 text-zinc-400"
            : "bg-transparent border-white/10 text-zinc-500";

    return (
      <div className="w-full max-w-[min(90vw,74vh,640px)] flex items-center justify-between py-2.5 px-0.5">
        <span className="text-xs tracking-wide text-zinc-500 flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                isWhiteSide
                  ? "bg-[#ECEAE4]"
                  : "bg-[#262624] border border-zinc-400"
              }`}
            />
            <span className={isActive ? "text-zinc-200" : "text-zinc-500"}>
              {roleLabel}
            </span>
            {isMe && (
              <span className="text-[11px] text-zinc-600">· вы</span>
            )}
          </span>

          {game?.status === "playing" &&
            game.disconnectedSide === side &&
            disconnectSeconds !== null && (
              <span
                className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-[#D9827A]"
                title="Ожидание переподключения"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#C44D45] animate-pulse" />
                нет связи · {formatDisconnectCountdown(disconnectSeconds)}
              </span>
            )}

          {isBottom && premove && (
            <button
              type="button"
              onClick={() => setPremove(null)}
              className="text-[#D9827A] hover:text-zinc-200 transition-colors cursor-pointer"
            >
              {premove.from}→{premove.to} ×
            </button>
          )}

          {isBottom && playerColor && !isGameOver && (
            confirmLeave ? (
              <span className="inline-flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={handleLeave}
                  className="text-[#E07A72] hover:text-red-300 cursor-pointer"
                >
                  выйти?
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLeave(false)}
                  className="text-zinc-500 hover:text-zinc-300 cursor-pointer"
                >
                  нет
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmLeave(true)}
                className="text-[11px] text-zinc-600 hover:text-zinc-300 transition-colors cursor-pointer"
              >
                выйти
              </button>
            )
          )}
        </span>

        <div
          className={`font-mono text-sm sm:text-[15px] font-medium tabular-nums px-2.5 py-1 rounded-[5px] min-w-[72px] text-center border transition-colors ${clockStyle}`}
        >
          {formatClock(ms)}
        </div>
      </div>
    );
  };

  const getGameOverLabel = () => {
    if (!game) return "";
    const winnerLabel = game.winner === "w" ? "белые" : "чёрные";
    const loserCap = game.winner === "w" ? "Чёрные" : "Белые";
    switch (game.status) {
      case "checkmate":
        return `Мат — ${winnerLabel} победили`;
      case "timeout":
        return `Время вышло — ${winnerLabel} победили`;
      case "resigned":
        if (game.endReason === "left") {
          return playerColor && game.winner === playerColor
            ? "Противник ливнул — победа"
            : `${loserCap} ливнули — ${winnerLabel} победили`;
        }
        if (game.endReason === "disconnect") {
          if (playerColor && game.winner === playerColor) {
            return "Противник отключился — победа";
          }
          if (playerColor && game.winner !== playerColor) {
            return "Связь потеряна — поражение";
          }
          return `${loserCap} отключились — ${winnerLabel} победили`;
        }
        return `${game.winner === "w" ? "Белые" : "Чёрные"} победили`;
      case "stalemate":
        return "Пат";
      case "draw":
        return "Ничья";
      default:
        return "";
    }
  };

  return (
    <main className="min-h-screen w-full bg-[#111110] flex flex-col items-center justify-center p-3 sm:p-6 overflow-hidden">
      <div className="w-full max-w-[min(90vw,74vh,640px)] mb-3 flex items-center justify-between px-0.5 gap-2">
        <div className="flex items-center gap-2 min-w-0 select-none">
          <h1 className="text-[13px] font-medium tracking-[0.04em] text-zinc-400 lowercase shrink-0">
            public chess
          </h1>
          {game && (
            <span
              className={`text-[10px] font-mono tracking-wide lowercase px-1.5 py-0.5 rounded-[4px] border shrink-0 ${
                playerColor
                  ? "bg-[#ECEAE4]/10 border-[#ECEAE4]/20 text-[#ECEAE4]"
                  : "bg-white/[0.03] border-white/10 text-zinc-400"
              }`}
            >
              {playerColor
                ? "игрок"
                : game.queuePosition
                  ? `наблюдатель · #${game.queuePosition}`
                  : "наблюдатель"}
            </span>
          )}
        </div>
        <span className="text-[11px] font-mono text-zinc-600 select-none flex items-center gap-2.5">
          {showNoRedisHint && (
            <span
              className="text-amber-400/90"
              title="На Vercel не подключён Upstash Redis — без него ходы и места будут сбрасываться"
            >
              no redis
            </span>
          )}
          <span
            className="inline-flex items-center gap-1 text-zinc-500 tabular-nums"
            title="Наблюдатели"
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-zinc-600"
              aria-hidden="true"
            >
              <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            {game?.spectatorCount ?? 0}
          </span>
          <span className="text-zinc-700" aria-hidden="true">
            ·
          </span>
          <span>15+0</span>
        </span>
      </div>

      {renderClockRow(topColor, false)}

      <div className="relative w-full max-w-[min(90vw,74vh,640px)]">
        <ChessBoard
          fen={
            game?.fen ??
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
          }
          orientation={orientation}
          playerColor={playerColor}
          interactive={isMyTurn}
          canPremove={game?.status === "playing" && playerColor !== null}
          premove={premove}
          onPremove={setPremove}
          lastMove={game?.lastMove ?? null}
          onMove={handleMove}
        />

        {isGameOver && (
          <div className="absolute inset-0 z-40 bg-black/55 backdrop-blur-[2px] rounded-[6px] flex items-center justify-center p-4">
            <div className="bg-[#181817] border border-white/10 rounded-xl px-6 py-5 text-center shadow-2xl space-y-3.5">
              <p className="text-sm font-medium tracking-wide text-[#ECEAE4]">
                {getGameOverLabel()}
              </p>
              {game.nextMatchAt !== null && (
                <p className="text-[11px] font-mono tabular-nums text-zinc-500">
                  {nextMatchSeconds !== null && nextMatchSeconds > 0
                    ? `следующая пара через ${nextMatchSeconds}с`
                    : "следующая пара..."}
                </p>
              )}
              {playerColor && tokenRef.current && (
                <div className="flex items-center justify-center gap-2">
                  {game.nextMatchAt === null && (
                    <button
                      type="button"
                      onClick={handleReset}
                      className="px-4 py-2 rounded-md bg-[#ECEAE4] hover:bg-white text-[#111110] font-medium text-xs tracking-wide transition cursor-pointer"
                    >
                      новая партия
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleLeave}
                    className="px-3.5 py-2 rounded-md bg-transparent border border-white/15 hover:border-white/30 text-zinc-300 font-medium text-xs tracking-wide transition cursor-pointer"
                  >
                    выйти
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {renderClockRow(bottomColor, true)}
    </main>
  );
}
