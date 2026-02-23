import { io, type Socket } from "socket.io-client";
import type { AuthUser } from "./auth";

export type MultiplayerPlayer = {
  userId: string;
  login: string | null;
  nickname: string;
  avatarId: string;
  joinedAt: number;
  isOnline: boolean;
  score: number;
  answered: number;
  correct: number;
  totalAnswerMs: number;
};

export type MultiplayerAnswer = {
  animeId: string;
  answeredAt: number;
  elapsedMs: number;
  isCorrect: boolean;
};

export type MultiplayerRoundPlan = {
  questionIndex: number;
  questionId: string;
  questionImage: string;
  correctAnimeId: string;
  optionAnimeIds: string[];
};

export type MultiplayerGame = {
  seed: number;
  rounds: MultiplayerRoundPlan[];
  currentRound: number;
  phase: "answering" | "reveal" | "finished";
  roundStartedAt: number;
  answerDeadlineAt: number | null;
  revealUntilAt: number | null;
  responses: Record<string, MultiplayerAnswer>;
  revealResponses: Record<string, MultiplayerAnswer>;
  finishedAt: number | null;
  isPaused: boolean;
  pauseUntilAt: number | null;
};

export type MultiplayerRoomSettings = {
  answerTimerSec: number;
  revealTimerSec: number;
  questionLimit: number;
  maxPlayers: number;
  selectedAnimeIds: string[];
};

export type MultiplayerRoom = {
  id: string;
  ownerUserId: string;
  createdAt: number;
  updatedAt: number;
  status: "lobby" | "playing" | "finished";
  invite: {
    code: string;
    version: number;
    expiresAt: number;
  };
  kickedByInviteVersion: Record<string, number>;
  directInvites: string[];
  players: MultiplayerPlayer[];
  settings: MultiplayerRoomSettings;
  game: MultiplayerGame | null;
  historySaved: boolean;
};

export type MultiplayerState = {
  rooms: Record<string, MultiplayerRoom>;
  revision: number;
  updatedAt: number;
};

type UserSyncPayload = {
  myRoom: MultiplayerRoom | null;
  invitedRooms: MultiplayerRoom[];
};

export type OnlinePlayer = {
  userId: string;
  login: string | null;
  nickname: string;
  avatarId: string;
  isGuest: boolean;
  isOnline: boolean;
};

export type ActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

type JsonLike = Record<string, unknown> | null;

const listeners = new Set<(state: MultiplayerState) => void>();

let socket: Socket | null = null;
let syncInFlight: Promise<void> | null = null;
let state: MultiplayerState = {
  rooms: {},
  revision: 0,
  updatedAt: 0,
};

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function nextStateFromSync(payload: UserSyncPayload): MultiplayerState {
  const rooms: Record<string, MultiplayerRoom> = {};
  if (payload.myRoom) {
    rooms[payload.myRoom.id] = {
      ...payload.myRoom,
      historySaved: true,
    };
  }
  for (const inviteRoom of payload.invitedRooms) {
    rooms[inviteRoom.id] = {
      ...inviteRoom,
      historySaved: true,
    };
  }

  return {
    rooms,
    revision: state.revision + 1,
    updatedAt: Date.now(),
  };
}

function emitState(): void {
  const snapshot = getMultiplayerState();
  for (const listener of listeners) {
    listener(snapshot);
  }
}

function applySync(payload: UserSyncPayload): void {
  state = nextStateFromSync(payload);
  emitState();
}

async function readJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function parseApiError(response: Response): Promise<string> {
  const payload = await readJson<{ error?: unknown }>(response);
  if (payload && typeof payload.error === "string" && payload.error.trim().length > 0) {
    return payload.error;
  }
  return `Request failed (${response.status})`;
}

async function refreshState(): Promise<void> {
  const response = await fetch("/api/multiplayer/state", {
    credentials: "include",
  });

  if (response.status === 401) {
    state = {
      rooms: {},
      revision: state.revision + 1,
      updatedAt: Date.now(),
    };
    emitState();
    return;
  }
  if (!response.ok) {
    throw new Error(await parseApiError(response));
  }

  const payload = (await response.json()) as UserSyncPayload;
  applySync(payload);
}

function ensureSocket(): void {
  if (socket) return;

  socket = io({
    withCredentials: true,
    transports: ["websocket", "polling"],
  });

  socket.on("connect", () => {
    void refreshState();
  });
  socket.on("multiplayer:sync", (payload: UserSyncPayload) => {
    applySync(payload);
  });
  socket.on("multiplayer:deleted", () => {
    void refreshState();
  });
}

async function scheduleRefresh(): Promise<void> {
  if (!syncInFlight) {
    syncInFlight = refreshState().finally(() => {
      syncInFlight = null;
    });
  }
  await syncInFlight;
}

async function postAction<T>(
  path: string,
  body: Record<string, unknown>
): Promise<ActionResult<T>> {
  try {
    const response = await fetch(path, {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const payload = (await readJson<JsonLike>(response)) ?? {};
    if (!response.ok) {
      return { ok: false, error: await parseApiError(response) };
    }

    if (payload && typeof payload === "object" && "ok" in payload) {
      const parsed = payload as ActionResult<T>;
      if (parsed.ok) {
        await scheduleRefresh();
      }
      return parsed;
    }

    await scheduleRefresh();
    return { ok: true, value: payload as T };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function resetMultiplayerClient(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
  state = {
    rooms: {},
    revision: state.revision + 1,
    updatedAt: Date.now(),
  };
  emitState();
}

export function getMultiplayerState(): MultiplayerState {
  return clone(state);
}

export function subscribeMultiplayerState(
  listener: (snapshot: MultiplayerState) => void
): () => void {
  ensureSocket();
  listeners.add(listener);
  listener(getMultiplayerState());
  void scheduleRefresh();
  return () => {
    listeners.delete(listener);
  };
}

export function findMyRoom(
  currentState: MultiplayerState,
  userId: string
): MultiplayerRoom | null {
  const rooms = Object.values(currentState.rooms);
  for (const room of rooms) {
    if (room.players.some((player) => player.userId === userId)) {
      return room;
    }
  }
  return null;
}

export function listInvitedRooms(
  currentState: MultiplayerState,
  userId: string
): MultiplayerRoom[] {
  return Object.values(currentState.rooms)
    .filter(
      (room) =>
        room.status === "lobby" &&
        room.directInvites.includes(userId) &&
        !room.players.some((player) => player.userId === userId)
    )
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

export function buildInvitePath(room: MultiplayerRoom): string {
  const query = new URLSearchParams({
    room: room.id,
    invite: room.invite.code,
  });
  return `/multiplayer?${query.toString()}`;
}

export function parseInviteSearch(search: string): {
  roomId: string;
  inviteCode: string;
} | null {
  const params = new URLSearchParams(search);
  const roomId = params.get("room")?.trim() ?? "";
  const inviteCode = params.get("invite")?.trim() ?? "";
  if (!roomId || !inviteCode) return null;
  return { roomId, inviteCode };
}

export async function searchOnlinePlayers(query: string): Promise<OnlinePlayer[]> {
  const url = new URL("/api/multiplayer/search", window.location.origin);
  url.searchParams.set("q", query);

  const response = await fetch(url.pathname + url.search, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(await parseApiError(response));
  }
  const payload = (await response.json()) as { players?: OnlinePlayer[] };
  return Array.isArray(payload.players) ? payload.players : [];
}

export async function createRoom(input: {
  owner: AuthUser;
  answerTimerSec: number;
  revealTimerSec: number;
  questionLimit?: number;
  selectedAnimeIds?: string[];
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/create", {
    answerTimerSec: input.answerTimerSec,
    revealTimerSec: input.revealTimerSec,
    questionLimit: input.questionLimit,
    selectedAnimeIds: input.selectedAnimeIds,
  });
}

export async function regenerateInviteLink(input: {
  roomId: string;
  ownerUserId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/regenerate-invite", {
    roomId: input.roomId,
  });
}

export async function updateRoomTimers(input: {
  roomId: string;
  ownerUserId: string;
  answerTimerSec: number;
  revealTimerSec: number;
  questionLimit?: number;
  selectedAnimeIds?: string[];
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/update-settings", {
    roomId: input.roomId,
    answerTimerSec: input.answerTimerSec,
    revealTimerSec: input.revealTimerSec,
    questionLimit: input.questionLimit,
    selectedAnimeIds: input.selectedAnimeIds,
  });
}

export async function invitePlayerDirect(input: {
  roomId: string;
  ownerUserId: string;
  targetUserId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/invite-player", {
    roomId: input.roomId,
    targetUserId: input.targetUserId,
  });
}

export async function joinRoomByInvite(input: {
  roomId: string;
  inviteCode: string;
  user: AuthUser;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/join-invite", {
    roomId: input.roomId,
    inviteCode: input.inviteCode,
  });
}

export async function joinRoomByDirectInvite(input: {
  roomId: string;
  user: AuthUser;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/join-direct", {
    roomId: input.roomId,
  });
}

export async function transferRoomOwnership(input: {
  roomId: string;
  ownerUserId: string;
  targetUserId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/transfer-owner", {
    roomId: input.roomId,
    targetUserId: input.targetUserId,
  });
}

export async function leaveRoom(input: {
  roomId: string;
  userId: string;
}): Promise<ActionResult<MultiplayerRoom | null>> {
  return postAction<MultiplayerRoom | null>("/api/multiplayer/rooms/leave", {
    roomId: input.roomId,
  });
}

export async function leaveCurrentLobby(): Promise<ActionResult<null>> {
  return postAction<null>("/api/multiplayer/rooms/leave-current", {});
}

export async function kickPlayer(input: {
  roomId: string;
  ownerUserId: string;
  targetUserId: string;
}): Promise<ActionResult<MultiplayerRoom | null>> {
  return postAction<MultiplayerRoom | null>("/api/multiplayer/rooms/kick", {
    roomId: input.roomId,
    targetUserId: input.targetUserId,
  });
}

export async function deleteRoom(input: {
  roomId: string;
  ownerUserId: string;
}): Promise<ActionResult<null>> {
  return postAction<null>("/api/multiplayer/rooms/delete", {
    roomId: input.roomId,
  });
}

export async function startRoomGame(input: {
  roomId: string;
  ownerUserId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/start", {
    roomId: input.roomId,
  });
}

export async function submitRoomAnswer(input: {
  roomId: string;
  userId: string;
  animeId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/answer", {
    roomId: input.roomId,
    animeId: input.animeId,
  });
}

export async function advanceRoomTimers(input: {
  roomId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  await scheduleRefresh();
  const room = state.rooms[input.roomId];
  if (!room) {
    return { ok: false, error: "Room not found." };
  }
  return { ok: true, value: clone(room) };
}

export async function resetFinishedRoomToLobby(input: {
  roomId: string;
  ownerUserId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/reset-finished", {
    roomId: input.roomId,
  });
}

export async function markRoomHistorySaved(): Promise<ActionResult<MultiplayerRoom>> {
  return { ok: false, error: "History is saved on server automatically." };
}

export async function syncUserProfileInRooms(): Promise<ActionResult<null>> {
  return { ok: true, value: null };
}
