import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chess } from "chess.js";
import {
  NEXT_MATCH_DELAY_MS,
  replayMoves,
} from "@/lib/game-logic";
import {
  MAIN_GAME_ID,
  SPECTATOR_TTL_MS,
  createMainGame,
  leavePlayerSeat,
  maintainMainGame,
  resetBoardState,
} from "@/lib/main-room";
import {
  CAS_LUA,
  compareAndSwapGame,
  getGame,
  getRev,
  mutateGame,
} from "@/lib/store";
import type { GameState } from "@/lib/types";
import { GET as getMain, POST as joinMain } from "@/app/api/games/main/route";
import { POST as moveMain } from "@/app/api/games/main/move/route";
import { POST as actionMain } from "@/app/api/games/main/action/route";

const globalStore = globalThis as typeof globalThis & {
  __CHESS_GAMES__?: Map<string, GameState>;
};

function clearMemoryStore() {
  globalStore.__CHESS_GAMES__?.clear();
}

function makeJsonReq(
  url: string,
  method: "GET" | "POST",
  body?: unknown,
  token?: string
): Request {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers["x-player-token"] = token;
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  clearMemoryStore();
  vi.useRealTimers();
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("1. Threefold repetition and full PGN history", () => {
  it("replayMoves reconstructs history for threefold repetition and full PGN", () => {
    const seq = ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1"];
    const chess = replayMoves(seq.map((san) => ({ san })));
    expect(chess.isThreefoldRepetition()).toBe(false);
    chess.move("Ng8");
    expect(chess.isThreefoldRepetition()).toBe(true);
    expect(chess.isDraw()).toBe(true);
    expect(chess.pgn()).toContain("1. Nf3 Nf6");
    expect(chess.pgn()).toContain("4. Ng1 Ng8");

    // Plain Chess(fen) loses repetition history
    const fenOnly = new Chess(chess.fen());
    expect(fenOnly.isThreefoldRepetition()).toBe(false);
  });

  it("replayMoves falls back to fallbackFen if move history is inconsistent", () => {
    const custom = new Chess();
    custom.move("e4");
    const result = replayMoves([{ san: "invalidMove" }], custom.fen());
    expect(result.fen()).toBe(custom.fen());
  });

  it("POST /api/games/main/move detects threefold repetition and saves full PGN", async () => {
    const j1 = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    const j2 = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    expect(j1.role).toBe("w");
    expect(j2.role).toBe("b");

    const moves: Array<[string, string, string]> = [
      [j1.token, "g1", "f3"],
      [j2.token, "g8", "f6"],
      [j1.token, "f3", "g1"],
      [j2.token, "f6", "g8"],
      [j1.token, "g1", "f3"],
      [j2.token, "g8", "f6"],
      [j1.token, "f3", "g1"],
      [j2.token, "f6", "g8"],
    ];

    let lastData: { game: { status: string; winner: string | null; pgn: string } } | null = null;
    for (const [token, from, to] of moves) {
      const res = await moveMain(
        makeJsonReq("http://test/api/games/main/move", "POST", { from, to }, token)
      );
      expect(res.status).toBe(200);
      lastData = await res.json();
    }

    expect(lastData?.game.status).toBe("draw");
    expect(lastData?.game.winner).toBeNull();
    expect(lastData?.game.pgn).toContain("1. Nf3 Nf6");
    expect(lastData?.game.pgn).toContain("2. Ng1 Ng8");
    expect(lastData?.game.pgn).toContain("3. Nf3 Nf6");
    expect(lastData?.game.pgn).toContain("4. Ng1 Ng8");
  });
});

describe("2. Ghost players in advanceToNextMatch and reset", () => {
  it("advanceToNextMatch drops inactive players instead of refreshing them", () => {
    const t0 = 1_000_000;
    const g = createMainGame(t0);
    g.white = { token: "w1", name: "белые", joinedAt: t0, lastSeenAt: t0 };
    g.black = { token: "b1", name: "чёрные", joinedAt: t0, lastSeenAt: t0 };
    g.queue = [
      { token: "q1", name: "наблюдатель", joinedAt: t0, lastSeenAt: t0 + SPECTATOR_TTL_MS },
      { token: "q2", name: "наблюдатель", joinedAt: t0, lastSeenAt: t0 + SPECTATOR_TTL_MS },
    ];
    g.status = "checkmate";
    g.winner = "w";
    g.finishedAt = t0;

    const now = t0 + SPECTATOR_TTL_MS + NEXT_MATCH_DELAY_MS;
    expect(maintainMainGame(g, now)).toBe(true);
    expect(g.status).toBe("playing");
    expect(g.white?.token).toBe("q1");
    expect(g.black?.token).toBe("q2");
    expect(g.queue).toHaveLength(0);
  });

  it("resetBoardState with now frees an inactive opponent", () => {
    const t0 = 2_000_000;
    const now = t0 + SPECTATOR_TTL_MS + 1000;
    const g = createMainGame(t0);
    g.white = { token: "w1", name: "белые", joinedAt: t0, lastSeenAt: t0 };
    g.black = { token: "b1", name: "чёрные", joinedAt: t0, lastSeenAt: now };
    g.status = "checkmate";
    g.winner = "b";

    resetBoardState(g, true, now);
    expect(g.status).toBe("waiting");
    expect(g.white?.token).toBe("b1");
    expect(g.black).toBeNull();
  });

  it("POST reset action frees stale opponent instead of starting against a ghost", async () => {
    vi.useFakeTimers();
    const t0 = new Date("2026-01-01T12:00:00Z").getTime();
    vi.setSystemTime(t0);

    const g = createMainGame(t0);
    g.white = { token: "w1", name: "белые", joinedAt: t0, lastSeenAt: t0 };
    g.black = { token: "b1", name: "чёрные", joinedAt: t0, lastSeenAt: t0 };
    g.status = "checkmate";
    g.winner = "w";
    g.finishedAt = t0;
    g.rev = 1;
    await compareAndSwapGame(MAIN_GAME_ID, -1, g);

    // Advance past SPECTATOR_TTL_MS; only black clicks reset
    vi.setSystemTime(t0 + SPECTATOR_TTL_MS + 2000);
    const res = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "reset" }, "b1")
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.game.status).toBe("waiting");
    expect(data.game.you).toBe("w");
    expect(data.game.hasWhite).toBe(true);
    expect(data.game.hasBlack).toBe(false);
  });
});

describe("7. Monotonic rev field for CAS in store.ts", () => {
  it("memory CAS distinguishes missing key (-1) from legacy record without rev (0)", async () => {
    const id = "cas-legacy-test";
    const g = createMainGame(1000);
    g.id = id;
    delete g.rev;

    // Missing key rejects expectedRev = 0
    expect(await compareAndSwapGame(id, 0, g)).toBe(false);
    expect(await getGame(id)).toBeNull();

    // Seed legacy record directly without rev
    if (!globalStore.__CHESS_GAMES__) {
      globalStore.__CHESS_GAMES__ = new Map();
    }
    globalStore.__CHESS_GAMES__.set(id, structuredClone(g));
    expect(getRev(g)).toBe(0);

    // Legacy existing record MUST reject expectedRev = -1
    expect(await compareAndSwapGame(id, -1, { ...g, rev: 1 })).toBe(false);

    // Legacy existing record accepts expectedRev = 0 and upgrades to rev = 1
    expect(await compareAndSwapGame(id, 0, { ...g, rev: 1 })).toBe(true);
    const stored = await getGame(id);
    expect(stored?.rev).toBe(1);

    // Stale expectedRev = 0 now fails
    expect(await compareAndSwapGame(id, 0, { ...g, rev: 2 })).toBe(false);
  });

  it("concurrent heartbeat writes both succeed by retrying on rev conflict without bumping version", async () => {
    const id = "cas-heartbeat-test";
    await mutateGame(id, createMainGame, (g) => {
      g.white = { token: "w1", name: "белые", joinedAt: 1, lastSeenAt: 1 };
      g.black = { token: "b1", name: "чёрные", joinedAt: 1, lastSeenAt: 1 };
      return { changed: true, bumpVersion: true, result: null };
    });

    const before = await getGame(id);
    expect(before?.version).toBe(2);
    expect(before?.rev).toBe(1);

    await Promise.all([
      mutateGame(id, createMainGame, (g) => {
        g.white!.lastSeenAt = 100;
        return { changed: true, bumpVersion: false, result: "w" };
      }),
      mutateGame(id, createMainGame, (g) => {
        g.black!.lastSeenAt = 200;
        return { changed: true, bumpVersion: false, result: "b" };
      }),
    ]);

    const after = await getGame(id);
    expect(after?.version).toBe(2);
    expect(after?.rev).toBe(3);
    expect(after?.white?.lastSeenAt).toBe(100);
    expect(after?.black?.lastSeenAt).toBe(200);
  });

  it("Redis CAS sends expectedRev=-1 for create and increments rev on heartbeat", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example-redis.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";

    let rawStored: string | null = null;
    const evalArgs: unknown[][] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const args = JSON.parse(String(init?.body)) as unknown[];
        if (args[0] === "GET") {
          return new Response(JSON.stringify({ result: rawStored }), { status: 200 });
        }
        if (args[0] === "EVAL") {
          evalArgs.push(args);
          expect(args[1]).toBe(CAS_LUA);
          const expected = Number(args[4]);
          const nextRaw = String(args[5]);
          if (rawStored === null) {
            if (expected === -1) {
              rawStored = nextRaw;
              return new Response(JSON.stringify({ result: 1 }), { status: 200 });
            }
            return new Response(JSON.stringify({ result: 0 }), { status: 200 });
          }
          if (expected === -1) {
            return new Response(JSON.stringify({ result: 0 }), { status: 200 });
          }
          const parsed = JSON.parse(rawStored) as { rev?: number };
          const curRev = typeof parsed.rev === "number" ? parsed.rev : 0;
          if (curRev === expected) {
            rawStored = nextRaw;
            return new Response(JSON.stringify({ result: 1 }), { status: 200 });
          }
          return new Response(JSON.stringify({ result: 0 }), { status: 200 });
        }
        throw new Error(`Unexpected redis command: ${String(args[0])}`);
      })
    );

    const id = "redis-cas-test";
    // 1. Create on missing key sends expectedRev = -1 and writes rev = 1
    await mutateGame(id, createMainGame, (g) => {
      g.white = { token: "w1", name: "белые", joinedAt: 1, lastSeenAt: 1 };
      return { changed: true, bumpVersion: true, result: null };
    });
    expect(Number(evalArgs[0][4])).toBe(-1);
    expect(JSON.parse(rawStored!).rev).toBe(1);
    expect(JSON.parse(rawStored!).version).toBe(2);

    // 2. Heartbeat write sends expectedRev = 1, bumps rev -> 2, preserves version = 2
    await mutateGame(id, createMainGame, (g) => {
      g.white!.lastSeenAt = 500;
      return { changed: true, bumpVersion: false, result: null };
    });
    expect(Number(evalArgs[1][4])).toBe(1);
    expect(JSON.parse(rawStored!).rev).toBe(2);
    expect(JSON.parse(rawStored!).version).toBe(2);

    // 3. Legacy stored record without rev is treated as expectedRev = 0, not missing key
    const legacy = JSON.parse(rawStored!);
    delete legacy.rev;
    rawStored = JSON.stringify(legacy);

    expect(await compareAndSwapGame(id, -1, { ...legacy, rev: 1 })).toBe(false);
    await mutateGame(id, createMainGame, (g) => {
      g.white!.lastSeenAt = 999;
      return { changed: true, bumpVersion: false, result: null };
    });
    expect(Number(evalArgs[evalArgs.length - 1][4])).toBe(0);
    expect(JSON.parse(rawStored!).rev).toBe(1);
  });
});

describe("End-to-end room scenarios", () => {
  it("closing tab after checkmate drops closed player on rotation and keeps active player color", () => {
    const t0 = 5_000_000;
    const g = createMainGame(t0);
    g.white = { token: "w1", name: "белые", joinedAt: t0, lastSeenAt: t0 };
    g.black = {
      token: "b1",
      name: "чёрные",
      joinedAt: t0,
      lastSeenAt: t0 + SPECTATOR_TTL_MS,
    };
    g.queue = [
      {
        token: "q1",
        name: "наблюдатель",
        joinedAt: t0,
        lastSeenAt: t0 + SPECTATOR_TTL_MS,
      },
    ];
    g.status = "checkmate";
    g.winner = "w";
    g.finishedAt = t0;

    // White closed tab after checkmate -> inactive past SPECTATOR_TTL_MS
    const now = t0 + SPECTATOR_TTL_MS + NEXT_MATCH_DELAY_MS;
    maintainMainGame(g, now);

    expect(g.status).toBe("playing");
    expect(g.white?.token).toBe("q1");
    expect(g.black?.token).toBe("b1");
    expect(g.queue).toHaveLength(0);
  });

  it("leaving before the first move frees the seat and immediately seats next queued player", () => {
    const t0 = 6_000_000;
    const g = createMainGame(t0);
    g.white = { token: "w1", name: "белые", joinedAt: t0, lastSeenAt: t0 };
    g.black = { token: "b1", name: "чёрные", joinedAt: t0, lastSeenAt: t0 };
    g.queue = [{ token: "q1", name: "наблюдатель", joinedAt: t0, lastSeenAt: t0 }];
    g.status = "playing";
    g.moves = [];

    leavePlayerSeat(g, "w", t0 + 1000);
    expect(g.status).toBe("playing");
    expect(g.white?.token).toBe("q1");
    expect(g.black?.token).toBe("b1");
    expect(g.endReason).toBeNull();
    expect(g.queue).toHaveLength(0);

    // Without queue, leaving before first move puts remaining player in waiting
    leavePlayerSeat(g, "b", t0 + 2000);
    expect(g.status).toBe("waiting");
    expect(g.white?.token).toBe("q1");
    expect(g.black).toBeNull();
    expect(g.endReason).toBeNull();
  });

  it("returning after dropping out of queue lets visitor rejoin the queue", async () => {
    vi.useFakeTimers();
    const t0 = new Date("2026-01-01T12:00:00Z").getTime();
    vi.setSystemTime(t0);

    const w = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    const b = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    const s = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    expect(s.role).toBe("spectator");
    expect(s.game.queuePosition).toBe(1);

    // Players keep polling, spectator disappears past SPECTATOR_TTL_MS
    vi.setSystemTime(t0 + 20_000);
    await getMain(makeJsonReq("http://test/api/games/main", "GET", undefined, w.token));
    await getMain(makeJsonReq("http://test/api/games/main", "GET", undefined, b.token));

    vi.setSystemTime(t0 + SPECTATOR_TTL_MS + 1000);
    const afterDropRes = await getMain(
      makeJsonReq("http://test/api/games/main", "GET", undefined, s.token)
    );
    const afterDrop = await afterDropRes.json();
    expect(afterDrop.game.you).toBe("spectator");
    expect(afterDrop.game.queuePosition).toBeNull();

    // Client rejoins via POST
    const rejoinRes = await joinMain(
      makeJsonReq("http://test/api/games/main", "POST", { token: s.token }, s.token)
    );
    const rejoined = await rejoinRes.json();
    expect(rejoined.role).toBe("spectator");
    expect(rejoined.token).toBeTruthy();
    expect(rejoined.game.queuePosition).toBe(1);
    expect(rejoined.game.spectatorCount).toBe(1);
  });
});

describe("Resign and takeback actions", () => {
  it("resign ends the game with endReason='resigned' while keeping both players seated", async () => {
    const w = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    const b = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();

    await moveMain(
      makeJsonReq("http://test/api/games/main/move", "POST", { from: "e2", to: "e4" }, w.token)
    );

    const res = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "resign" }, w.token)
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.game.status).toBe("resigned");
    expect(data.game.endReason).toBe("resigned");
    expect(data.game.winner).toBe("b");
    expect(data.game.hasWhite).toBe(true);
    expect(data.game.hasBlack).toBe(true);
    expect(data.game.you).toBe("w");

    const bView = await (
      await getMain(makeJsonReq("http://test/api/games/main", "GET", undefined, b.token))
    ).json();
    expect(bView.game.you).toBe("b");
    expect(bView.game.winner).toBe("b");
  });

  it("takeback requires opponent approval and undoes 1 ply (no reply) or 2 plies (after reply)", async () => {
    const w = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();
    const b = await (await joinMain(makeJsonReq("http://test/api/games/main", "POST", {}))).json();

    // Cannot request takeback with no moves
    const emptyReq = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_offer" }, w.token)
    );
    expect(emptyReq.status).toBe(409);

    // White plays 1. e4 -> offers takeback -> self-accept rejected -> Black accepts (1 ply undone)
    await moveMain(
      makeJsonReq("http://test/api/games/main/move", "POST", { from: "e2", to: "e4" }, w.token)
    );
    const offer1 = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_offer" }, w.token)
    );
    expect(offer1.status).toBe(200);
    expect((await offer1.json()).game.takebackOffer).toBe("w");

    const selfAccept = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_accept" }, w.token)
    );
    expect(selfAccept.status).toBe(409);

    const accept1 = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_accept" }, b.token)
    );
    expect(accept1.status).toBe(200);
    const after1 = (await accept1.json()).game;
    expect(after1.moves).toHaveLength(0);
    expect(after1.turn).toBe("w");
    expect(after1.takebackOffer).toBeNull();
    expect(after1.pgn).toBe("");

    // White plays 1. e4, Black plays 1... e5 -> White offers -> Black declines
    await moveMain(
      makeJsonReq("http://test/api/games/main/move", "POST", { from: "e2", to: "e4" }, w.token)
    );
    await moveMain(
      makeJsonReq("http://test/api/games/main/move", "POST", { from: "e7", to: "e5" }, b.token)
    );
    await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_offer" }, w.token)
    );
    const decline = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_decline" }, b.token)
    );
    expect(decline.status).toBe(200);
    const afterDecline = (await decline.json()).game;
    expect(afterDecline.moves).toHaveLength(2);
    expect(afterDecline.takebackOffer).toBeNull();

    // White offers again -> Black accepts -> 2 plies undone back to White's turn
    await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_offer" }, w.token)
    );
    const accept2 = await actionMain(
      makeJsonReq("http://test/api/games/main/action", "POST", { action: "takeback_accept" }, b.token)
    );
    expect(accept2.status).toBe(200);
    const after2 = (await accept2.json()).game;
    expect(after2.moves).toHaveLength(0);
    expect(after2.turn).toBe("w");
    expect(after2.takebackOffer).toBeNull();
    expect(after2.lastMove).toBeNull();
  });
});

