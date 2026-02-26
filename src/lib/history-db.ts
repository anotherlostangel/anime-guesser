import type { MultiplayerPlayer, MultiplayerRoom } from "./multiplayer";

export type RoomHistoryPlayer = Pick<
  MultiplayerPlayer,
  | "userId"
  | "login"
  | "nickname"
  | "avatarId"
  | "score"
  | "answered"
  | "correct"
  | "firstCorrect"
  | "totalAnswerMs"
>;

export type RoomHistoryRecord = {
  id: string;
  roomId: string;
  ownerUserId: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number;
  settings: {
    answerTimerSec: number;
    revealTimerSec: number;
    questionLimit: number;
    maxPlayers: number;
  };
  roundsPlayed: number;
  players: RoomHistoryPlayer[];
};

const DB_NAME = "afg_history_db";
const DB_VERSION = 1;
const STORE_NAME = "multiplayer_games";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("finishedAt", "finishedAt", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open DB"));
  });
}

function toHistoryRecord(room: MultiplayerRoom): RoomHistoryRecord | null {
  if (room.status !== "finished" || !room.game || !room.game.finishedAt) {
    return null;
  }

  return {
    id: `${room.id}:${room.game.finishedAt}`,
    roomId: room.id,
    ownerUserId: room.ownerUserId,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    finishedAt: room.game.finishedAt,
    settings: {
      answerTimerSec: room.settings.answerTimerSec,
      revealTimerSec: room.settings.revealTimerSec,
      questionLimit: room.settings.questionLimit,
      maxPlayers: room.settings.maxPlayers,
    },
    roundsPlayed: room.game.rounds.length,
    players: room.players.map((player) => ({
      userId: player.userId,
      login: player.login,
      nickname: player.nickname,
      avatarId: player.avatarId,
      score: player.score,
      answered: player.answered,
      correct: player.correct,
      firstCorrect: player.firstCorrect ?? 0,
      totalAnswerMs: player.totalAnswerMs,
    })),
  };
}

export async function saveRoomHistory(room: MultiplayerRoom): Promise<void> {
  const record = toHistoryRecord(room);
  if (!record) return;

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Failed to persist room history"));
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
  });
  db.close();
}
