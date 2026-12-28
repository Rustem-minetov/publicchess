import { NextResponse } from "next/server";
import { Chess } from "chess.js";
import { getGame, saveGame } from "@/lib/store";
import { applyClockTick, toPublicGame } from "@/lib/game-logic";
import type { PieceColor } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      from?: string;
      to?: string;
      promotion?: "q" | "r" | "b" | "n";
    };

    if (!body.token || !body.from || !body.to) {
      return NextResponse.json(
        { error: "Неверные данные хода" },
        { status: 400 }
      );
    }

    const game = await getGame(id);
    if (!game) {
      return NextResponse.json({ error: "Партия не найдена" }, { status: 404 });
    }

    const now = Date.now();
    const timedOut = applyClockTick(game, now);
    if (timedOut) {
      await saveGame(game);
      return NextResponse.json(
        { error: "Время вышло", game: toPublicGame(game, body.token, now) },
        { status: 409 }
      );
    }

    if (game.status !== "playing") {
      return NextResponse.json(
        {
          error: "Партия не активна",
          game: toPublicGame(game, body.token, now),
        },
        { status: 409 }
      );
    }

    let playerColor: PieceColor | null = null;
    if (game.white?.token === body.token) playerColor = "w";
    else if (game.black?.token === body.token) playerColor = "b";

    if (!playerColor) {
      return NextResponse.json(
        { error: "Вы не участник этой партии" },
        { status: 403 }
      );
    }

    if (game.turn !== playerColor) {
      return NextResponse.json(
        { error: "Сейчас ход соперника" },
        { status: 409 }
      );
    }

    const chess = new Chess(game.fen);
    let move;
    try {
      move = chess.move({
        from: body.from,
        to: body.to,
        promotion: body.promotion || "q",
      });
    } catch {
      return NextResponse.json(
        { error: "Недопустимый ход" },
        { status: 400 }
      );
    }

    if (!move) {
      return NextResponse.json(
        { error: "Недопустимый ход" },
        { status: 400 }
      );
    }

    // Update clocks
    if (game.moves.length >= 1 && game.lastClockUpdateAt !== null) {
      const elapsed = Math.max(0, now - game.lastClockUpdateAt);
      if (playerColor === "w") {
        game.whiteTimeMs = Math.max(
          0,
          game.whiteTimeMs - elapsed + game.incrementMs
        );
      } else {
        game.blackTimeMs = Math.max(
          0,
          game.blackTimeMs - elapsed + game.incrementMs
        );
      }
    } else if (game.moves.length === 0 && game.incrementMs > 0) {
      // First move doesn't deduct time, just starts opponent's clock
      game.whiteTimeMs += game.incrementMs;
    }

    game.lastClockUpdateAt = now;
    game.fen = chess.fen();
    game.turn = chess.turn();
    game.lastMove = { from: move.from, to: move.to };
    game.moves.push({
      san: move.san,
      from: move.from,
      to: move.to,
      color: playerColor,
      fen: game.fen,
      timestamp: now,
      captured: move.captured,
    });
    game.pgn = chess.pgn();
    game.drawOffer = null;
    game.version += 1;

    if (chess.isCheckmate()) {
      game.status = "checkmate";
      game.winner = playerColor;
    } else if (chess.isStalemate()) {
      game.status = "stalemate";
      game.winner = null;
    } else if (chess.isDraw()) {
      game.status = "draw";
      game.winner = null;
    }

    await saveGame(game);

    return NextResponse.json({
      game: toPublicGame(game, body.token, now),
    });
  } catch (err) {
    console.error("Failed to make move:", err);
    return NextResponse.json(
      { error: "Не удалось выполнить ход" },
      { status: 500 }
    );
  }
}

