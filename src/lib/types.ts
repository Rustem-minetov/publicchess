export type PieceColor = "w" | "b";

export type GameStatus =
  | "waiting"
  | "playing"
  | "checkmate"
  | "stalemate"
  | "draw"
  | "timeout"
  | "resigned";

export interface MoveRecord {
  san: string;
  from: string;
  to: string;
  color: PieceColor;
  fen: string;
  timestamp: number;
  captured?: string;
}

export interface PlayerSlot {
  token: string;
  name: string;
  joinedAt: number;
}

export interface GameState {
  id: string;
  version: number;
  createdAt: number;
  baseTimeMs: number;
  incrementMs: number;
  fen: string;
  pgn: string;
  moves: MoveRecord[];
  lastMove: { from: string; to: string } | null;
  turn: PieceColor;
  status: GameStatus;
  winner: PieceColor | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastClockUpdateAt: number | null;
  white: PlayerSlot | null;
  black: PlayerSlot | null;
  drawOffer: PieceColor | null;
  rematchGameId: string | null;
  creatorToken: string;
}

export interface PublicGameState {
  id: string;
  version: number;
  createdAt: number;
  baseTimeMs: number;
  incrementMs: number;
  fen: string;
  pgn: string;
  moves: MoveRecord[];
  lastMove: { from: string; to: string } | null;
  turn: PieceColor;
  status: GameStatus;
  winner: PieceColor | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastClockUpdateAt: number | null;
  whiteName: string | null;
  blackName: string | null;
  hasWhite: boolean;
  hasBlack: boolean;
  drawOffer: PieceColor | null;
  rematchGameId: string | null;
  you: PieceColor | "spectator" | null;
  serverTime: number;
  storageMode: "redis" | "memory";
}

export interface SavedGameSummary {
  id: string;
  color: PieceColor;
  token: string;
  name: string;
  createdAt: number;
  baseMinutes: number;
  incrementSeconds: number;
}

