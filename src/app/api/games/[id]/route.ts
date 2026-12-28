import { NextResponse } from "next/server";
import { getGame, saveGame } from "@/lib/store";
import { applyClockTick, toPublicGame } from "@/lib/game-logic";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const url = new URL(req.url);
    const token =
      req.headers.get("x-player-token") || url.searchParams.get("token");
    const sinceVersionRaw = url.searchParams.get("sinceVersion");
    const sinceVersion =
      sinceVersionRaw !== null ? Number(sinceVersionRaw) : null;

    const game = await getGame(id);
    if (!game) {
      return NextResponse.json({ error: "Партия не найдена" }, { status: 404 });
    }

    const now = Date.now();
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
        {
          unchanged: true,
          version: game.version,
          serverTime: now,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      { game: toPublicGame(game, token, now) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("Failed to fetch game:", err);
    return NextResponse.json(
      { error: "Ошибка загрузки партии" },
      { status: 500 }
    );
  }
}

