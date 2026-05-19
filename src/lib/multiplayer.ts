import { io, type Socket } from "socket.io-client";
import type { AuthUser } from "./auth";
import { i18n, interpolate, localizeApiError } from "./i18n";
import { PRESENCE_HEARTBEAT_INTERVAL_MS } from "./presence";
import type { MultiplayerGameMode } from "./multiplayer-snapshot";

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
  firstCorrect: number;
  streak: number;
  totalAnswerMs: number;
};

export type MultiplayerAnswer = {
  animeId: string;
  answeredAt: number;
  elapsedMs: number;
  isCorrect?: boolean;
};

export type MultiplayerRoundPlan = {
  questionIndex: number;
  questionId: string;
  questionImage: string;
  questionAudio: string;
  questionVideo: string;
  mediaStartAt: number | null;
  mediaClipStartSec: number;
  mediaClipDurationSec: number;
  characterName?: string;
  characterImage?: string;
  correctAnimeId?: string;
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
  frameShowAt: number | null;
  frameHideAt: number | null;
  gameMode: MultiplayerGameMode;
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
  responses: Record<string, MultiplayerAnswer>;
  revealResponses: Record<string, MultiplayerAnswer>;
  finishedAt: number | null;
  isPaused: boolean;
  pauseUntilAt: number | null;
  nextRoundPrefetch?: {
    questionAudio: string;
    questionVideo: string;
  } | null;
};

export type MultiplayerRoomSettings = {
  answerTimerSec: number;
  revealTimerSec: number;
  gameMode: MultiplayerGameMode;
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
  withVideo: boolean;
  videoSound: boolean;
  clipStartMode: "from_start" | "random";
  clipDurationSec: number;
  characterShowImageFromStart: boolean;
  characterPositionLimit: number | null;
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
  invite:
    | {
        code: string;
        version: number;
        expiresAt: number;
      }
    | null;
  kickedByInviteVersion: Record<string, number>;
  directInvites: string[];
  lobbyResetRequest: {
    requestedByUserId: string;
    requestedAt: number;
    expiresAt: number;
  } | null;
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
  serverNow: number;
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
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let serverTimeOffsetMs = 0;
let serverTimeOffsetInitialized = false;
const SERVER_OFFSET_SMOOTHING_ALPHA = 0.35;
const SERVER_OFFSET_LARGE_JUMP_MS = 300;
let state: MultiplayerState = {
  rooms: {},
  revision: 0,
  updatedAt: 0,
};

function stopHeartbeat(): void {
  if (!heartbeatTimer) return;
  clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

function startHeartbeat(): void {
  if (!socket || heartbeatTimer) return;

  socket.emit("multiplayer:heartbeat");
  heartbeatTimer = setInterval(() => {
    socket?.emit("multiplayer:heartbeat");
  }, PRESENCE_HEARTBEAT_INTERVAL_MS);
}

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

function updateServerTimeOffset(
  serverNow: number,
  timing?: {
    requestStartedAt?: number;
    responseReceivedAt?: number;
  }
): void {
  let measuredOffsetMs = serverNow - Date.now();
  if (
    typeof timing?.requestStartedAt === "number" &&
    typeof timing.responseReceivedAt === "number"
  ) {
    const clientMidpoint =
      timing.requestStartedAt +
      (timing.responseReceivedAt - timing.requestStartedAt) / 2;
    measuredOffsetMs = serverNow - clientMidpoint;
  }

  if (!serverTimeOffsetInitialized) {
    serverTimeOffsetMs = measuredOffsetMs;
    serverTimeOffsetInitialized = true;
    return;
  }

  const deltaMs = measuredOffsetMs - serverTimeOffsetMs;
  if (Math.abs(deltaMs) >= SERVER_OFFSET_LARGE_JUMP_MS) {
    serverTimeOffsetMs = measuredOffsetMs;
    return;
  }

  serverTimeOffsetMs += deltaMs * SERVER_OFFSET_SMOOTHING_ALPHA;
}

function applySync(
  payload: UserSyncPayload,
  timing?: {
    requestStartedAt?: number;
    responseReceivedAt?: number;
  }
): void {
  if (Number.isFinite(payload.serverNow)) {
    updateServerTimeOffset(payload.serverNow, timing);
  }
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
    return localizeApiError(payload.error);
  }
  return interpolate(i18n.errors.requestFailed, { status: response.status });
}

async function refreshState(): Promise<void> {
  const requestStartedAt = Date.now();
  const response = await fetch("/api/multiplayer/state", {
    credentials: "include",
  });
  const responseReceivedAt = Date.now();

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
  applySync(payload, {
    requestStartedAt,
    responseReceivedAt,
  });
}

function ensureSocket(): void {
  if (socket) return;

  socket = io({
    withCredentials: true,
    transports: ["websocket", "polling"],
  });

  socket.on("connect", () => {
    startHeartbeat();
    void refreshState();
  });
  socket.on("disconnect", () => {
    stopHeartbeat();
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
      error: localizeApiError(
        error instanceof Error ? error.message : String(error)
      ),
    };
  }
}

export function resetMultiplayerClient(): void {
  stopHeartbeat();
  if (socket) {
    socket.disconnect();
    socket = null;
  }
  serverTimeOffsetMs = 0;
  serverTimeOffsetInitialized = false;
  state = {
    rooms: {},
    revision: state.revision + 1,
    updatedAt: Date.now(),
  };
  emitState();
}

export function getServerSyncedNowMs(): number {
  return Date.now() + serverTimeOffsetMs;
}

export function getServerTimeOffsetMs(): number {
  return serverTimeOffsetMs;
}

export function getMultiplayerState(): MultiplayerState {
  return clone(state);
}

export async function forceRefreshMultiplayerState(): Promise<void> {
  await scheduleRefresh();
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
  if (!room.invite) {
    if (room.settings.gameMode === "opening") {
      return "/multiplayer?mode=opening";
    }
    return "/multiplayer";
  }
  const query = new URLSearchParams();
  if (room.settings.gameMode === "opening") {
    query.set("mode", "opening");
  }
  query.set("invite", room.invite.code);
  return `/multiplayer?${query.toString()}`;
}

export function parseInviteSearch(search: string): {
  roomId: string | null;
  inviteCode: string;
} | null {
  const params = new URLSearchParams(search);
  const roomId = params.get("room")?.trim() ?? "";
  const inviteCode = params.get("invite")?.trim() ?? "";
  if (!inviteCode) return null;
  return { roomId: roomId || null, inviteCode };
}

export async function searchOnlinePlayers(query: string): Promise<OnlinePlayer[]> {
  const url = new URL("/api/multiplayer/search", window.location.origin);
  url.searchParams.set("q", query);

  let response: Response;
  try {
    response = await fetch(url.pathname + url.search, {
      credentials: "include",
    });
  } catch (error) {
    throw new Error(
      localizeApiError(error instanceof Error ? error.message : String(error))
    );
  }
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
  gameMode?: MultiplayerGameMode;
  quickFrameMode?: boolean;
  quickFrameDurationMs?: number;
  withVideo?: boolean;
  videoSound?: boolean;
  clipStartMode?: "from_start" | "random";
  clipDurationSec?: number;
  characterShowImageFromStart?: boolean;
  characterPositionLimit?: number | null;
  questionLimit?: number;
  selectedAnimeIds?: string[];
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/create", {
    answerTimerSec: input.answerTimerSec,
    revealTimerSec: input.revealTimerSec,
    gameMode: input.gameMode,
    quickFrameMode: input.quickFrameMode,
    quickFrameDurationMs: input.quickFrameDurationMs,
    withVideo: input.withVideo,
    videoSound: input.videoSound,
    clipStartMode: input.clipStartMode,
    clipDurationSec: input.clipDurationSec,
    characterShowImageFromStart: input.characterShowImageFromStart,
    characterPositionLimit: input.characterPositionLimit,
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
  gameMode?: MultiplayerGameMode;
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
  withVideo?: boolean;
  videoSound?: boolean;
  clipStartMode?: "from_start" | "random";
  clipDurationSec?: number;
  characterShowImageFromStart?: boolean;
  characterPositionLimit?: number | null;
  questionLimit?: number;
  selectedAnimeIds?: string[];
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/update-settings", {
    roomId: input.roomId,
    answerTimerSec: input.answerTimerSec,
    revealTimerSec: input.revealTimerSec,
    gameMode: input.gameMode,
    quickFrameMode: input.quickFrameMode,
    quickFrameDurationMs: input.quickFrameDurationMs,
    withVideo: input.withVideo,
    videoSound: input.videoSound,
    clipStartMode: input.clipStartMode,
    clipDurationSec: input.clipDurationSec,
    characterShowImageFromStart: input.characterShowImageFromStart,
    characterPositionLimit: input.characterPositionLimit,
    questionLimit: input.questionLimit,
    selectedAnimeIds: input.selectedAnimeIds,
  });
}

export function reportMultiplayerFrameLoaded(input: {
  roomId: string;
  questionId: string;
}): void {
  ensureSocket();
  socket?.emit("multiplayer:frame-loaded", {
    roomId: input.roomId,
    questionId: input.questionId,
  });
}

export function reportMultiplayerOpeningLoaded(input: {
  roomId: string;
  questionId: string;
}): void {
  ensureSocket();
  socket?.emit("multiplayer:opening-loaded", {
    roomId: input.roomId,
    questionId: input.questionId,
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
  roomId?: string;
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
    return { ok: false, error: i18n.errors.roomNotFound };
  }
  return { ok: true, value: clone(room) };
}

export async function resetFinishedRoomToLobby(input: {
  roomId: string;
}): Promise<ActionResult<MultiplayerRoom>> {
  return postAction<MultiplayerRoom>("/api/multiplayer/rooms/reset-finished", {
    roomId: input.roomId,
  });
}

export async function markRoomHistorySaved(): Promise<ActionResult<MultiplayerRoom>> {
  return { ok: false, error: i18n.errors.historySavedAutomatically };
}

export async function syncUserProfileInRooms(): Promise<ActionResult<null>> {
  return { ok: true, value: null };
}
