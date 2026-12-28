import { NextResponse } from "next/server";
import { toPublicGame } from "@/lib/game-logic";
import {
  PLAYER_COOKIE_NAME,
  extractTokenFromRequest,
  leavePlayerSeat,
  maintainMainGame,
  mutateMainGame,
  resetBoardState,
} from "@/lib/main-room";
import type { PieceColor } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      action?: string;
    };

    const token = extractTokenFromRequest(req, body.token);
    const action = body.action;

    if (!token || (action !== "reset" && action !== "leave")) {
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

      if (action === "leave") {
        leavePlayerSeat(g, playerColor, ts);
        return {
          changed: true,
          bumpVersion: true,
          result: { ok: true, status: 200, error: null },
        };
      }

      // action === "reset"
      if (playerColor === "w" && g.white) g.white.lastSeenAt = ts;
      if (playerColor === "b" && g.black) g.black.lastSeenAt = ts;

      // Only allow resetting once the current game has finished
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

      resetBoardState(g, true);
      return {
        changed: true,
        bumpVersion: true,
        result: { ok: true, status: 200, error: null },
      };
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, game: toPublicGame(game, token, now) },
        { status: result.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const response = NextResponse.json(
      {
        game: toPublicGame(game, action === "leave" ? null : token, now),
      },
      { headers: { "Cache-Control": "no-store" } }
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
