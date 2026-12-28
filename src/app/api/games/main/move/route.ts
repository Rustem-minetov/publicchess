import { NextResponse } from "next/server";
import { replayMoves, toPublicGame } from "@/lib/game-logic";
import {
  NO_STORE_HEADERS,
  extractTokenFromRequest,
  maintainMainGame,
  mutateMainGame,
} from "@/lib/main-room";
import type { PieceColor } from "@/lib/types";

export const dynamic = "force-dynamic";

const SQUARE_RE = /^[a-h][1-8]$/;
const VALID_PROMOTIONS = new Set(["q", "r", "b", "n"]);

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      from?: string;
      to?: string;
      promotion?: string;
    };

    const token = extractTokenFromRequest(req, body.token);
    const from = typeof body.from === "string" ? body.from : "";
    const to = typeof body.to === "string" ? body.to : "";
    const promotion =
      typeof body.promotion === "string" && VALID_PROMOTIONS.has(body.promotion)
        ? (body.promotion as "q" | "r" | "b" | "n")
        : "q";

    if (!token || !SQUARE_RE.test(from) || !SQUARE_RE.test(to)) {
      return NextResponse.json(
        { error: "Неверные данные хода" },
        { status: 400 }
      );
    }

    const { game, result, now } = await mutateMainGame<{
      ok: boolean;
      status: number;
      error: string | null;
    }>((g, ts) => {
      const maintained = maintainMainGame(g, ts);

      if (g.status !== "playing") {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false as const,
            status: 409,
            error: g.status === "timeout" ? "Время вышло" : "Партия не активна",
          },
        };
      }

      let playerColor: PieceColor | null = null;
      if (g.white?.token === token) {
        playerColor = "w";
        g.white.lastSeenAt = ts;
      } else if (g.black?.token === token) {
        playerColor = "b";
        g.black.lastSeenAt = ts;
      }

      if (playerColor && g.disconnectedSide === playerColor) {
        g.disconnectedSide = null;
        g.disconnectForfeitAt = null;
      }

      if (!playerColor) {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false as const,
            status: 403,
            error: "Вы не участник этой партии",
          },
        };
      }

      if (g.turn !== playerColor) {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false as const,
            status: 409,
            error: "Сейчас ход соперника",
          },
        };
      }

      const chess = replayMoves(g.moves, g.fen);
      let move;
      try {
        move = chess.move({ from, to, promotion });
      } catch {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false as const,
            status: 400,
            error: "Недопустимый ход",
          },
        };
      }

      if (!move) {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false as const,
            status: 400,
            error: "Недопустимый ход",
          },
        };
      }

      // Deduct elapsed time after white's first move
      if (g.moves.length >= 1 && g.lastClockUpdateAt !== null) {
        const elapsed = Math.max(0, ts - g.lastClockUpdateAt);
        if (playerColor === "w") {
          g.whiteTimeMs = Math.max(0, g.whiteTimeMs - elapsed + g.incrementMs);
        } else {
          g.blackTimeMs = Math.max(0, g.blackTimeMs - elapsed + g.incrementMs);
        }
      } else if (g.moves.length === 0 && g.incrementMs > 0) {
        g.whiteTimeMs += g.incrementMs;
      }

      g.lastClockUpdateAt = ts;
      g.fen = chess.fen();
      g.turn = chess.turn();
      g.lastMove = { from: move.from, to: move.to };
      g.moves.push({
        san: move.san,
        from: move.from,
        to: move.to,
        color: playerColor,
        fen: g.fen,
        timestamp: ts,
        captured: move.captured,
      });
      g.pgn = chess.pgn();
      g.drawOffer = null;
      g.takebackOffer = null;

      if (chess.isCheckmate()) {
        g.status = "checkmate";
        g.winner = playerColor;
        g.finishedAt = ts;
        g.disconnectedSide = null;
        g.disconnectForfeitAt = null;
      } else if (chess.isStalemate()) {
        g.status = "stalemate";
        g.winner = null;
        g.finishedAt = ts;
        g.disconnectedSide = null;
        g.disconnectForfeitAt = null;
      } else if (chess.isDraw()) {
        g.status = "draw";
        g.winner = null;
        g.finishedAt = ts;
        g.disconnectedSide = null;
        g.disconnectForfeitAt = null;
      }

      return {
        changed: true,
        bumpVersion: true,
        result: { ok: true as const, status: 200, error: null },
      };
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, game: toPublicGame(game, token, now) },
        { status: result.status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { game: toPublicGame(game, token, now) },
      { headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error("Failed to make move:", err);
    return NextResponse.json(
      { error: "Не удалось выполнить ход" },
      { status: 500 }
    );
  }
}
