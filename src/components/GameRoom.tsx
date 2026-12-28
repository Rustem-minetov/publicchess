"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Chess } from "chess.js";
import {
  Check,
  Copy,
  Flag,
  Handshake,
  RotateCcw,
  Volume2,
  VolumeX,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Eye,
  Swords,
  Home,
  AlertTriangle,
  Share2,
} from "lucide-react";
import { ChessBoard, type PremoveData } from "./ChessBoard";
import { ChessPiece } from "./ChessPiece";
import {
  formatClock,
  getMaterialInfo,
  oppositeColor,
} from "@/lib/game-logic";
import { playSound } from "@/lib/sounds";
import type { PieceColor, PublicGameState } from "@/lib/types";

interface GameRoomProps {
  gameId: string;
}

const PLAYER_NAME_KEY = "rapidchess:player_name";
const SOUND_KEY = "rapidchess:sound_enabled";

export function GameRoom({ gameId }: GameRoomProps) {
  const router = useRouter();
  const [game, setGame] = useState<PublicGameState | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [joinName, setJoinName] = useState("");
  const [joining, setJoining] = useState(false);

  const [flipped, setFlipped] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedPgn, setCopiedPgn] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const [viewMoveIndex, setViewMoveIndex] = useState<number | null>(null); // null = live
  const [premove, setPremove] = useState<PremoveData | null>(null);

  // Live clock display state
  const [displayClocks, setDisplayClocks] = useState({
    white: 15 * 60 * 1000,
    black: 15 * 60 * 1000,
  });

  const versionRef = useRef<number | null>(null);
  const clockSyncRef = useRef<{
    whiteTimeMs: number;
    blackTimeMs: number;
    turn: PieceColor;
    status: string;
    movesCount: number;
    syncedAtLocal: number;
  } | null>(null);
  const prevMovesCountRef = useRef<number | null>(null);
  const prevStatusRef = useRef<string | null>(null);
  const movesEndRef = useRef<HTMLDivElement | null>(null);
  const soundEnabledRef = useRef(true);
  const initializedFlipRef = useRef(false);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedToken = localStorage.getItem(`rapidchess:token:${gameId}`);
    if (savedToken) setToken(savedToken);
    const savedName = localStorage.getItem(PLAYER_NAME_KEY);
    if (savedName) setJoinName(savedName);
    const savedSound = localStorage.getItem(SOUND_KEY);
    if (savedSound === "false") setSoundEnabled(false);
  }, [gameId]);

  const applyServerGame = useCallback((next: PublicGameState) => {
    versionRef.current = next.version;
    clockSyncRef.current = {
      whiteTimeMs: next.whiteTimeMs,
      blackTimeMs: next.blackTimeMs,
      turn: next.turn,
      status: next.status,
      movesCount: next.moves.length,
      syncedAtLocal: performance.now(),
    };
    setDisplayClocks({ white: next.whiteTimeMs, black: next.blackTimeMs });

    if (!initializedFlipRef.current && next.you) {
      if (next.you === "b") setFlipped(true);
      initializedFlipRef.current = true;
    }

    // Play sound effects on meaningful transitions
    const prevCount = prevMovesCountRef.current;
    const prevStatus = prevStatusRef.current;

    if (prevStatus === "waiting" && next.status === "playing") {
      playSound("start", soundEnabledRef.current);
    } else if (
      prevStatus === "playing" &&
      next.status !== "playing" &&
      next.status !== "waiting"
    ) {
      playSound("end", soundEnabledRef.current);
    } else if (prevCount !== null && next.moves.length > prevCount) {
      const last = next.moves[next.moves.length - 1];
      if (last.san.includes("#") || last.san.includes("+")) {
        playSound("check", soundEnabledRef.current);
      } else if (last.san.startsWith("O-O")) {
        playSound("castle", soundEnabledRef.current);
      } else if (last.captured) {
        playSound("capture", soundEnabledRef.current);
      } else {
        playSound("move", soundEnabledRef.current);
      }
      setViewMoveIndex(null);
    }

    prevMovesCountRef.current = next.moves.length;
    prevStatusRef.current = next.status;
    setGame(next);
    setLoading(false);
    setError(null);
  }, []);

  // Poll server for updates
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const fetchState = async (initial = false) => {
      try {
        const params = new URLSearchParams();
        const currentToken =
          token ?? localStorage.getItem(`rapidchess:token:${gameId}`);
        if (currentToken) params.set("token", currentToken);
        if (!initial && versionRef.current !== null) {
          params.set("sinceVersion", String(versionRef.current));
        }

        const res = await fetch(`/api/games/${gameId}?${params.toString()}`, {
          cache: "no-store",
        });

        if (!active) return;

        if (res.status === 404) {
          setError("Партия не найдена. Возможно, ссылка устарела.");
          setLoading(false);
          return;
        }

        const data = await res.json();
        if (!res.ok) {
          if (initial) {
            setError(data.error || "Ошибка загрузки");
            setLoading(false);
          }
        } else if (data.game) {
          applyServerGame(data.game as PublicGameState);
        }
      } catch {
        if (initial && active) {
          setError("Не удалось подключиться к серверу");
          setLoading(false);
        }
      }

      if (!active) return;
      const isFinished =
        prevStatusRef.current &&
        prevStatusRef.current !== "waiting" &&
        prevStatusRef.current !== "playing";
      timer = setTimeout(() => fetchState(false), isFinished ? 3000 : 900);
    };

    fetchState(true);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [gameId, token, applyServerGame]);

  // Smooth 100ms local clock ticker
  useEffect(() => {
    const interval = setInterval(() => {
      const sync = clockSyncRef.current;
      if (!sync) return;
      if (sync.status !== "playing" || sync.movesCount === 0) {
        setDisplayClocks({ white: sync.whiteTimeMs, black: sync.blackTimeMs });
        return;
      }
      const elapsed = Math.max(0, performance.now() - sync.syncedAtLocal);
      if (sync.turn === "w") {
        setDisplayClocks({
          white: Math.max(0, sync.whiteTimeMs - elapsed),
          black: sync.blackTimeMs,
        });
      } else {
        setDisplayClocks({
          white: sync.whiteTimeMs,
          black: Math.max(0, sync.blackTimeMs - elapsed),
        });
      }
    }, 100);

    return () => clearInterval(interval);
  }, []);

  // Scroll move list to bottom when new move arrives
  useEffect(() => {
    if (viewMoveIndex === null) {
      movesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [game?.moves.length, viewMoveIndex]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoining(true);
    setActionError(null);
    try {
      const cleanName = joinName.trim();
      if (cleanName) {
        localStorage.setItem(PLAYER_NAME_KEY, cleanName);
      }

      const res = await fetch(`/api/games/${gameId}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: token || undefined,
          name: cleanName || "Игрок 2",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Не удалось присоединиться");

      if (data.token) {
        localStorage.setItem(`rapidchess:token:${gameId}`, data.token);
        setToken(data.token);
      }
      if (data.game) {
        initializedFlipRef.current = false;
        applyServerGame(data.game as PublicGameState);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Ошибка подключения"
      );
    } finally {
      setJoining(false);
    }
  };

  const handleMove = useCallback(async (
    from: string,
    to: string,
    promotion?: "q" | "r" | "b" | "n"
  ) => {
    if (!game || !token || game.you === "spectator" || !game.you) return;
    setActionError(null);
    setPremove(null);

    // Optimistic local board update
    const prevGame = game;
    try {
      const chess = new Chess(game.fen);
      const moved = chess.move({ from, to, promotion: promotion || "q" });
      if (moved) {
        setGame({
          ...game,
          fen: chess.fen(),
          turn: chess.turn(),
          lastMove: { from: moved.from, to: moved.to },
        });
      }
    } catch {
      // Server will reject if invalid
    }

    try {
      const res = await fetch(`/api/games/${gameId}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, from, to, promotion }),
      });
      const data = await res.json();
      if (data.game) {
        applyServerGame(data.game as PublicGameState);
      } else if (!res.ok) {
        setGame(prevGame);
        setActionError(data.error || "Недопустимый ход");
      }
    } catch {
      setGame(prevGame);
      setActionError("Ошибка отправки хода");
    }
  }, [game, token, gameId, applyServerGame]);

  // Execute queued premove as soon as it becomes our turn
  useEffect(() => {
    if (!game || !premove || !token) return;
    const playerColor: PieceColor | null =
      game.you === "w" || game.you === "b" ? game.you : null;

    if (game.status !== "playing" || !playerColor) {
      setPremove(null);
      return;
    }

    if (game.turn !== playerColor) return;

    const pending = premove;
    setPremove(null);

    try {
      const chess = new Chess(game.fen);
      const valid = chess.move({
        from: pending.from,
        to: pending.to,
        promotion: pending.promotion || "q",
      });
      if (valid) {
        handleMove(pending.from, pending.to, pending.promotion || "q");
      } else {
        playSound("notify", soundEnabledRef.current);
      }
    } catch {
      // Premove became illegal after opponent's move — cancel silently
    }
  }, [game, premove, token, handleMove]);

  const handleAction = async (
    action: "resign" | "offer_draw" | "accept_draw" | "decline_draw" | "rematch"
  ) => {
    if (!token) return;
    setActionError(null);
    setConfirmResign(false);
    try {
      const res = await fetch(`/api/games/${gameId}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || "Не удалось выполнить действие");
        return;
      }
      if (data.game) {
        applyServerGame(data.game as PublicGameState);
      }
      if (action === "rematch" && data.rematchGameId) {
        if (data.rematchToken) {
          localStorage.setItem(
            `rapidchess:token:${data.rematchGameId}`,
            data.rematchToken
          );
        }
        router.push(`/game/${data.rematchGameId}`);
      }
    } catch {
      setActionError("Ошибка соединения");
    }
  };

  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/game/${gameId}`
      : "";

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Fallback
    }
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Сыграем в шахматы 15 минут!",
          text: "Заходи в партию по ссылке:",
          url: shareUrl,
        });
        return;
      } catch {
        // User cancelled or unsupported
      }
    }
    handleCopyLink();
  };

  const handleCopyPgn = async () => {
    if (!game?.pgn) return;
    try {
      await navigator.clipboard.writeText(game.pgn);
      setCopiedPgn(true);
      setTimeout(() => setCopiedPgn(false), 2000);
    } catch {
      // ignore
    }
  };

  const toggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      localStorage.setItem(SOUND_KEY, String(next));
      return next;
    });
  };

  // Determine displayed FEN (live vs history review)
  const displayedFen = useMemo(() => {
    if (!game) return new Chess().fen();
    if (viewMoveIndex === null) return game.fen;
    if (viewMoveIndex === -1) return new Chess().fen();
    return game.moves[viewMoveIndex]?.fen ?? game.fen;
  }, [game, viewMoveIndex]);

  const displayedLastMove = useMemo(() => {
    if (!game) return null;
    if (viewMoveIndex === null) return game.lastMove;
    if (viewMoveIndex === -1) return null;
    const m = game.moves[viewMoveIndex];
    return m ? { from: m.from, to: m.to } : null;
  }, [game, viewMoveIndex]);

  const material = useMemo(() => getMaterialInfo(displayedFen), [displayedFen]);

  // Move pairs for chess.com style move table
  const moveRows = useMemo(() => {
    if (!game) return [];
    const rows: {
      num: number;
      white?: { san: string; idx: number };
      black?: { san: string; idx: number };
    }[] = [];
    for (let i = 0; i < game.moves.length; i += 2) {
      rows.push({
        num: Math.floor(i / 2) + 1,
        white: game.moves[i] ? { san: game.moves[i].san, idx: i } : undefined,
        black: game.moves[i + 1]
          ? { san: game.moves[i + 1].san, idx: i + 1 }
          : undefined,
      });
    }
    return rows;
  }, [game]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#302E2B] flex flex-col items-center justify-center p-4">
        <div className="w-12 h-12 rounded-xl bg-[#81B64C]/20 border border-[#81B64C]/40 flex items-center justify-center animate-pulse mb-4">
          <ChessPiece piece="wn" className="w-8 h-8" />
        </div>
        <p className="text-zinc-300 text-sm">Загружаем партию...</p>
      </div>
    );
  }

  if (error || !game) {
    return (
      <div className="min-h-screen bg-[#302E2B] flex flex-col items-center justify-center p-4">
        <div className="bg-[#262522] border border-[#3d3a36] rounded-2xl p-6 max-w-md w-full text-center space-y-4">
          <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
          <h1 className="text-xl font-bold text-white">
            {error || "Партия не найдена"}
          </h1>
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#81B64C] hover:bg-[#90c756] text-white font-bold px-5 py-3 text-sm transition"
          >
            <Home className="w-4 h-4" />
            На главную
          </Link>
        </div>
      </div>
    );
  }

  const playerColor: PieceColor | null =
    game.you === "w" || game.you === "b" ? game.you : null;
  const orientation: PieceColor = flipped ? "b" : "w";
  const topColor: PieceColor = oppositeColor(orientation);
  const bottomColor: PieceColor = orientation;

  const isGameOver = game.status !== "waiting" && game.status !== "playing";
  const isWaitingForOpponent = game.status === "waiting";
  const needsToJoin = isWaitingForOpponent && !playerColor;
  const isMyTurn =
    game.status === "playing" &&
    playerColor !== null &&
    game.turn === playerColor &&
    viewMoveIndex === null;

  const getStatusMessage = () => {
    switch (game.status) {
      case "waiting":
        return "Ожидание соперника...";
      case "checkmate":
        return `Мат! Победили ${game.winner === "w" ? "белые" : "чёрные"}`;
      case "timeout":
        return `Время вышло! Победили ${
          game.winner === "w" ? "белые" : "чёрные"
        }`;
      case "resigned":
        return `Сдача. Победили ${game.winner === "w" ? "белые" : "чёрные"}`;
      case "stalemate":
        return "Пат — ничья";
      case "draw":
        return "Ничья";
      case "playing":
        if (game.moves.length === 0) {
          return game.turn === playerColor
            ? "Ваш ход! Часы пойдут после 1-го хода"
            : "Ход белых (часы пойдут после 1-го хода)";
        }
        if (playerColor) {
          return game.turn === playerColor ? "Ваш ход" : "Ход соперника";
        }
        return game.turn === "w" ? "Ход белых" : "Ход чёрных";
    }
  };

  const renderPlayerBar = (side: PieceColor) => {
    const name =
      side === "w"
        ? game.whiteName || "Ожидание игрока..."
        : game.blackName || "Ожидание игрока...";
    const isConnected = side === "w" ? game.hasWhite : game.hasBlack;
    const isActiveTurn =
      game.status === "playing" &&
      game.turn === side &&
      game.moves.length > 0;
    const clockMs = side === "w" ? displayClocks.white : displayClocks.black;
    const isLowTime = clockMs < 60000 && game.status === "playing";
    const captured =
      side === "w" ? material.capturedByWhite : material.capturedByBlack;
    const advantage =
      side === "w" ? material.whiteAdvantage : material.blackAdvantage;
    const isYou = playerColor === side;

    return (
      <div className="flex items-center justify-between gap-3 py-2 px-2 sm:px-0 w-full max-w-[640px]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
              side === "w"
                ? "bg-zinc-200 border-zinc-300"
                : "bg-[#1c1b18] border-[#44403b]"
            }`}
          >
            <ChessPiece piece={`${side}k`} className="w-7 h-7" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`font-bold text-sm truncate ${
                  isConnected ? "text-white" : "text-zinc-500 italic"
                }`}
              >
                {name}
              </span>
              {isYou && (
                <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-[#81B64C]/20 text-[#81B64C]">
                  Вы
                </span>
              )}
              {game.winner === side && isGameOver && (
                <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                  Победа
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5 h-4">
              {captured.map((pieceCode, i) => (
                <div key={`${pieceCode}-${i}`} className="w-3.5 h-3.5 -ml-0.5 first:ml-0">
                  <ChessPiece piece={pieceCode} />
                </div>
              ))}
              {advantage > 0 && (
                <span className="text-[11px] font-semibold text-zinc-400 ml-1">
                  +{advantage}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Clock */}
        <div
          className={`font-mono font-bold text-lg sm:text-xl px-3.5 py-1.5 rounded-lg min-w-[92px] text-center tracking-tight transition-colors ${
            isLowTime && isActiveTurn
              ? "bg-red-600 text-white animate-pulse"
              : isActiveTurn
                ? side === "w"
                  ? "bg-white text-[#1e1d1a] shadow-md"
                  : "bg-[#81B64C] text-white shadow-md"
                : "bg-[#262522] text-zinc-400 border border-[#3d3a36]"
          }`}
        >
          {formatClock(clockMs)}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#302E2B]">
      {/* Compact Top Bar */}
      <header className="border-b border-[#3d3a36] bg-[#262522]/95 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 h-14 flex items-center justify-between gap-2">
          <Link href="/" className="flex items-center gap-2 shrink-0">
            <div className="w-8 h-8 rounded-lg bg-[#81B64C] p-0.5 flex items-center justify-center">
              <ChessPiece piece="wn" className="w-6 h-6" />
            </div>
            <span className="font-extrabold text-base text-white hidden sm:inline">
              Rapid<span className="text-[#81B64C]">Chess</span>
            </span>
          </Link>

          <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
            <span className="px-2 py-1 rounded bg-[#383531] font-mono text-zinc-300 shrink-0">
              {Math.round(game.baseTimeMs / 60000)}+
              {Math.round(game.incrementMs / 1000)}
            </span>
            <span className="text-zinc-300 font-medium truncate">
              {getStatusMessage()}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {game.you === "spectator" && (
              <span className="hidden sm:inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-zinc-700/60 text-zinc-300">
                <Eye className="w-3.5 h-3.5" />
                Зритель
              </span>
            )}
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#383531] hover:bg-[#44403b] text-zinc-200 px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer"
              title="Скопировать ссылку на партию"
            >
              {copiedLink ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#81B64C]" />
                  <span className="hidden sm:inline">Скопировано</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Ссылка</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Layout */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-2 sm:px-4 py-4 flex flex-col lg:flex-row gap-5 items-start justify-center">
        {/* Left: Board Column */}
        <div className="w-full lg:w-auto flex-1 flex flex-col items-center max-w-[640px] mx-auto lg:mx-0">
          {renderPlayerBar(topColor)}

          <div className="relative w-full">
            <ChessBoard
              fen={displayedFen}
              orientation={orientation}
              playerColor={playerColor}
              interactive={isMyTurn}
              canPremove={
                game.status === "playing" &&
                playerColor !== null &&
                viewMoveIndex === null
              }
              premove={premove}
              onPremove={setPremove}
              lastMove={displayedLastMove}
              onMove={handleMove}
            />

            {/* Join overlay when friend opens an invite link */}
            {needsToJoin && (
              <div className="absolute inset-0 z-40 bg-black/60 backdrop-blur-[2px] rounded-lg flex items-center justify-center p-4">
                <form
                  onSubmit={handleJoin}
                  className="bg-[#262522] border border-[#4a4641] rounded-2xl p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4"
                >
                  <div className="text-center">
                    <div className="w-12 h-12 rounded-xl bg-[#81B64C]/20 mx-auto mb-2.5 flex items-center justify-center">
                      <Swords className="w-6 h-6 text-[#81B64C]" />
                    </div>
                    <h2 className="text-lg font-extrabold text-white">
                      Вас пригласили в партию!
                    </h2>
                    <p className="text-sm text-zinc-400 mt-1">
                      Рапид{" "}
                      <span className="font-mono text-zinc-200">
                        {Math.round(game.baseTimeMs / 60000)}+
                        {Math.round(game.incrementMs / 1000)}
                      </span>{" "}
                      • Вы играете{" "}
                      <span className="text-white font-semibold">
                        {game.hasWhite ? "чёрными" : "белыми"}
                      </span>
                    </p>
                  </div>

                  <input
                    type="text"
                    maxLength={24}
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    placeholder="Ваше имя (необязательно)"
                    className="w-full rounded-xl bg-[#383531] border border-[#4a4641] px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-[#81B64C]"
                  />

                  <button
                    type="submit"
                    disabled={joining}
                    className="w-full py-3 rounded-xl bg-[#81B64C] hover:bg-[#90c756] disabled:opacity-60 text-white font-extrabold text-base shadow-lg transition cursor-pointer"
                  >
                    {joining ? "Подключаемся..." : "Присоединиться к игре"}
                  </button>
                </form>
              </div>
            )}
          </div>

          {renderPlayerBar(bottomColor)}

          {/* Compact premove indicator / drawing hint */}
          <div className="w-full max-w-[640px] flex items-center justify-between gap-2 px-2 sm:px-0 min-h-[24px] text-[11px] text-zinc-400">
            {premove ? (
              <div className="inline-flex items-center gap-2 rounded-full bg-[#e05a4e]/20 border border-[#e05a4e]/50 px-2.5 py-0.5 text-red-200 font-semibold">
                <span className="font-mono">
                  Премув: {premove.from} → {premove.to}
                </span>
                <button
                  type="button"
                  onClick={() => setPremove(null)}
                  className="hover:text-white cursor-pointer"
                  title="Отменить премув (ПКМ или Esc)"
                >
                  ✕
                </button>
              </div>
            ) : (
              <span className="hidden sm:inline text-zinc-500">
                ПКМ: стрелки и подсветка (Shift — зел., Alt — син., Ctrl — крас.)
              </span>
            )}
          </div>

          {actionError && (
            <div className="mt-2 w-full max-w-[640px] rounded-lg bg-red-500/15 border border-red-500/40 px-3 py-2 text-sm text-red-300 text-center">
              {actionError}
            </div>
          )}
        </div>

        {/* Right: Side Panel */}
        <aside className="w-full lg:w-[340px] xl:w-[370px] shrink-0 flex flex-col gap-3">
          {/* Invite link card while waiting */}
          {isWaitingForOpponent && playerColor && (
            <div className="bg-[#262522] border border-[#81B64C]/50 rounded-2xl p-4 shadow-xl space-y-3">
              <div className="flex items-center gap-2 text-[#81B64C] font-bold text-sm">
                <RefreshCw className="w-4 h-4 animate-spin" />
                Ждём, пока друг зайдёт по ссылке
              </div>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={shareUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 rounded-lg bg-[#383531] border border-[#4a4641] px-3 py-2 text-xs font-mono text-zinc-200 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="shrink-0 rounded-lg bg-[#81B64C] hover:bg-[#90c756] text-white px-3 py-2 text-xs font-bold flex items-center gap-1 transition cursor-pointer"
                >
                  {copiedLink ? (
                    <>
                      <Check className="w-3.5 h-3.5" /> ОК
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" /> Копировать
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={handleShare}
                className="w-full rounded-lg bg-[#383531] hover:bg-[#44403b] text-zinc-200 py-2 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                Поделиться приглашением
              </button>
              {game.storageMode === "memory" && (
                <p className="text-[11px] text-amber-300/80 leading-snug">
                  Режим памяти (локально). Для игры на Vercel подключите бесплатный Upstash Redis / Vercel KV.
                </p>
              )}
            </div>
          )}

          {/* Game Over Card */}
          {isGameOver && (
            <div className="bg-[#262522] border border-[#4a4641] rounded-2xl p-4 shadow-xl space-y-3">
              <div className="text-center">
                <p className="text-lg font-extrabold text-white">
                  {getStatusMessage()}
                </p>
                {playerColor && game.winner && (
                  <p
                    className={`text-sm font-semibold mt-0.5 ${
                      game.winner === playerColor
                        ? "text-[#81B64C]"
                        : "text-zinc-400"
                    }`}
                  >
                    {game.winner === playerColor
                      ? "Отличная партия! Вы победили."
                      : "Повезёт в следующий раз!"}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-2">
                {game.rematchGameId ? (
                  <Link
                    href={`/game/${game.rematchGameId}`}
                    className="w-full py-2.5 rounded-xl bg-[#81B64C] hover:bg-[#90c756] text-white font-bold text-sm text-center flex items-center justify-center gap-2 transition"
                  >
                    <Swords className="w-4 h-4" />
                    Перейти к реваншу
                  </Link>
                ) : (
                  playerColor && (
                    <button
                      type="button"
                      onClick={() => handleAction("rematch")}
                      className="w-full py-2.5 rounded-xl bg-[#81B64C] hover:bg-[#90c756] text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                    >
                      <Swords className="w-4 h-4" />
                      Реванш (смена цвета)
                    </button>
                  )
                )}
                <Link
                  href="/"
                  className="w-full py-2.5 rounded-xl bg-[#383531] hover:bg-[#44403b] text-zinc-200 font-semibold text-sm text-center transition"
                >
                  Новая партия
                </Link>
              </div>
            </div>
          )}

          {/* Incoming Draw Offer Banner */}
          {game.status === "playing" &&
            game.drawOffer &&
            playerColor &&
            game.drawOffer !== playerColor && (
              <div className="bg-amber-500/15 border border-amber-500/40 rounded-2xl p-4 space-y-2.5">
                <p className="text-sm font-semibold text-amber-200 text-center">
                  Соперник предлагает ничью
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleAction("accept_draw")}
                    className="rounded-lg bg-[#81B64C] hover:bg-[#90c756] text-white font-bold text-xs py-2 cursor-pointer"
                  >
                    Принять
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAction("decline_draw")}
                    className="rounded-lg bg-[#383531] hover:bg-[#44403b] text-zinc-200 font-semibold text-xs py-2 cursor-pointer"
                  >
                    Отклонить
                  </button>
                </div>
              </div>
            )}

          {/* Move History Panel */}
          <div className="bg-[#262522] border border-[#3d3a36] rounded-2xl overflow-hidden flex flex-col max-h-[380px] lg:max-h-[460px]">
            <div className="px-4 py-2.5 border-b border-[#3d3a36] flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                История ходов
              </span>
              {viewMoveIndex !== null && (
                <button
                  type="button"
                  onClick={() => setViewMoveIndex(null)}
                  className="text-[11px] font-semibold text-[#81B64C] hover:underline cursor-pointer"
                >
                  К текущему ходу
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-2 py-2 min-h-[160px]">
              {moveRows.length === 0 ? (
                <p className="text-xs text-zinc-500 text-center py-8">
                  Ходов пока нет
                </p>
              ) : (
                <div className="space-y-0.5 font-mono text-sm">
                  {moveRows.map((row) => (
                    <div
                      key={row.num}
                      className="grid grid-cols-12 items-center rounded odd:bg-[#2c2a27]"
                    >
                      <span className="col-span-2 text-center text-xs text-zinc-500 py-1">
                        {row.num}.
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          row.white &&
                          setViewMoveIndex(
                            row.white.idx === game.moves.length - 1
                              ? null
                              : row.white.idx
                          )
                        }
                        className={`col-span-5 text-left px-2 py-1 rounded text-xs sm:text-sm cursor-pointer transition ${
                          viewMoveIndex === row.white?.idx ||
                          (viewMoveIndex === null &&
                            row.white?.idx === game.moves.length - 1)
                            ? "bg-[#81B64C]/30 text-white font-bold"
                            : "text-zinc-200 hover:bg-[#383531]"
                        }`}
                      >
                        {row.white?.san ?? ""}
                      </button>
                      <button
                        type="button"
                        disabled={!row.black}
                        onClick={() =>
                          row.black &&
                          setViewMoveIndex(
                            row.black.idx === game.moves.length - 1
                              ? null
                              : row.black.idx
                          )
                        }
                        className={`col-span-5 text-left px-2 py-1 rounded text-xs sm:text-sm transition ${
                          !row.black
                            ? "cursor-default"
                            : viewMoveIndex === row.black.idx ||
                                (viewMoveIndex === null &&
                                  row.black.idx === game.moves.length - 1)
                              ? "bg-[#81B64C]/30 text-white font-bold cursor-pointer"
                              : "text-zinc-200 hover:bg-[#383531] cursor-pointer"
                        }`}
                      >
                        {row.black?.san ?? ""}
                      </button>
                    </div>
                  ))}
                  <div ref={movesEndRef} />
                </div>
              )}
            </div>

            {/* History navigation bar */}
            {game.moves.length > 0 && (
              <div className="border-t border-[#3d3a36] bg-[#21201d] px-2 py-1.5 flex items-center justify-center gap-1">
                <button
                  type="button"
                  onClick={() => setViewMoveIndex(-1)}
                  className="p-1.5 rounded hover:bg-[#383531] text-zinc-400 hover:text-white cursor-pointer"
                  title="В начало"
                >
                  <ChevronsLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const cur =
                      viewMoveIndex === null
                        ? game.moves.length - 1
                        : viewMoveIndex;
                    setViewMoveIndex(Math.max(-1, cur - 1));
                  }}
                  className="p-1.5 rounded hover:bg-[#383531] text-zinc-400 hover:text-white cursor-pointer"
                  title="Назад"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (viewMoveIndex === null) return;
                    const next = viewMoveIndex + 1;
                    setViewMoveIndex(
                      next >= game.moves.length - 1 ? null : next
                    );
                  }}
                  className="p-1.5 rounded hover:bg-[#383531] text-zinc-400 hover:text-white cursor-pointer"
                  title="Вперёд"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMoveIndex(null)}
                  className="p-1.5 rounded hover:bg-[#383531] text-zinc-400 hover:text-white cursor-pointer"
                  title="Текущий ход"
                >
                  <ChevronsRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Action buttons */}
            <div className="border-t border-[#3d3a36] p-2.5 flex flex-wrap items-center gap-1.5 bg-[#262522]">
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="flex-1 min-w-[70px] rounded-lg bg-[#383531] hover:bg-[#44403b] text-zinc-200 py-2 px-2 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                title="Перевернуть доску"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Поворот
              </button>

              <button
                type="button"
                onClick={toggleSound}
                className="rounded-lg bg-[#383531] hover:bg-[#44403b] text-zinc-200 py-2 px-2.5 text-xs font-semibold flex items-center justify-center cursor-pointer transition"
                title={soundEnabled ? "Выключить звук" : "Включить звук"}
              >
                {soundEnabled ? (
                  <Volume2 className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4 text-zinc-500" />
                )}
              </button>

              {game.pgn && (
                <button
                  type="button"
                  onClick={handleCopyPgn}
                  className="rounded-lg bg-[#383531] hover:bg-[#44403b] text-zinc-200 py-2 px-2.5 text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                  title="Копировать PGN"
                >
                  {copiedPgn ? (
                    <Check className="w-3.5 h-3.5 text-[#81B64C]" />
                  ) : (
                    "PGN"
                  )}
                </button>
              )}

              {game.status === "playing" && playerColor && (
                <>
                  <button
                    type="button"
                    disabled={game.drawOffer === playerColor}
                    onClick={() => handleAction("offer_draw")}
                    className="flex-1 min-w-[70px] rounded-lg bg-[#383531] hover:bg-[#44403b] disabled:opacity-50 text-zinc-200 py-2 px-2 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
                  >
                    <Handshake className="w-3.5 h-3.5" />
                    {game.drawOffer === playerColor ? "Предложена" : "Ничья"}
                  </button>

                  {confirmResign ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleAction("resign")}
                        className="rounded-lg bg-red-600 hover:bg-red-500 text-white py-2 px-2.5 text-xs font-bold cursor-pointer"
                      >
                        Точно?
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResign(false)}
                        className="rounded-lg bg-[#383531] text-zinc-300 py-2 px-2 text-xs cursor-pointer"
                      >
                        Нет
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmResign(true)}
                      className="rounded-lg bg-[#383531] hover:bg-red-600/80 text-zinc-200 hover:text-white py-2 px-2.5 text-xs font-semibold flex items-center gap-1 cursor-pointer transition"
                      title="Сдаться"
                    >
                      <Flag className="w-3.5 h-3.5" />
                      Сдаться
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
}

