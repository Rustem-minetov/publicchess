import { NextResponse } from "next/server";
import {
  generateGameId,
  generatePlayerToken,
  getGame,
  saveGame,
} from "@/lib/store";
import {
  STARTING_FEN,
  applyClockTick,
  oppositeColor,
  toPublicGame,
} from "@/lib/game-logic";
import type { GameState, PieceColor } from "@/lib/types";

export const dynamic = "force-dynamic";

type ActionType =
  | "resign"
  | "offer_draw"
  | "accept_draw"
  | "decline_draw"
  | "rematch"
  | "reset";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      action?: ActionType;
    };

    if (!body.token || !body.action) {
      return NextResponse.json({ error: "Неверный запрос" }, { status: 400 });
    }

    const game = await getGame(id);
    if (!game) {
      return NextResponse.json({ error: "Партия не найдена" }, { status: 404 });
    }

    const now = Date.now();
    applyClockTick(game, now);

    let playerColor: PieceColor | null = null;
    if (game.white?.token === body.token) playerColor = "w";
    else if (game.black?.token === body.token) playerColor = "b";

    if (!playerColor) {
      return NextResponse.json(
        { error: "Вы не участник этой партии" },
        { status: 403 }
      );
    }

    switch (body.action) {
      case "resign": {
        if (game.status !== "playing") {
          return NextResponse.json({
            game: toPublicGame(game, body.token, now),
          });
        }
        game.status = "resigned";
        game.winner = oppositeColor(playerColor);
        game.drawOffer = null;
        game.lastClockUpdateAt = now;
        game.version += 1;
        await saveGame(game);
        return NextResponse.json({
          game: toPublicGame(game, body.token, now),
        });
      }

      case "offer_draw": {
        if (game.status !== "playing") {
          return NextResponse.json(
            { error: "Партия не активна" },
            { status: 409 }
          );
        }
        game.drawOffer = playerColor;
        game.version += 1;
        await saveGame(game);
        return NextResponse.json({
          game: toPublicGame(game, body.token, now),
        });
      }

      case "accept_draw": {
        if (
          game.status !== "playing" ||
          !game.drawOffer ||
          game.drawOffer === playerColor
        ) {
          return NextResponse.json(
            { error: "Нет активного предложения ничьей" },
            { status: 409 }
          );
        }
        game.status = "draw";
        game.winner = null;
        game.drawOffer = null;
        game.lastClockUpdateAt = now;
        game.version += 1;
        await saveGame(game);
        return NextResponse.json({
          game: toPublicGame(game, body.token, now),
        });
      }

      case "decline_draw": {
        if (game.drawOffer) {
          game.drawOffer = null;
          game.version += 1;
          await saveGame(game);
        }
        return NextResponse.json({
          game: toPublicGame(game, body.token, now),
        });
      }

      case "rematch": {
        if (game.rematchGameId) {
          return NextResponse.json({
            game: toPublicGame(game, body.token, now),
            rematchGameId: game.rematchGameId,
          });
        }

        const rematchId = generateGameId();
        const requesterName =
          playerColor === "w"
            ? game.white?.name || "Игрок 1"
            : game.black?.name || "Игрок 2";
        const newCreatorToken = generatePlayerToken();
        // Swap colors for rematch!
        const requesterNewColor = oppositeColor(playerColor);

        const rematchGame: GameState = {
          id: rematchId,
          version: 1,
          createdAt: now,
          baseTimeMs: game.baseTimeMs,
          incrementMs: game.incrementMs,
          fen: STARTING_FEN,
          pgn: "",
          moves: [],
          lastMove: null,
          turn: "w",
          status: "waiting",
          winner: null,
          whiteTimeMs: game.baseTimeMs,
          blackTimeMs: game.baseTimeMs,
          lastClockUpdateAt: null,
          white:
            requesterNewColor === "w"
              ? { token: newCreatorToken, name: requesterName, joinedAt: now }
              : null,
          black:
            requesterNewColor === "b"
              ? { token: newCreatorToken, name: requesterName, joinedAt: now }
              : null,
          drawOffer: null,
          rematchGameId: null,
          creatorToken: newCreatorToken,
        };

        game.rematchGameId = rematchId;
        game.version += 1;

        await saveGame(rematchGame);
        await saveGame(game);

        return NextResponse.json({
          game: toPublicGame(game, body.token, now),
          rematchGameId: rematchId,
          rematchToken: newCreatorToken,
          rematchColor: requesterNewColor,
        });
      }

      case "reset": {
        const oldWhite = game.white;
        const oldBlack = game.black;
        game.white = oldBlack;
        game.black = oldWhite;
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
        game.version += 1;
        await saveGame(game);
        return NextResponse.json({
          game: toPublicGame(game, body.token, now),
        });
      }

      default:
        return NextResponse.json(
          { error: "Неизвестное действие" },
          { status: 400 }
        );
    }
  } catch (err) {
    console.error("Failed to perform game action:", err);
    return NextResponse.json(
      { error: "Ошибка выполнения действия" },
      { status: 500 }
    );
  }
}

