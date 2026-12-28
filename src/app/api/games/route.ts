import { NextResponse } from "next/server";
import {
  generateGameId,
  generatePlayerToken,
  saveGame,
} from "@/lib/store";
import { STARTING_FEN, toPublicGame } from "@/lib/game-logic";
import type { GameState, PieceColor } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      color?: "w" | "b" | "random";
      name?: string;
      baseMinutes?: number;
      incrementSeconds?: number;
    };

    const allowedMinutes = [3, 5, 10, 15, 30];
    const baseMinutes = allowedMinutes.includes(Number(body.baseMinutes))
      ? Number(body.baseMinutes)
      : 15;

    const allowedIncrements = [0, 2, 5, 10];
    const incrementSeconds = allowedIncrements.includes(
      Number(body.incrementSeconds)
    )
      ? Number(body.incrementSeconds)
      : 0;

    const rawName = (body.name || "").trim().slice(0, 24);
    const creatorName = rawName || "Игрок 1";

    let assignedColor: PieceColor;
    if (body.color === "w" || body.color === "b") {
      assignedColor = body.color;
    } else {
      assignedColor = Math.random() < 0.5 ? "w" : "b";
    }

    const id = generateGameId();
    const token = generatePlayerToken();
    const now = Date.now();
    const baseTimeMs = baseMinutes * 60 * 1000;

    const game: GameState = {
      id,
      version: 1,
      createdAt: now,
      baseTimeMs,
      incrementMs: incrementSeconds * 1000,
      fen: STARTING_FEN,
      pgn: "",
      moves: [],
      lastMove: null,
      turn: "w",
      status: "waiting",
      winner: null,
      whiteTimeMs: baseTimeMs,
      blackTimeMs: baseTimeMs,
      lastClockUpdateAt: null,
      white:
        assignedColor === "w"
          ? { token, name: creatorName, joinedAt: now }
          : null,
      black:
        assignedColor === "b"
          ? { token, name: creatorName, joinedAt: now }
          : null,
      drawOffer: null,
      rematchGameId: null,
      creatorToken: token,
    };

    await saveGame(game);

    return NextResponse.json({
      game: toPublicGame(game, token, now),
      token,
      color: assignedColor,
    });
  } catch (err) {
    console.error("Failed to create game:", err);
    return NextResponse.json(
      { error: "Не удалось создать партию" },
      { status: 500 }
    );
  }
}

