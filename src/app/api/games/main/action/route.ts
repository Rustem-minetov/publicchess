import { NextResponse } from "next/server";
import { toPublicGame } from "@/lib/game-logic";
import {
  maintainMainGame,
  mutateMainGame,
  resetBoardState,
} from "@/lib/main-room";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      action?: string;
    };

    const token =
      typeof body.token === "string" && body.token.length <= 128
        ? body.token
        : req.headers.get("x-player-token");

    if (!token || body.action !== "reset") {
      return NextResponse.json({ error: "Неверный запрос" }, { status: 400 });
    }

    const { game, result, now } = await mutateMainGame<{
      ok: boolean;
      status: number;
      error: string | null;
    }>((g, ts) => {
      const maintained = maintainMainGame(g, ts);

      const isWhite = g.white?.token === token;
      const isBlack = g.black?.token === token;
      if (!isWhite && !isBlack) {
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

      if (isWhite && g.white) g.white.lastSeenAt = ts;
      if (isBlack && g.black) g.black.lastSeenAt = ts;

      // Only allow resetting once the current game has finished
      if (g.status === "waiting" || g.status === "playing") {
        return {
          changed: maintained,
          bumpVersion: maintained,
          result: {
            ok: false as const,
            status: 409,
            error: "Партия ещё не окончена",
          },
        };
      }

      resetBoardState(g, true);
      return {
        changed: true,
        bumpVersion: true,
        result: { ok: true as const, status: 200, error: null },
      };
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, game: toPublicGame(game, token, now) },
        { status: result.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      { game: toPublicGame(game, token, now) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Failed to reset game:", err);
    return NextResponse.json(
      { error: "Ошибка выполнения действия" },
      { status: 500 }
    );
  }
}
