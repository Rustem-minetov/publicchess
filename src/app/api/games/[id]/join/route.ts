import { NextResponse } from "next/server";
import { generatePlayerToken, getGame, saveGame } from "@/lib/store";
import { toPublicGame } from "@/lib/game-logic";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      token?: string;
      name?: string;
    };

    const game = await getGame(id);
    if (!game) {
      return NextResponse.json({ error: "Партия не найдена" }, { status: 404 });
    }

    const now = Date.now();

    // If caller already belongs to this game, just return current state
    if (body.token && game.white?.token === body.token) {
      return NextResponse.json({
        game: toPublicGame(game, body.token, now),
        token: body.token,
        color: "w",
      });
    }
    if (body.token && game.black?.token === body.token) {
      return NextResponse.json({
        game: toPublicGame(game, body.token, now),
        token: body.token,
        color: "b",
      });
    }

    // Both seats already taken -> return as spectator
    if (game.white && game.black) {
      return NextResponse.json({
        game: toPublicGame(game, null, now),
        token: null,
        color: "spectator",
      });
    }

    const rawName = (body.name || "").trim().slice(0, 24);
    const playerName = rawName || "Игрок 2";
    const newToken = generatePlayerToken();
    const assignedColor = game.white ? "b" : "w";

    if (assignedColor === "w") {
      game.white = { token: newToken, name: playerName, joinedAt: now };
    } else {
      game.black = { token: newToken, name: playerName, joinedAt: now };
    }

    game.status = "playing";
    game.version += 1;

    await saveGame(game);

    return NextResponse.json({
      game: toPublicGame(game, newToken, now),
      token: newToken,
      color: assignedColor,
    });
  } catch (err) {
    console.error("Failed to join game:", err);
    return NextResponse.json(
      { error: "Не удалось присоединиться к партии" },
      { status: 500 }
    );
  }
}

