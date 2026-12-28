import { NextResponse } from "next/server";
import { generatePlayerToken } from "@/lib/store";
import { isFinishedStatus, toPublicGame } from "@/lib/game-logic";
import {
  NO_STORE_HEADERS,
  PLAYER_COOKIE_NAME,
  ensureQueue,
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
    const sinceCreatedAtRaw = url.searchParams.get("sinceCreatedAt");
    const sinceCreatedAt =
      sinceCreatedAtRaw !== null ? Number(sinceCreatedAtRaw) : null;

    const { game, result, now } = await mutateMainGame<{
      stateChanged: boolean;
    }>((g, ts) => {
      const stateChanged = maintainMainGame(g, ts);
      const heartbeat = touchPlayerHeartbeat(g, token, ts);
      const bumped = stateChanged || heartbeat.bumpVersion;
      return {
        changed: stateChanged || heartbeat.changed,
        bumpVersion: bumped,
        result: { stateChanged: bumped },
      };
    });

    if (
      !result.stateChanged &&
      sinceVersion !== null &&
      Number.isFinite(sinceVersion) &&
      sinceCreatedAt !== null &&
      Number.isFinite(sinceCreatedAt) &&
      game.version === sinceVersion &&
      game.createdAt === sinceCreatedAt
    ) {
      return NextResponse.json(
        { unchanged: true, version: game.version, serverTime: now },
        { headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { game: toPublicGame(game, token, now) },
      { headers: NO_STORE_HEADERS }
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
      const queue = ensureQueue(g);

      // Existing player always keeps their seat on refresh
      if (incomingToken && g.white?.token === incomingToken) {
        const wasDisconnected =
          g.status === "playing" && g.disconnectedSide === "w";
        g.white.lastSeenAt = ts;
        if (wasDisconnected) {
          g.disconnectedSide = null;
          g.disconnectForfeitAt = null;
        }
        return {
          changed: true,
          bumpVersion: stateChanged || wasDisconnected,
          result: { role: "w", token: incomingToken },
        };
      }
      if (incomingToken && g.black?.token === incomingToken) {
        const wasDisconnected =
          g.status === "playing" && g.disconnectedSide === "b";
        g.black.lastSeenAt = ts;
        if (wasDisconnected) {
          g.disconnectedSide = null;
          g.disconnectForfeitAt = null;
        }
        return {
          changed: true,
          bumpVersion: stateChanged || wasDisconnected,
          result: { role: "b", token: incomingToken },
        };
      }

      // Existing queued spectator keeps their place in line on refresh
      if (incomingToken) {
        const queued = queue.find((p) => p.token === incomingToken);
        if (queued) {
          queued.lastSeenAt = ts;
          return {
            changed: true,
            bumpVersion: stateChanged,
            result: { role: "spectator", token: incomingToken },
          };
        }
      }

      // First two players take White and Black when game is not finished
      if (!isFinishedStatus(g.status)) {
        if (!g.white) {
          const newToken = generatePlayerToken();
          g.white = {
            token: newToken,
            name: "белые",
            joinedAt: ts,
            lastSeenAt: ts,
          };
          if (g.black && g.status === "waiting") {
            g.black.lastSeenAt = ts;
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
            g.white.lastSeenAt = ts;
            g.status = "playing";
          }
          return {
            changed: true,
            bumpVersion: true,
            result: { role: "b", token: newToken },
          };
        }
      }

      // Everyone else joins the waiting queue as a spectator
      const wasEmpty = queue.length === 0;
      const spectatorToken = generatePlayerToken();
      queue.push({
        token: spectatorToken,
        name: "наблюдатель",
        joinedAt: ts,
        lastSeenAt: ts,
      });

      if (isFinishedStatus(g.status) && wasEmpty) {
        g.finishedAt = ts;
      }

      return {
        changed: true,
        bumpVersion: true,
        result: { role: "spectator", token: spectatorToken },
      };
    });

    const response = NextResponse.json(
      {
        game: toPublicGame(game, result.token, now),
        token: result.token,
        role: result.role,
      },
      { headers: NO_STORE_HEADERS }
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
