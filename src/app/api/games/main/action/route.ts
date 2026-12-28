import { NextResponse } from "next/server";
import { oppositeColor, toPublicGame } from "@/lib/game-logic";
import {
  NO_STORE_HEADERS,
  PLAYER_COOKIE_NAME,
  applyTakeback,
  ensureQueue,
  extractTokenFromRequest,
  leavePlayerSeat,
  maintainMainGame,
  mutateMainGame,
  resetBoardState,
} from "@/lib/main-room";
import type { PieceColor } from "@/lib/types";

export const dynamic = "force-dynamic";

const ALLOWED_ACTIONS = new Set([
  "reset",
  "leave",
  "resign",
  "takeback_offer",
  "takeback_accept",
  "takeback_decline",
]);

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      action?: string;
    };

    const token = extractTokenFromRequest(req, body.token);
    const action = body.action;

    if (!token || typeof action !== "string" || !ALLOWED_ACTIONS.has(action)) {
      return NextResponse.json({ error: "Неверный запрос" }, { status: 400 });
    }

    const { game, result, now } = await mutateMainGame<{
      ok: boolean;
      status: number;
      error: string | null;
    }>((g, ts) => {
      const maintained = maintainMainGame(g, ts);

      let playerColor: PieceColor | null = null;
      if (g.white?.token === token) playerColor = "w";
      else if (g.black?.token === token) playerColor = "b";

      if (!playerColor) {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false,
            status: 403,
            error: "Вы не участник этой партии",
          },
        };
      }

      if (playerColor === "w" && g.white) g.white.lastSeenAt = ts;
      if (playerColor === "b" && g.black) g.black.lastSeenAt = ts;
      if (g.disconnectedSide === playerColor) {
        g.disconnectedSide = null;
        g.disconnectForfeitAt = null;
      }

      if (action === "leave") {
        leavePlayerSeat(g, playerColor, ts);
        return {
          changed: true,
          bumpVersion: true,
          result: { ok: true, status: 200, error: null },
        };
      }

      if (action === "resign") {
        if (g.status !== "playing") {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: {
              ok: false,
              status: 409,
              error: "Партия не активна",
            },
          };
        }
        g.status = "resigned";
        g.winner = oppositeColor(playerColor);
        g.endReason = "resigned";
        g.drawOffer = null;
        g.takebackOffer = null;
        g.lastClockUpdateAt = ts;
        g.finishedAt = ts;
        g.disconnectedSide = null;
        g.disconnectForfeitAt = null;
        return {
          changed: true,
          bumpVersion: true,
          result: { ok: true, status: 200, error: null },
        };
      }

      if (action === "takeback_offer") {
        if (g.status !== "playing") {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: {
              ok: false,
              status: 409,
              error: "Партия не активна",
            },
          };
        }
        if (!g.moves.some((m) => m.color === playerColor)) {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: {
              ok: false,
              status: 409,
              error: "Нет ходов для отмены",
            },
          };
        }
        if (g.takebackOffer === playerColor) {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: { ok: true, status: 200, error: null },
          };
        }
        g.takebackOffer = playerColor;
        return {
          changed: true,
          bumpVersion: true,
          result: { ok: true, status: 200, error: null },
        };
      }

      if (action === "takeback_accept") {
        if (g.status !== "playing") {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: {
              ok: false,
              status: 409,
              error: "Партия не активна",
            },
          };
        }
        if (!g.takebackOffer || g.takebackOffer === playerColor) {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: {
              ok: false,
              status: 409,
              error: "Нет запроса на отмену хода",
            },
          };
        }
        const ok = applyTakeback(g, g.takebackOffer, ts);
        return {
          changed: true,
          bumpVersion: true,
          result: ok
            ? { ok: true, status: 200, error: null }
            : { ok: false, status: 409, error: "Не удалось отменить ход" },
        };
      }

      if (action === "takeback_decline") {
        if (!g.takebackOffer) {
          return {
            changed: maintained,
            bumpVersion: maintained,
            result: { ok: true, status: 200, error: null },
          };
        }
        g.takebackOffer = null;
        return {
          changed: true,
          bumpVersion: true,
          result: { ok: true, status: 200, error: null },
        };
      }

      // action === "reset"
      // Only allow resetting once the current game has finished and no one is queued
      if (g.status === "waiting" || g.status === "playing") {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false,
            status: 409,
            error: "Партия ещё не окончена",
          },
        };
      }

      if (ensureQueue(g).length > 0) {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false,
            status: 409,
            error: "Следующая пара скоро начнёт партию",
          },
        };
      }

      resetBoardState(g, true, ts);
      return {
        changed: true,
        bumpVersion: true,
        result: { ok: true, status: 200, error: null },
      };
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, game: toPublicGame(game, token, now) },
        { status: result.status, headers: NO_STORE_HEADERS }
      );
    }

    const response = NextResponse.json(
      {
        game: toPublicGame(game, action === "leave" ? null : token, now),
      },
      { headers: NO_STORE_HEADERS }
    );

    if (action === "leave") {
      response.cookies.set(PLAYER_COOKIE_NAME, "", {
        httpOnly: false,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });
    }

    return response;
  } catch (err) {
    console.error("Failed to perform game action:", err);
    return NextResponse.json(
      { error: "Ошибка выполнения действия" },
      { status: 500 }
    );
  }
}
