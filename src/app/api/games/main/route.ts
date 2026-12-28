import { NextResponse } from "next/server";
import {
  generatePlayerToken,
  getGame,
  saveGame,
} from "@/lib/store";
import { STARTING_FEN, applyClockTick, toPublicGame } from "@/lib/game-logic";
import type { GameState } from "@/lib/types";

export const dynamic = "force-dynamic";

export const MAIN_GAME_ID = "main";
const BASE_TIME_MS = 15 * 60 * 1000;

export async function getOrCreateMainGame(now = Date.now()): Promise<GameState> {
  const existing = await getGame(MAIN_GAME_ID);
  if (existing) return existing;

  const created: GameState = {
    id: MAIN_GAME_ID,
    version: 1,
    createdAt: now,
    baseTimeMs: BASE_TIME_MS,
    incrementMs: 0,
    fen: STARTING_FEN,
    pgn: "",
    moves: [],
    lastMove: null,
    turn: "w",
    status: "waiting",
    winner: null,
    whiteTimeMs: BASE_TIME_MS,
    blackTimeMs: BASE_TIME_MS,
    lastClockUpdateAt: null,
    white: null,
    black: null,
    drawOffer: null,
    rematchGameId: null,
    creatorToken: "main",
  };

  await saveGame(created);
  return created;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const token =
      req.headers.get("x-player-token") || url.searchParams.get("token");
    const sinceVersionRaw = url.searchParams.get("sinceVersion");
    const sinceVersion =
      sinceVersionRaw !== null ? Number(sinceVersionRaw) : null;

    const now = Date.now();
    const game = await getOrCreateMainGame(now);

    const timedOut = applyClockTick(game, now);
    if (timedOut) {
      await saveGame(game);
    }

    if (
      !timedOut &&
      sinceVersion !== null &&
      Number.isFinite(sinceVersion) &&
      game.version === sinceVersion
    ) {
      return NextResponse.json(
        { unchanged: true, version: game.version, serverTime: now },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      { game: toPublicGame(game, token, now) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Failed to fetch main game:", err);
    return NextResponse.json({ error: "Ошибка сервера" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
    };

    const now = Date.now();
    const game = await getOrCreateMainGame(now);

    // Existing player keeps their seat
    if (body.token && game.white?.token === body.token) {
      return NextResponse.json({
        game: toPublicGame(game, body.token, now),
        token: body.token,
        role: "w",
      });
    }
    if (body.token && game.black?.token === body.token) {
      return NextResponse.json({
        game: toPublicGame(game, body.token, now),
        token: body.token,
        role: "b",
      });
    }

    // First two visitors automatically become White and Black
    if (!game.white) {
      const newToken = generatePlayerToken();
      game.white = { token: newToken, name: "Белые", joinedAt: now };
      if (game.black && game.status === "waiting") {
        game.status = "playing";
      }
      game.version += 1;
      await saveGame(game);
      return NextResponse.json({
        game: toPublicGame(game, newToken, now),
        token: newToken,
        role: "w",
      });
    }

    if (!game.black) {
      const newToken = generatePlayerToken();
      game.black = { token: newToken, name: "Чёрные", joinedAt: now };
      if (game.white && game.status === "waiting") {
        game.status = "playing";
      }
      game.version += 1;
      await saveGame(game);
      return NextResponse.json({
        game: toPublicGame(game, newToken, now),
        token: newToken,
        role: "b",
      });
    }

    // Everyone else is a spectator
    return NextResponse.json({
      game: toPublicGame(game, null, now),
      token: null,
      role: "spectator",
    });
  } catch (err) {
    console.error("Failed to seat player:", err);
    return NextResponse.json({ error: "Ошибка подключения" }, { status: 500 });
  }
}

