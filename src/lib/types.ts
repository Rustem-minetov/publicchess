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
  lastSeenAt: number;
}

export type GameEndReason = "left" | "disconnect" | "resigned";

export interface GameState {
  id: string;
  version: number;
  rev?: number;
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
  endReason?: GameEndReason | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastClockUpdateAt: number | null;
  white: PlayerSlot | null;
  black: PlayerSlot | null;
  queue?: PlayerSlot[];
  finishedAt?: number | null;
  disconnectedSide?: PieceColor | null;
  disconnectForfeitAt?: number | null;
  drawOffer: PieceColor | null;
  takebackOffer?: PieceColor | null;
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
  endReason: GameEndReason | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastClockUpdateAt: number | null;
  whiteName: string | null;
  blackName: string | null;
  hasWhite: boolean;
  hasBlack: boolean;
  drawOffer: PieceColor | null;
  takebackOffer: PieceColor | null;
  rematchGameId: string | null;
  you: PieceColor | "spectator" | null;
  spectatorCount: number;
  queuePosition: number | null;
  nextMatchAt: number | null;
  disconnectedSide: PieceColor | null;
  disconnectForfeitAt: number | null;
  serverTime: number;
  storageMode: "redis" | "memory";
}
