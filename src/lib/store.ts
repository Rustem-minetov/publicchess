import crypto from "crypto";
import type { GameState } from "./types";

const GAME_TTL_SECONDS = 60 * 60 * 24; // 24 hours

function getRedisConfig(): { url: string; token: string } | null {
  const url =
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

  if (url && token) {
    return { url: url.replace(/\/$/, ""), token };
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

function cleanupMemoryMap(map: Map<string, GameState>) {
  if (map.size < 200) return;
  const cutoff = Date.now() - GAME_TTL_SECONDS * 1000;
  for (const [id, game] of map.entries()) {
    if (game.createdAt < cutoff) {
      map.delete(id);
    }
  }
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

  const data = (await res.json()) as { result: T };
  return data.result ?? null;
}

export function generateGameId(): string {
  // Short, clean, URL-friendly room code (8 chars)
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(8);
  let id = "";
  for (let i = 0; i < 8; i++) {
    id += alphabet[bytes[i] % alphabet.length];
  }
  return id;
}

export function generatePlayerToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

function gameKey(id: string): string {
  return `rapidchess:game:${id.toLowerCase()}`;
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
  return map.get(normalizedId) ?? null;
}

export async function saveGame(game: GameState): Promise<GameState> {
  const normalizedId = game.id.trim().toLowerCase();
  game.id = normalizedId;

  if (getRedisConfig()) {
    await redisCommand([
      "SET",
      gameKey(normalizedId),
      JSON.stringify(game),
      "EX",
      GAME_TTL_SECONDS,
    ]);
    return game;
  }

  const map = getMemoryMap();
  cleanupMemoryMap(map);
  map.set(normalizedId, game);
  return game;
}

