import crypto from "crypto";
import type { GameState } from "./types";

const GAME_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getRedisConfig(): { url: string; token: string } | null {
  const directUrl =
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const directToken =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

  if (directUrl && directToken) {
    return { url: directUrl.replace(/\/$/, ""), token: directToken };
  }

  // Fallback for custom-prefixed Vercel Upstash integrations
  for (const [key, value] of Object.entries(process.env)) {
    if (!value) continue;
    if (key.endsWith("_REDIS_REST_URL") || key.endsWith("_KV_REST_API_URL")) {
      const tokenKey = key.replace(/_URL$/, "_TOKEN");
      const tokenValue = process.env[tokenKey];
      if (tokenValue) {
        return { url: value.replace(/\/$/, ""), token: tokenValue };
      }
    }
  }

  return null;
}

export function getStorageMode(): "redis" | "memory" {
  return getRedisConfig() ? "redis" : "memory";
}

const globalStore = globalThis as typeof globalThis & {
  __CHESS_GAMES__?: Map<string, GameState>;
};

function getMemoryMap(): Map<string, GameState> {
  if (!globalStore.__CHESS_GAMES__) {
    globalStore.__CHESS_GAMES__ = new Map<string, GameState>();
  }
  return globalStore.__CHESS_GAMES__;
}

async function redisCommand<T = unknown>(
  args: (string | number)[]
): Promise<T | null> {
  const cfg = getRedisConfig();
  if (!cfg) return null;

  const res = await fetch(cfg.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Redis error: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { result?: T; error?: string };
  if (data.error) {
    throw new Error(`Redis command error: ${data.error}`);
  }
  return data.result ?? null;
}

export const CAS_LUA = `
local current = redis.call("GET", KEYS[1])
local expected = tonumber(ARGV[1])
if not current then
  if expected == -1 then
    redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
    return 1
  end
  return 0
end
if expected == -1 then
  return 0
end
local ok, decoded = pcall(cjson.decode, current)
if not ok or not decoded then
  return 0
end
local currentRev = tonumber(decoded.rev)
if currentRev == nil then
  currentRev = 0
end
if currentRev ~= expected then
  return 0
end
redis.call("SET", KEYS[1], ARGV[2], "EX", tonumber(ARGV[3]))
return 1
`;

export function getRev(game: GameState): number {
  return typeof game.rev === "number" && Number.isFinite(game.rev)
    ? game.rev
    : 0;
}

export function generatePlayerToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

function gameKey(id: string): string {
  return `publicchess:game:${id.toLowerCase()}`;
}

function cloneGame(game: GameState): GameState {
  return JSON.parse(JSON.stringify(game)) as GameState;
}

export async function getGame(id: string): Promise<GameState | null> {
  const normalizedId = id.trim().toLowerCase();
  if (!normalizedId) return null;

  if (getRedisConfig()) {
    const raw = await redisCommand<string>(["GET", gameKey(normalizedId)]);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as GameState;
    } catch {
      return null;
    }
  }

  const map = getMemoryMap();
  const found = map.get(normalizedId);
  return found ? cloneGame(found) : null;
}

/**
 * Atomically writes `nextGame` only if the stored `rev` matches `expectedRev`.
 * Pass `expectedRev = -1` to create a new record only if the key does not exist.
 * Existing records without `rev` are treated as `rev = 0`.
 */
export async function compareAndSwapGame(
  id: string,
  expectedRev: number,
  nextGame: GameState
): Promise<boolean> {
  const normalizedId = id.trim().toLowerCase();
  nextGame.id = normalizedId;

  if (getRedisConfig()) {
    const result = await redisCommand<number>([
      "EVAL",
      CAS_LUA,
      1,
      gameKey(normalizedId),
      expectedRev,
      JSON.stringify(nextGame),
      GAME_TTL_SECONDS,
    ]);
    return result === 1;
  }

  const map = getMemoryMap();
  const current = map.get(normalizedId);
  if (!current) {
    if (expectedRev !== -1) return false;
    map.set(normalizedId, cloneGame(nextGame));
    return true;
  }

  if (expectedRev === -1) return false;
  if (getRev(current) !== expectedRev) return false;
  map.set(normalizedId, cloneGame(nextGame));
  return true;
}

export interface MutateResult<T> {
  game: GameState;
  result: T;
  now: number;
}

/**
 * Atomic read-modify-write helper with optimistic retry loop.
 * Uses Redis Lua CAS when Redis is configured, preventing lost updates
 * when multiple visitors join, move, or poll simultaneously.
 */
export async function mutateGame<T>(
  id: string,
  createInitial: (now: number) => GameState,
  mutator: (
    game: GameState,
    now: number
  ) => { changed: boolean; bumpVersion?: boolean; result: T },
  maxRetries = 6
): Promise<MutateResult<T>> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const now = Date.now();
    const existing = await getGame(id);

    if (!existing) {
      const initial = createInitial(now);
      const outcome = mutator(initial, now);
      if (outcome.changed && outcome.bumpVersion !== false) {
        initial.version += 1;
      }
      initial.rev = 1;
      const saved = await compareAndSwapGame(id, -1, initial);
      if (saved) {
        return { game: initial, result: outcome.result, now };
      }
      continue;
    }

    const expectedRev = getRev(existing);
    const expectedVersion = existing.version;
    const outcome = mutator(existing, now);

    if (!outcome.changed) {
      return { game: existing, result: outcome.result, now };
    }

    if (outcome.bumpVersion !== false) {
      existing.version += 1;
    } else {
      existing.version = expectedVersion;
    }
    existing.rev = expectedRev + 1;

    const saved = await compareAndSwapGame(id, expectedRev, existing);
    if (saved) {
      return { game: existing, result: outcome.result, now };
    }
  }

  throw new Error("Conflict while updating game state, please retry");
}
