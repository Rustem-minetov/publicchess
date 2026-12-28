import { NextResponse } from "next/server";
import { generatePlayerToken } from "@/lib/store";
import { toPublicGame } from "@/lib/game-logic";
import {
  PLAYER_COOKIE_NAME,
  extractTokenFromRequest,
  maintainMainGame,
  mutateMainGame,
  touchPlayerHeartbeat,
} from "@/lib/main-room";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const token = extractTokenFromRequest(req);
    const sinceVersionRaw = url.searchParams.get("sinceVersion");
    const sinceVersion =
      sinceVersionRaw !== null ? Number(sinceVersionRaw) : null;

    const { game, result, now } = await mutateMainGame<{
      stateChanged: boolean;
    }>((g, ts) => {
      const stateChanged = maintainMainGame(g, ts);
      const heartbeatChanged = touchPlayerHeartbeat(g, token, ts);
      return {
        changed: stateChanged || heartbeatChanged,
        bumpVersion: stateChanged,
        result: { stateChanged },
      };
    });

    if (
      !result.stateChanged &&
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
    const incomingToken = extractTokenFromRequest(req, body.token);

    const { game, result, now } = await mutateMainGame<{
      role: "w" | "b" | "spectator";
      token: string | null;
    }>((g, ts) => {
      const stateChanged = maintainMainGame(g, ts);

      // Existing player always keeps their seat on refresh
      if (incomingToken && g.white?.token === incomingToken) {
        g.white.lastSeenAt = ts;
        return {
          changed: true,
          bumpVersion: stateChanged,
          result: { role: "w", token: incomingToken },
        };
      }
      if (incomingToken && g.black?.token === incomingToken) {
        g.black.lastSeenAt = ts;
        return {
          changed: true,
          bumpVersion: stateChanged,
          result: { role: "b", token: incomingToken },
        };
      }

      // First two players take White and Black; never replace an occupied seat
      if (!g.white) {
        const newToken = generatePlayerToken();
        g.white = {
          token: newToken,
          name: "белые",
          joinedAt: ts,
          lastSeenAt: ts,
        };
        if (g.black && g.status === "waiting") {
          g.status = "playing";
        }
        return {
          changed: true,
          bumpVersion: true,
          result: { role: "w", token: newToken },
        };
      }

      if (!g.black) {
        const newToken = generatePlayerToken();
        g.black = {
          token: newToken,
          name: "чёрные",
          joinedAt: ts,
          lastSeenAt: ts,
        };
        if (g.white && g.status === "waiting") {
          g.status = "playing";
        }
        return {
          changed: true,
          bumpVersion: true,
          result: { role: "b", token: newToken },
        };
      }

      // Everyone else is a spectator
      return {
        changed: stateChanged,
        bumpVersion: stateChanged,
        result: { role: "spectator", token: null },
      };
    });

    const response = NextResponse.json(
      {
        game: toPublicGame(game, result.token, now),
        token: result.token,
        role: result.role,
      },
      { headers: { "Cache-Control": "no-store" } }
    );

    if (result.token) {
      response.cookies.set(PLAYER_COOKIE_NAME, result.token, {
        httpOnly: false,
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 7,
      });
    }

    return response;
  } catch (err) {
    console.error("Failed to seat player:", err);
    return NextResponse.json({ error: "Ошибка подключения" }, { status: 500 });
  }
}
