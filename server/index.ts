import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { Prisma, RoomStatus, type User } from "@prisma/client";
import { Server as SocketIOServer, type Socket } from "socket.io";
import { createReadStream } from "node:fs";
import { readFile, stat, statfs } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { createHash } from "node:crypto";
import * as os from "node:os";
import {
  authRules,
  generateOtpCode,
  hashOtpCode,
  hashPassword,
  normalizeEmail,
  normalizeNickname,
  parseCookieToken,
  signUserToken,
  validateEmail,
  validateNickname,
  validatePassword,
  verifyPassword,
  verifyToken,
} from "./auth";
import { buildVerificationEmail, sendEmail } from "./email";
import {
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_CODE_RESEND_COOLDOWN_MS,
  EMAIL_CODE_TTL_MS,
} from "./config";
import {
  COOKIE_NAME,
  CORS_ORIGIN,
  INVITE_TTL_MS,
  JWT_EXPIRES_USER_SEC,
  LOGIN_RATE_LIMIT_MAX,
  LOGIN_RATE_LIMIT_WINDOW_SEC,
  OWNER_RECONNECT_GRACE_SEC,
  ROOM_MAX_PLAYERS,
  SERVER_PORT,
  ADMIN_EMAILS,
  STATIC_ACCEL_CHARACTERS_PREFIX,
  STATIC_ACCEL_FRAMES_PREFIX,
  STATIC_ACCEL_OPENINGS_PREFIX,
  STATIC_ACCEL_REDIRECT_ENABLED,
} from "./config";
import { applySqlitePragmas, prisma } from "./db";
import { loadDataset, type Dataset } from "./dataset";
import {
  loadOpeningDataset,
  type OpeningDataset,
} from "./opening-dataset";
import {
  loadCharacterDataset,
  type CharacterDataset,
} from "./character-dataset";
import {
  resolveAnimethemesCover,
  resolveAnimethemesSearch,
} from "./animethemes-proxy";
import {
  resolveThemesMoeAnimeSearch,
  resolveThemesMoeMalByUsername,
  resolveThemesMoeThemeMirrors,
  resolveThemesMoeThemesByMalId,
} from "./themesmoe-proxy";
import {
  AVATAR_IDS,
  CUSTOM_AVATAR_MAX_BYTES,
  isAvatarId,
  isCustomAvatarDataUrl,
  pickAvatarFromSeed,
} from "../src/lib/avatars.ts";
import { createSeededRandomIndex, makeDeck, makeSeed, pickOptions } from "../src/lib/game.ts";
import { redactRoomInviteForViewer } from "../src/lib/invite-access.ts";
import {
  LOBBY_RESET_OWNER_WAIT_MS,
  isLobbyResetExpired,
  pickLobbyResetTransferOwner,
} from "../src/lib/lobby-reset.ts";
import { collectInactiveRoomIds, ROOM_INACTIVITY_TTL_MS } from "../src/lib/room-inactivity.ts";
import {
  PRESENCE_SWEEP_INTERVAL_MS,
  PRESENCE_TIMEOUT_MS,
  isHeartbeatStale,
  shouldRemoveDisconnectedMember,
} from "../src/lib/presence.ts";
import { buildSafeQuestionId, createSafeQuestionRef } from "../src/lib/frame-access.ts";
import {
  QUICK_FRAME_DEFAULT_DURATION_MS,
  QUICK_FRAME_MAX_DURATION_MS,
  QUICK_FRAME_MIN_DURATION_MS,
  shouldActivateQuickFrameWindow,
} from "../src/lib/quick-frame-mode.ts";
import {
  sanitizeMultiplayerAnswersForClient,
  sanitizeMultiplayerRoundsForClient,
  type MultiplayerGameMode,
  type MultiplayerSnapshotAnswer,
  type MultiplayerSnapshotRound,
} from "../src/lib/multiplayer-snapshot.ts";

type PublicUser = {
  id: string;
  login: string | null;
  nickname: string;
  email: string | null;
  emailVerified: boolean;
  avatarId: string;
  isGuest: boolean;
  isAdmin: boolean;
};

function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return ADMIN_EMAILS.includes(normalized);
}

type AuthSessionResponse = {
  token: string;
  expiresAt: number | null;
  user: PublicUser;
};

type ActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

type RuntimeAnswer = {
  animeId: string;
  answeredAt: number;
  elapsedMs: number;
  isCorrect: boolean;
};

type RuntimeRound = {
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
  correctAnimeId: string;
  optionAnimeIds: string[];
};

type RuntimeGame = {
  roomId: string;
  ownerUserId: string;
  playerIds: string[];
  answerTimerSec: number;
  revealTimerSec: number;
  gameMode: MultiplayerGameMode;
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
  frameSyncTimeoutAt: number | null;
  frameShowAt: number | null;
  frameHideAt: number | null;
  frameLoadedUserIds: Set<string>;
  openingSyncTimeoutAt: number | null;
  openingLoadedUserIds: Set<string>;
  firstCorrectByUser: Record<string, number>;
  streakByUser: Record<string, number>;
  seed: number;
  rounds: RuntimeRound[];
  currentRound: number;
  phase: "answering" | "reveal" | "finished";
  roundStartedAt: number;
  answerDeadlineAt: number | null;
  revealUntilAt: number | null;
  responses: Record<string, RuntimeAnswer>;
  revealResponses: Record<string, RuntimeAnswer>;
  roundResultsSavingRound: number | null;
  finishedAt: number | null;
  isPaused: boolean;
  pauseUntilAt: number | null;
  pausedRemainingAnswerMs: number | null;
  pausedRemainingRevealMs: number | null;
};

type SnapshotPlayer = {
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

type SnapshotRoom = {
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
  players: SnapshotPlayer[];
  settings: {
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
  game: {
    seed: number;
    rounds: MultiplayerSnapshotRound[];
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
    responses: Record<string, MultiplayerSnapshotAnswer>;
    revealResponses: Record<string, MultiplayerSnapshotAnswer>;
    finishedAt: number | null;
    isPaused: boolean;
    pauseUntilAt: number | null;
  } | null;
};

type UserSyncPayload = {
  serverNow: number;
  myRoom: SnapshotRoom | null;
  invitedRooms: SnapshotRoom[];
};

type AuthRequest = FastifyRequest & {
  authUser?: PublicUser;
};

type SocketData = {
  userId: string;
  lastHeartbeatAt: number;
};

const roomWithRelations = Prisma.validator<Prisma.RoomDefaultArgs>()({
  include: {
    owner: true,
    memberships: {
      include: {
        user: true,
      },
      orderBy: {
        joinedAt: "asc",
      },
    },
    directInvites: true,
    kicks: true,
  },
});

type RoomWithRelations = Prisma.RoomGetPayload<typeof roomWithRelations>;

type SafePublicQuestion = {
  id: string;
  image: string;
  correctAnimeId: string;
};

type FrameFileEntry = {
  absolutePath: string;
  mimeType: string;
};

type OpeningMediaEntry = {
  audio: FrameFileEntry | null;
  video: FrameFileEntry | null;
};

const runtimeGames = new Map<string, RuntimeGame>();
const onlineSockets = new Map<string, Set<string>>();
const socketCleanupLocks = new Set<string>();
const roomLastActivityAt = new Map<string, number>();
const lobbyResetRequests = new Map<
  string,
  { requestedByUserId: string; requestedAt: number }
>();

let io: SocketIOServer<never, never, never, SocketData>;
let dataset: Dataset;
let openingDataset: OpeningDataset;
let characterDataset: CharacterDataset;
let datasetAnimeSet = new Set<string>();
let datasetAnimeIds: string[] = [];
let openingAnimeSet = new Set<string>();
let openingAnimeIds: string[] = [];
let characterAnimeSet = new Set<string>();
let characterAnimeIds: string[] = [];
let safeQuestionsByIndex: Array<SafePublicQuestion | null> = [];
let publicDatasetQuestions: SafePublicQuestion[] = [];
let frameFilesByQuestionId = new Map<string, FrameFileEntry>();
let openingMediaByQuestionId = new Map<string, OpeningMediaEntry>();
let characterFilesByQuestionId = new Map<string, FrameFileEntry>();

let cachedDatasetResponse: { body: Buffer; etag: string } | null = null;
let cachedCharacterDatasetResponse: { body: Buffer; etag: string } | null = null;

let tickLocked = false;
let lastInactivitySweepAt = 0;
let lastPresenceSweepAt = 0;
const ROOM_INACTIVITY_SWEEP_INTERVAL_MS = 60_000;
const CUSTOM_AVATAR_LIMIT_KB = Math.floor(CUSTOM_AVATAR_MAX_BYTES / 1024);
const CUSTOM_AVATAR_DATA_URL_PREFIX = "data:image/";
const CUSTOM_AVATAR_BASE64_MARKER = ";base64,";
const CUSTOM_AVATAR_DATA_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i;
const CUSTOM_AVATAR_MAX_DATA_URL_LENGTH =
  Math.ceil((CUSTOM_AVATAR_MAX_BYTES * 4) / 3) + 256;
const CUSTOM_AVATAR_TOO_LARGE_ERROR = `Размер аватара превышает ${CUSTOM_AVATAR_LIMIT_KB} KB. Выберите файл поменьше.`;
const CUSTOM_AVATAR_INVALID_ERROR = "Некорректный формат файла аватара.";
const FRAME_FILES_ROOT = resolve(process.cwd(), "public", "frames");
const OPENING_FILES_ROOT = resolve(process.cwd(), "public", "openings");
const CHARACTER_FILES_ROOT = resolve(process.cwd(), "public", "characters");
const FRAME_SYNC_FALLBACK_TIMEOUT_MS = 2500;
const FRAME_SYNC_SCHEDULE_LEAD_MS = 350;
const OPENING_SYNC_FALLBACK_TIMEOUT_MS = 8000;
const OPENING_SYNC_FIRST_ROUND_FALLBACK_TIMEOUT_MS = 8000;
const OPENING_SYNC_SCHEDULE_LEAD_MS = 900;
// Первый раунд опенингов: у клиентов холодный HTTP-кэш, медиа надо
// скачать до старта. Префетча для первого раунда у нас пока нет, так
// что даём больше времени, чем для последующих (там работает префетч).
const OPENING_SYNC_FIRST_ROUND_SCHEDULE_LEAD_MS = 3500;
const OPENING_CLIP_DURATION_DEFAULT_SEC = 5;
const OPENING_CLIP_DURATION_MIN_SEC = 1;
const OPENING_CLIP_DURATION_MAX_SEC = 60;

function ok<T>(value: T): ActionResult<T> {
  return { ok: true, value };
}

function fail<T>(error: string): ActionResult<T> {
  return { ok: false, error };
}

function userChannel(userId: string): string {
  return `user:${userId}`;
}

function roomChannel(roomId: string): string {
  return `room:${roomId}`;
}

function detectFrameMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".avif") return "image/avif";
  if (ext === ".webp") return "image/webp";
  return "application/octet-stream";
}

function detectOpeningMediaMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".mp3") return "audio/mpeg";
  if (ext === ".m4a") return "audio/mp4";
  if (ext === ".ogg" || ext === ".oga") return "audio/ogg";
  if (ext === ".wav") return "audio/wav";
  if (ext === ".flac") return "audio/flac";
  if (ext === ".webm") return "video/webm";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".mkv") return "video/x-matroska";
  return "application/octet-stream";
}

function parseHttpByteRange(
  rangeHeader: string,
  fileSize: number
): { start: number; end: number } | null {
  const raw = rangeHeader.trim().toLowerCase();
  if (!raw.startsWith("bytes=")) return null;
  const firstRange = raw.slice("bytes=".length).split(",")[0]?.trim() ?? "";
  if (!firstRange) return null;
  const [rawStart, rawEnd] = firstRange.split("-", 2);
  const hasStart = rawStart !== undefined && rawStart.length > 0;
  const hasEnd = rawEnd !== undefined && rawEnd.length > 0;
  if (!hasStart && !hasEnd) return null;

  if (!hasStart && hasEnd) {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const bounded = Math.min(fileSize, suffix);
    return {
      start: Math.max(0, fileSize - bounded),
      end: fileSize - 1,
    };
  }

  const start = Number.parseInt(rawStart, 10);
  if (!Number.isFinite(start) || start < 0 || start >= fileSize) return null;
  if (!hasEnd) {
    return { start, end: fileSize - 1 };
  }

  const end = Number.parseInt(rawEnd, 10);
  if (!Number.isFinite(end) || end < start) return null;
  return {
    start,
    end: Math.min(fileSize - 1, end),
  };
}

function resolveFrameAbsolutePath(sourceFramePath: string): string | null {
  const absolutePath = resolve(FRAME_FILES_ROOT, sourceFramePath);
  const relativePath = relative(FRAME_FILES_ROOT, absolutePath);
  if (!relativePath || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    return null;
  }
  return absolutePath;
}

function resolveOpeningMediaAbsolutePath(sourcePath: string): string | null {
  const raw = sourcePath.trim();
  if (!raw) return null;

  const cleanPath = raw.split("?")[0]?.split("#")[0] ?? "";
  if (!cleanPath || cleanPath.includes("\0") || cleanPath.includes("\\")) {
    return null;
  }

  let decodedPath = cleanPath;
  try {
    decodedPath = decodeURIComponent(cleanPath);
  } catch {
    return null;
  }

  let relativePath = decodedPath.replace(/^\/+/, "");
  if (relativePath.startsWith("openings/")) {
    relativePath = relativePath.slice("openings/".length);
  }
  if (
    !relativePath.startsWith("audio/") &&
    !relativePath.startsWith("videos/")
  ) {
    return null;
  }

  const segments = relativePath.split("/").filter(Boolean);
  if (segments.length < 2) return null;
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return null;
  }

  const normalizedPath = segments.join("/");
  const absolutePath = resolve(OPENING_FILES_ROOT, normalizedPath);
  const relativeToRoot = relative(OPENING_FILES_ROOT, absolutePath);
  if (
    !relativeToRoot ||
    relativeToRoot.startsWith("..") ||
    isAbsolute(relativeToRoot)
  ) {
    return null;
  }
  return absolutePath;
}

function buildSafeOpeningMediaUrl(
  questionId: string,
  mediaType: "audio" | "video"
): string {
  return `/api/opening-media/${mediaType}/${encodeURIComponent(questionId)}`;
}

function buildAccelRedirectPath(prefix: string, root: string, absolutePath: string): string | null {
  const rel = relative(root, absolutePath);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  const encoded = rel
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${prefix}${encoded}`;
}

function rebuildSafeQuestionAccessState(): void {
  const byIndex: Array<SafePublicQuestion | null> = Array(dataset.questions.length).fill(null);
  const publicQuestions: SafePublicQuestion[] = [];
  const frameFiles = new Map<string, FrameFileEntry>();

  for (let index = 0; index < dataset.questions.length; index += 1) {
    const question = dataset.questions[index];
    if (!question) continue;

    const safeRef = createSafeQuestionRef({
      index,
      correctAnimeId: question.correctAnimeId,
      sourceImage: question.image,
    });
    if (!safeRef) {
      throw new Error(`Invalid frame source for question index ${index}.`);
    }

    const absolutePath = resolveFrameAbsolutePath(safeRef.sourceFramePath);
    if (!absolutePath) {
      throw new Error(`Unsafe frame path for question index ${index}.`);
    }

    const publicQuestion: SafePublicQuestion = {
      id: safeRef.id,
      image: safeRef.image,
      correctAnimeId: safeRef.correctAnimeId,
    };

    byIndex[index] = publicQuestion;
    publicQuestions.push(publicQuestion);
    frameFiles.set(safeRef.id, {
      absolutePath,
      mimeType: detectFrameMimeType(absolutePath),
    });
  }

  safeQuestionsByIndex = byIndex;
  publicDatasetQuestions = publicQuestions;
  frameFilesByQuestionId = frameFiles;

  // Компактный формат для /api/dataset:
  //   questions: [[questionId, animeIndex], ...]
  // image-URL клиент восстанавливает сам как `/api/frame/${id}`;
  // correctAnimeId — берётся как anime[animeIndex].id.
  const animeIndexById = new Map<string, number>();
  dataset.anime.forEach((item, idx) => animeIndexById.set(item.id, idx));
  const compactQuestions: Array<[string, number]> = publicQuestions.map((q) => {
    const idx = animeIndexById.get(q.correctAnimeId);
    if (idx === undefined) {
      throw new Error(`Unknown correctAnimeId in dataset: ${q.correctAnimeId}`);
    }
    return [q.id, idx];
  });
  const body = Buffer.from(
    JSON.stringify({
      format: "compact-v1",
      anime: dataset.anime,
      questions: compactQuestions,
    })
  );
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  cachedDatasetResponse = { body, etag };
}

function rebuildSafeOpeningMediaAccessState(): void {
  const mediaByQuestionId = new Map<string, OpeningMediaEntry>();

  for (let index = 0; index < openingDataset.questions.length; index += 1) {
    const question = openingDataset.questions[index];
    if (!question) continue;
    const sourceQuestionId = typeof question.id === "string" ? question.id.trim() : "";
    if (!sourceQuestionId) continue;
    const safeQuestionId = buildSafeQuestionId(index, sourceQuestionId);

    const audioPath = resolveOpeningMediaAbsolutePath(
      typeof question.audio === "string" ? question.audio : ""
    );
    const videoPath = resolveOpeningMediaAbsolutePath(
      typeof question.video === "string" ? question.video : ""
    );

    const audio = audioPath
      ? {
          absolutePath: audioPath,
          mimeType: detectOpeningMediaMimeType(audioPath),
        }
      : null;
    const video = videoPath
      ? {
          absolutePath: videoPath,
          mimeType: detectOpeningMediaMimeType(videoPath),
        }
      : null;

    if (!audio && !video) continue;
    mediaByQuestionId.set(safeQuestionId, { audio, video });
  }

  openingMediaByQuestionId = mediaByQuestionId;
}

function resolveCharacterAbsolutePath(sourceRelative: string): string | null {
  if (!sourceRelative) return null;
  const cleaned = sourceRelative.replace(/^\/+/, "").split("?")[0]?.split("#")[0] ?? "";
  if (!cleaned || cleaned.includes("\0") || cleaned.includes("\\")) return null;
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.some((s) => s === "." || s === "..")) return null;
  const normalized = segments.join("/");
  const absolute = resolve(CHARACTER_FILES_ROOT, normalized);
  const rel = relative(CHARACTER_FILES_ROOT, absolute);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return absolute;
}

type SafePublicCharacterQuestion = {
  id: string;
  name: string;
  image: string;
  position: number;
  correctAnimeId: string;
};

let publicCharacterQuestions: SafePublicCharacterQuestion[] = [];

function rebuildSafeCharacterAccessState(): void {
  const publicQuestions: SafePublicCharacterQuestion[] = [];
  const fileEntries = new Map<string, FrameFileEntry>();

  for (const question of characterDataset.questions) {
    if (!question || typeof question.id !== "string" || !question.id) continue;
    const absolute = resolveCharacterAbsolutePath(question.image);
    if (!absolute) continue;
    publicQuestions.push({
      id: question.id,
      name: question.name,
      image: `/api/character/${encodeURIComponent(question.id)}`,
      position: question.position,
      correctAnimeId: question.correctAnimeId,
    });
    fileEntries.set(question.id, {
      absolutePath: absolute,
      mimeType: detectFrameMimeType(absolute),
    });
  }

  publicCharacterQuestions = publicQuestions;
  characterFilesByQuestionId = fileEntries;

  // Компактный формат: [id, animeIdx, position, name] — image клиент
  // соберёт сам как `/api/character/{id}`.
  const animeIndexById = new Map<string, number>();
  characterDataset.anime.forEach((item, idx) => animeIndexById.set(item.id, idx));
  const compactQuestions: Array<[string, number, number, string]> = [];
  for (const q of publicQuestions) {
    const idx = animeIndexById.get(q.correctAnimeId);
    if (idx === undefined) continue;
    compactQuestions.push([q.id, idx, q.position, q.name]);
  }
  const body = Buffer.from(
    JSON.stringify({
      format: "compact-v1",
      anime: characterDataset.anime,
      questions: compactQuestions,
    })
  );
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  cachedCharacterDatasetResponse = { body, etag };
}

function markRoomActivity(roomId: string, now = Date.now()): void {
  roomLastActivityAt.set(roomId, now);
}

function clearRoomActivity(roomId: string): void {
  roomLastActivityAt.delete(roomId);
}

function clearLobbyResetRequest(roomId: string): void {
  lobbyResetRequests.delete(roomId);
}

function isUserOnline(userId: string): boolean {
  return (onlineSockets.get(userId)?.size ?? 0) > 0;
}

function firstSocketId(userId: string): string | null {
  const sockets = onlineSockets.get(userId);
  if (!sockets || sockets.size === 0) return null;
  return sockets.values().next().value ?? null;
}

function addOnlineSocket(userId: string, socketId: string): void {
  if (!onlineSockets.has(userId)) {
    onlineSockets.set(userId, new Set());
  }
  onlineSockets.get(userId)?.add(socketId);
}

function removeOnlineSocket(userId: string, socketId: string): void {
  const sockets = onlineSockets.get(userId);
  if (!sockets) return;
  sockets.delete(socketId);
  if (sockets.size === 0) {
    onlineSockets.delete(userId);
  }
}

function getUserSocketIds(userId: string): string[] {
  return Array.from(onlineSockets.get(userId) ?? []);
}

function joinUserSocketsToRoom(userId: string, roomId: string): void {
  for (const socketId of getUserSocketIds(userId)) {
    io.sockets.sockets.get(socketId)?.join(roomChannel(roomId));
  }
}

function leaveUserSocketsFromRoom(userId: string, roomId: string): void {
  for (const socketId of getUserSocketIds(userId)) {
    io.sockets.sockets.get(socketId)?.leave(roomChannel(roomId));
  }
}

async function finalizeSocketDisconnect(
  userId: string,
  socketId: string
): Promise<void> {
  removeOnlineSocket(userId, socketId);
  if (isUserOnline(userId)) return;
  if (socketCleanupLocks.has(userId)) return;

  socketCleanupLocks.add(userId);
  try {
    await setMemberOnlineState(userId, false, null);
    await cleanupUserRoomOnDisconnect(userId);
  } finally {
    socketCleanupLocks.delete(userId);
  }
}

async function cleanupStaleSockets(now: number): Promise<void> {
  const tasks: Promise<void>[] = [];
  for (const [userId, socketIdsSet] of onlineSockets.entries()) {
    const socketIds = Array.from(socketIdsSet);
    for (const socketId of socketIds) {
      const socket = io.sockets.sockets.get(socketId);
      if (!socket) {
        tasks.push(finalizeSocketDisconnect(userId, socketId));
        continue;
      }

      if (!isHeartbeatStale(socket.data.lastHeartbeatAt, now, PRESENCE_TIMEOUT_MS)) {
        continue;
      }

      socket.disconnect(true);
      tasks.push(finalizeSocketDisconnect(userId, socketId));
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

function resolveDisplayLogin(nickname: string): string {
  const normalized = nickname.trim();
  return normalized.length > 0 ? normalized : "user";
}

function sanitizeAvatarValue(avatarValue: string): string {
  const normalized = avatarValue.trim();
  if (isAvatarId(normalized)) return normalized;
  if (isCustomAvatarDataUrl(normalized)) return normalized;
  return AVATAR_IDS[0];
}

function parseCustomAvatarDataUrl(avatarDataUrlRaw: string): ActionResult<string> {
  const avatarDataUrl = avatarDataUrlRaw.trim();
  if (avatarDataUrl.length === 0) {
    return fail(CUSTOM_AVATAR_INVALID_ERROR);
  }
  if (avatarDataUrl.length > CUSTOM_AVATAR_MAX_DATA_URL_LENGTH) {
    return fail(CUSTOM_AVATAR_TOO_LARGE_ERROR);
  }
  if (!avatarDataUrl.startsWith(CUSTOM_AVATAR_DATA_URL_PREFIX)) {
    return fail(CUSTOM_AVATAR_INVALID_ERROR);
  }

  const markerIndex = avatarDataUrl.indexOf(CUSTOM_AVATAR_BASE64_MARKER);
  if (markerIndex <= CUSTOM_AVATAR_DATA_URL_PREFIX.length) {
    return fail(CUSTOM_AVATAR_INVALID_ERROR);
  }

  const metadata = avatarDataUrl.slice(0, markerIndex + CUSTOM_AVATAR_BASE64_MARKER.length);
  const normalizedBase64 = avatarDataUrl
    .slice(markerIndex + CUSTOM_AVATAR_BASE64_MARKER.length)
    .replace(/\s+/g, "");

  if (
    normalizedBase64.length === 0 ||
    normalizedBase64.length % 4 !== 0
  ) {
    return fail(CUSTOM_AVATAR_INVALID_ERROR);
  }

  const normalizedDataUrl = `${metadata}${normalizedBase64}`;
  if (!CUSTOM_AVATAR_DATA_URL_RE.test(normalizedDataUrl)) {
    return fail(CUSTOM_AVATAR_INVALID_ERROR);
  }

  const decoded = Buffer.from(normalizedBase64, "base64");
  if (decoded.length === 0) {
    return fail(CUSTOM_AVATAR_INVALID_ERROR);
  }
  if (decoded.length > CUSTOM_AVATAR_MAX_BYTES) {
    return fail(CUSTOM_AVATAR_TOO_LARGE_ERROR);
  }

  return ok(normalizedDataUrl);
}

function resolveAvatarValue(input: {
  avatarIdRaw: string;
  avatarDataUrlRaw: string;
  fallbackSeed: string;
}): ActionResult<string> {
  const customAvatar = input.avatarDataUrlRaw.trim();
  if (customAvatar.length > 0) {
    return parseCustomAvatarDataUrl(customAvatar);
  }

  const avatarIdRaw = input.avatarIdRaw.trim();
  if (isAvatarId(avatarIdRaw)) {
    return ok(avatarIdRaw);
  }

  return ok(pickAvatarFromSeed(input.fallbackSeed));
}

function serializeUser(user: User): PublicUser {
  const displayLogin = resolveDisplayLogin(user.nickname);
  return {
    id: user.id,
    login: displayLogin,
    nickname: displayLogin,
    email: user.email ?? null,
    emailVerified: user.emailVerified,
    avatarId: sanitizeAvatarValue(user.avatarId),
    isGuest: user.isGuest,
    isAdmin: isAdminEmail(user.email),
  };
}

function clampTimerSec(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  return Math.max(1, Math.min(60, rounded));
}

function clampQuestionLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  return Math.max(1, Math.min(200, rounded));
}

function clampQuickFrameDurationMs(
  value: unknown,
  fallback = QUICK_FRAME_DEFAULT_DURATION_MS
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  return Math.max(
    QUICK_FRAME_MIN_DURATION_MS,
    Math.min(QUICK_FRAME_MAX_DURATION_MS, rounded)
  );
}

function clampOpeningClipDurationSec(
  value: unknown,
  fallback = OPENING_CLIP_DURATION_DEFAULT_SEC
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  return Math.max(
    OPENING_CLIP_DURATION_MIN_SEC,
    Math.min(OPENING_CLIP_DURATION_MAX_SEC, rounded)
  );
}

function normalizeOpeningClipStartMode(
  value: unknown,
  fallback: "from_start" | "random" = "from_start"
): "from_start" | "random" {
  if (value === "random") return "random";
  if (value === "from_start") return "from_start";
  return fallback;
}

function animeIdsByMode(mode: MultiplayerGameMode): string[] {
  if (mode === "opening") return openingAnimeIds;
  if (mode === "character") return characterAnimeIds;
  return datasetAnimeIds;
}

function animeSetByMode(mode: MultiplayerGameMode): Set<string> {
  if (mode === "opening") return openingAnimeSet;
  if (mode === "character") return characterAnimeSet;
  return datasetAnimeSet;
}

function normalizeGameMode(value: unknown, fallback: MultiplayerGameMode = "frame"): MultiplayerGameMode {
  if (value === "opening") return "opening";
  if (value === "character") return "character";
  if (value === "frame") return "frame";
  return fallback;
}

function normalizeSelectedAnimeIds(
  value: unknown,
  mode: MultiplayerGameMode,
  allowEmpty = false
): string[] {
  const fallbackAnimeIds = animeIdsByMode(mode);
  const allowedAnimeSet = animeSetByMode(mode);
  if (!Array.isArray(value)) {
    return fallbackAnimeIds.slice();
  }

  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || !allowedAnimeSet.has(id)) continue;
    seen.add(id);
  }
  if (seen.size === 0) {
    if (allowEmpty) {
      return [];
    }
    return fallbackAnimeIds.slice();
  }
  return Array.from(seen);
}

type RoomGameplaySettings = {
  gameMode: MultiplayerGameMode;
  selectedAnimeIds: string[];
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
  withVideo: boolean;
  videoSound: boolean;
  clipStartMode: "from_start" | "random";
  clipDurationSec: number;
  characterShowImageFromStart: boolean;
  characterPositionLimit: number | null;
};

function normalizeCharacterPositionLimit(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const v = Math.floor(value);
  if (v <= 0) return null;
  return Math.min(500, Math.max(1, v));
}

function parseRoomGameplaySettings(raw: string): RoomGameplaySettings {
  const fallback: RoomGameplaySettings = {
    gameMode: "frame",
    selectedAnimeIds: datasetAnimeIds.slice(),
    quickFrameMode: false,
    quickFrameDurationMs: QUICK_FRAME_DEFAULT_DURATION_MS,
    withVideo: false,
    videoSound: true,
    clipStartMode: "from_start",
    clipDurationSec: OPENING_CLIP_DURATION_DEFAULT_SEC,
    characterShowImageFromStart: false,
    characterPositionLimit: 30,
  };

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return {
        ...fallback,
        selectedAnimeIds: normalizeSelectedAnimeIds(parsed, fallback.gameMode, true),
      };
    }
    if (typeof parsed !== "object" || parsed === null) {
      return fallback;
    }

    const payload = parsed as Record<string, unknown>;
    const gameMode = normalizeGameMode(payload.gameMode, fallback.gameMode);
    return {
      gameMode,
      selectedAnimeIds: normalizeSelectedAnimeIds(payload.selectedAnimeIds, gameMode, true),
      quickFrameMode: Boolean(payload.quickFrameMode),
      quickFrameDurationMs: clampQuickFrameDurationMs(
        payload.quickFrameDurationMs,
        fallback.quickFrameDurationMs
      ),
      withVideo: Boolean(payload.withVideo),
      videoSound:
        typeof payload.videoSound === "boolean" ? payload.videoSound : fallback.videoSound,
      clipStartMode: normalizeOpeningClipStartMode(
        payload.clipStartMode,
        fallback.clipStartMode
      ),
      clipDurationSec: clampOpeningClipDurationSec(
        payload.clipDurationSec,
        fallback.clipDurationSec
      ),
      characterShowImageFromStart:
        typeof payload.characterShowImageFromStart === "boolean"
          ? payload.characterShowImageFromStart
          : fallback.characterShowImageFromStart,
      characterPositionLimit: normalizeCharacterPositionLimit(
        payload.characterPositionLimit ?? null,
        fallback.characterPositionLimit
      ),
    };
  } catch {
    return fallback;
  }
}

function serializeRoomGameplaySettings(settings: RoomGameplaySettings): string {
  return JSON.stringify({
    gameMode: settings.gameMode,
    selectedAnimeIds: settings.selectedAnimeIds,
    quickFrameMode: settings.quickFrameMode,
    quickFrameDurationMs: settings.quickFrameDurationMs,
    withVideo: settings.withVideo,
    videoSound: settings.videoSound,
    clipStartMode: settings.clipStartMode,
    clipDurationSec: settings.clipDurationSec,
    characterShowImageFromStart: settings.characterShowImageFromStart,
    characterPositionLimit: settings.characterPositionLimit,
  });
}

function initRuntimeQuickFrameWindow(runtime: RuntimeGame, now: number): void {
  runtime.frameLoadedUserIds.clear();
  runtime.frameShowAt = null;
  runtime.frameHideAt = null;
  runtime.frameSyncTimeoutAt = runtime.gameMode === "frame" && runtime.quickFrameMode
    ? now + FRAME_SYNC_FALLBACK_TIMEOUT_MS
    : null;
}

function initRuntimeOpeningSyncWindow(runtime: RuntimeGame, now: number): void {
  runtime.openingLoadedUserIds.clear();
  const openingSyncFallbackTimeoutMs =
    runtime.currentRound === 0
      ? OPENING_SYNC_FIRST_ROUND_FALLBACK_TIMEOUT_MS
      : OPENING_SYNC_FALLBACK_TIMEOUT_MS;
  runtime.openingSyncTimeoutAt =
    runtime.gameMode === "opening" ? now + openingSyncFallbackTimeoutMs : null;
  const round = runtime.rounds[runtime.currentRound];
  if (round) {
    round.mediaStartAt = null;
  }
}

function initRuntimeRoundSyncWindow(runtime: RuntimeGame, now: number): void {
  initRuntimeQuickFrameWindow(runtime, now);
  initRuntimeOpeningSyncWindow(runtime, now);
}

function generateInviteCode(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase();
}

async function generateUniqueInviteCode(excludeRoomId?: string): Promise<string> {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const candidate = generateInviteCode();
    const existing = await prisma.room.findFirst({
      where: {
        inviteCode: candidate,
        ...(excludeRoomId
          ? {
              id: {
                not: excludeRoomId,
              },
            }
          : {}),
      },
      select: { id: true },
    });
    if (!existing) {
      return candidate;
    }
  }

  throw new Error("Failed to generate unique invite code.");
}

async function generateGuestNickname(roomId: string): Promise<string> {
  const roomSeed = roomId.slice(-4).toLowerCase();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const suffix = Math.random().toString(36).slice(2, 8).toLowerCase();
    const candidate = `guest_${roomSeed}_${suffix}`.slice(0, 24);
    const exists = await prisma.user.findUnique({
      where: { nickname: candidate },
      select: { id: true },
    });
    if (!exists) {
      return candidate;
    }
  }

  throw new Error("Failed to generate unique guest nickname.");
}

function statusToClient(status: RoomStatus): "lobby" | "playing" | "finished" {
  if (status === RoomStatus.LOBBY) return "lobby";
  if (status === RoomStatus.PLAYING) return "playing";
  return "finished";
}

function roomSnapshot(
  room: RoomWithRelations,
  viewerUserId: string | null = null
): SnapshotRoom {
  const runtime = runtimeGames.get(room.id) ?? null;
  const roomSettings = parseRoomGameplaySettings(room.selectedAnimeIds);
  const firstCorrectByUser = runtime?.firstCorrectByUser ?? {};
  const streakByUser = runtime?.streakByUser ?? {};
  const kickedByInviteVersion: Record<string, number> = {};
  const invite = redactRoomInviteForViewer(
    {
      code: room.inviteCode,
      version: room.inviteVersion,
      expiresAt: room.inviteExpiresAt.getTime(),
    },
    room.ownerId,
    viewerUserId
  );
  const pendingLobbyReset =
    room.status === RoomStatus.FINISHED ? lobbyResetRequests.get(room.id) ?? null : null;
  for (const kicked of room.kicks) {
    kickedByInviteVersion[kicked.userId] = kicked.inviteVersion;
  }

  // Раскрываем клиенту минимум — только URL медиа следующего раунда,
  // чтобы он мог начать тянуть байты в HTTP-кэш ещё до того, как сервер
  // скомандует переход. correctAnimeId и optionAnimeIds НЕ раскрываются.
  let nextRoundPrefetch: { questionAudio: string; questionVideo: string } | null = null;
  if (runtime && runtime.gameMode === "opening") {
    const next = runtime.rounds[runtime.currentRound + 1];
    if (next) {
      nextRoundPrefetch = {
        questionAudio: typeof next.questionAudio === "string" ? next.questionAudio : "",
        questionVideo: typeof next.questionVideo === "string" ? next.questionVideo : "",
      };
    }
  }

  const game =
    runtime === null
      ? null
      : {
          seed: runtime.seed,
          rounds: sanitizeMultiplayerRoundsForClient({
            rounds: runtime.rounds,
            currentRound: runtime.currentRound,
            phase: runtime.phase,
          }),
          currentRound: runtime.currentRound,
          phase: runtime.phase,
          roundStartedAt: runtime.roundStartedAt,
          answerDeadlineAt: runtime.answerDeadlineAt,
          revealUntilAt: runtime.revealUntilAt,
          frameShowAt: runtime.frameShowAt,
          frameHideAt: runtime.frameHideAt,
          gameMode: runtime.gameMode,
          quickFrameMode: runtime.quickFrameMode,
          quickFrameDurationMs: runtime.quickFrameDurationMs,
          responses: sanitizeMultiplayerAnswersForClient({
            responses: runtime.responses,
            viewerUserId,
          }),
          revealResponses: sanitizeMultiplayerAnswersForClient({
            responses: runtime.revealResponses,
            viewerUserId,
          }),
          finishedAt: runtime.finishedAt,
          isPaused: runtime.isPaused,
          pauseUntilAt: runtime.pauseUntilAt,
          nextRoundPrefetch,
        };

  return {
    id: room.id,
    ownerUserId: room.ownerId,
    createdAt: room.createdAt.getTime(),
    updatedAt: room.updatedAt.getTime(),
    status: statusToClient(room.status),
    invite,
    kickedByInviteVersion,
    directInvites: room.directInvites.map((item) => item.userId),
    lobbyResetRequest: pendingLobbyReset
      ? {
          requestedByUserId: pendingLobbyReset.requestedByUserId,
          requestedAt: pendingLobbyReset.requestedAt,
          expiresAt: pendingLobbyReset.requestedAt + LOBBY_RESET_OWNER_WAIT_MS,
        }
      : null,
    players: room.memberships.map((member) => {
      const displayLogin = resolveDisplayLogin(member.user.nickname);
      return {
        userId: member.userId,
        login: displayLogin,
        nickname: displayLogin,
        avatarId: sanitizeAvatarValue(member.user.avatarId),
        joinedAt: member.joinedAt.getTime(),
        isOnline: member.isOnline,
        score: member.score,
        answered: member.answered,
        correct: member.correct,
        firstCorrect: firstCorrectByUser[member.userId] ?? 0,
        streak: streakByUser[member.userId] ?? 0,
        totalAnswerMs: member.totalAnswerMs,
      };
    }),
    settings: {
      answerTimerSec: room.answerTimerSec,
      revealTimerSec: room.revealTimerSec,
      gameMode: roomSettings.gameMode,
      quickFrameMode: roomSettings.quickFrameMode,
      quickFrameDurationMs: roomSettings.quickFrameDurationMs,
      withVideo: roomSettings.withVideo,
      videoSound: roomSettings.videoSound,
      clipStartMode: roomSettings.clipStartMode,
      clipDurationSec: roomSettings.clipDurationSec,
      characterShowImageFromStart: roomSettings.characterShowImageFromStart,
      characterPositionLimit: roomSettings.characterPositionLimit,
      questionLimit: room.roundCount,
      maxPlayers: ROOM_MAX_PLAYERS,
      selectedAnimeIds: roomSettings.selectedAnimeIds,
    },
    game,
  };
}

async function setMemberOnlineState(
  userId: string,
  isOnlineValue: boolean,
  connectionId: string | null
): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: {
      lastSeenAt: new Date(),
    },
  });

  const membership = await prisma.roomMember.findFirst({
    where: { userId },
  });
  if (!membership) return;

  await prisma.roomMember.update({
    where: {
      roomId_userId: {
        roomId: membership.roomId,
        userId,
      },
    },
    data: {
      isOnline: isOnlineValue,
      lastSeenAt: new Date(),
      lastConnection: connectionId,
    },
  });
}

async function findRoomById(roomId: string): Promise<RoomWithRelations | null> {
  return prisma.room.findUnique({
    where: { id: roomId },
    ...roomWithRelations,
  });
}

async function resolveLobbyByInviteInput(input: {
  inviteCode: string;
  roomId?: string;
}): Promise<ActionResult<RoomWithRelations>> {
  const inviteCode = input.inviteCode.trim();
  if (!inviteCode) {
    return fail("Invite code is required.");
  }

  const roomId = input.roomId?.trim() ?? "";
  if (roomId.length > 0) {
    const room = await findRoomById(roomId);
    if (!room) {
      return fail("Room not found.");
    }
    if (room.status !== RoomStatus.LOBBY) {
      return fail("Game already started.");
    }
    if (room.inviteCode !== inviteCode) {
      return fail("Invite code is invalid.");
    }
    if (room.inviteExpiresAt.getTime() < Date.now()) {
      return fail("Invite link expired.");
    }
    return ok(room);
  }

  const rooms = await prisma.room.findMany({
    where: {
      inviteCode,
      status: RoomStatus.LOBBY,
    },
    orderBy: {
      updatedAt: "desc",
    },
    take: 2,
    ...roomWithRelations,
  });
  if (rooms.length === 0) {
    return fail("Invite code is invalid.");
  }
  if (rooms.length > 1) {
    return fail("Invite code conflict. Ask owner to regenerate link.");
  }

  const room = rooms[0];
  if (room.inviteExpiresAt.getTime() < Date.now()) {
    return fail("Invite link expired.");
  }
  return ok(room);
}

async function findRoomIdByUserId(userId: string): Promise<string | null> {
  const membership = await prisma.roomMember.findFirst({
    where: { userId },
    select: { roomId: true },
  });
  return membership?.roomId ?? null;
}

async function findRoomByUserId(userId: string): Promise<RoomWithRelations | null> {
  const roomId = await findRoomIdByUserId(userId);
  if (!roomId) return null;
  return findRoomById(roomId);
}

function refreshRuntimeFromRoom(room: RoomWithRelations): void {
  const runtime = runtimeGames.get(room.id);
  if (!runtime) return;
  const roomSettings = parseRoomGameplaySettings(room.selectedAnimeIds);

  runtime.gameMode = roomSettings.gameMode;
  runtime.ownerUserId = room.ownerId;
  runtime.playerIds = room.memberships.map((member) => member.userId);
  runtime.answerTimerSec = room.answerTimerSec;
  runtime.revealTimerSec = room.revealTimerSec;
  runtime.quickFrameMode =
    roomSettings.gameMode === "frame" && roomSettings.quickFrameMode;
  runtime.quickFrameDurationMs = roomSettings.quickFrameDurationMs;
  if (!runtime.firstCorrectByUser) {
    runtime.firstCorrectByUser = {};
  }
  if (!runtime.streakByUser) {
    runtime.streakByUser = {};
  }
  if (!runtime.frameLoadedUserIds) {
    runtime.frameLoadedUserIds = new Set();
  }
  if (!runtime.openingLoadedUserIds) {
    runtime.openingLoadedUserIds = new Set();
  }

  const playerSet = new Set(runtime.playerIds);
  for (const userId of Object.keys(runtime.responses)) {
    if (!playerSet.has(userId)) {
      delete runtime.responses[userId];
    }
  }
  for (const userId of Object.keys(runtime.revealResponses)) {
    if (!playerSet.has(userId)) {
      delete runtime.revealResponses[userId];
    }
  }
  for (const userId of Object.keys(runtime.firstCorrectByUser)) {
    if (!playerSet.has(userId)) {
      delete runtime.firstCorrectByUser[userId];
    }
  }
  for (const userId of runtime.playerIds) {
    if (runtime.firstCorrectByUser[userId] === undefined) {
      runtime.firstCorrectByUser[userId] = 0;
    }
  }
  for (const userId of Object.keys(runtime.streakByUser)) {
    if (!playerSet.has(userId)) {
      delete runtime.streakByUser[userId];
    }
  }
  for (const userId of runtime.playerIds) {
    if (runtime.streakByUser[userId] === undefined) {
      runtime.streakByUser[userId] = 0;
    }
  }

  for (const loadedUserId of Array.from(runtime.frameLoadedUserIds)) {
    if (!playerSet.has(loadedUserId)) {
      runtime.frameLoadedUserIds.delete(loadedUserId);
    }
  }
  for (const loadedUserId of Array.from(runtime.openingLoadedUserIds)) {
    if (!playerSet.has(loadedUserId)) {
      runtime.openingLoadedUserIds.delete(loadedUserId);
    }
  }

  if (runtime.gameMode !== "frame" || !runtime.quickFrameMode) {
    runtime.frameLoadedUserIds.clear();
    runtime.frameShowAt = null;
    runtime.frameHideAt = null;
    runtime.frameSyncTimeoutAt = null;
  }
  if (runtime.gameMode !== "opening") {
    runtime.openingLoadedUserIds.clear();
    runtime.openingSyncTimeoutAt = null;
  }
}

async function invitedRoomsForUser(
  userId: string,
  excludeRoomId: string | null,
  roomCache: Map<string, RoomWithRelations | null>
): Promise<SnapshotRoom[]> {
  const invites = await prisma.roomDirectInvite.findMany({
    where: {
      userId,
      room: { status: RoomStatus.LOBBY },
    },
    select: { roomId: true },
  });

  const rooms: SnapshotRoom[] = [];
  for (const invite of invites) {
    if (excludeRoomId && invite.roomId === excludeRoomId) continue;
    let room: RoomWithRelations | null | undefined = roomCache.get(invite.roomId);
    if (room === undefined) {
      room = await findRoomById(invite.roomId);
      roomCache.set(invite.roomId, room);
    }
    if (!room) continue;
    rooms.push(roomSnapshot(room, userId));
  }

  rooms.sort((left, right) => right.updatedAt - left.updatedAt);
  return rooms;
}

// `KnownRoom` варианты:
//   undefined — комната пользователя неизвестна, нужно искать в БД (старое поведение);
//   null      — известно, что у пользователя комнаты нет (например, после kick/leave);
//   RoomWithRelations — переиспользуем уже загруженную комнату, без findRoomByUserId.
type KnownRoom = RoomWithRelations | null | undefined;

async function buildUserSyncPayload(
  userId: string,
  knownRoom: KnownRoom = undefined,
  roomCache: Map<string, RoomWithRelations | null> = new Map()
): Promise<UserSyncPayload> {
  let userRoom: RoomWithRelations | null;
  if (knownRoom !== undefined) {
    userRoom = knownRoom;
  } else {
    userRoom = await findRoomByUserId(userId);
  }
  if (userRoom) roomCache.set(userRoom.id, userRoom);

  const invites = await invitedRoomsForUser(userId, userRoom?.id ?? null, roomCache);
  return {
    serverNow: Date.now(),
    myRoom: userRoom ? roomSnapshot(userRoom, userId) : null,
    invitedRooms: invites,
  };
}

async function userSyncPayload(userId: string): Promise<UserSyncPayload> {
  return buildUserSyncPayload(userId);
}

async function emitUserSync(
  userId: string,
  knownRoom: KnownRoom = undefined,
  roomCache: Map<string, RoomWithRelations | null> = new Map()
): Promise<void> {
  const payload = await buildUserSyncPayload(userId, knownRoom, roomCache);
  io.to(userChannel(userId)).emit("multiplayer:sync", payload);
}

async function emitRoomSync(roomId: string, extraUserIds: string[] = []): Promise<void> {
  const room = await findRoomById(roomId);
  const roomCache = new Map<string, RoomWithRelations | null>();
  if (room) roomCache.set(roomId, room);
  const memberIds = new Set(room ? room.memberships.map((m) => m.userId) : []);

  if (!room) {
    for (const userId of extraUserIds) {
      // Покинувшим/выкинутым: явно говорим, что комнаты нет.
      await emitUserSync(userId, null, roomCache);
    }
    runtimeGames.delete(roomId);
    clearRoomActivity(roomId);
    io.to(roomChannel(roomId)).emit("multiplayer:deleted", { roomId });
    return;
  }

  // 1) Участники этой комнаты — используем уже загруженный room.
  for (const member of room.memberships) {
    await emitUserSync(member.userId, room, roomCache);
  }

  // 2) Прямые инвайты — у этих юзеров своя комната может быть другая.
  for (const invite of room.directInvites) {
    if (memberIds.has(invite.userId)) continue;
    await emitUserSync(invite.userId, undefined, roomCache);
  }

  // 3) Дополнительные адресаты (например, покидающие комнату): они
  //    больше не члены, передаём undefined → findRoomByUserId сам решит.
  for (const userId of extraUserIds) {
    if (memberIds.has(userId)) continue;
    await emitUserSync(userId, undefined, roomCache);
  }
}

function restoreTokenFromRequest(request: FastifyRequest): string | null {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    if (token) return token;
  }

  const cookieValue = (request as FastifyRequest & { cookies?: Record<string, string> })
    .cookies?.[COOKIE_NAME];
  if (typeof cookieValue === "string" && cookieValue.length > 0) {
    return cookieValue;
  }

  return parseCookieToken(request.headers.cookie);
}

async function resolveAuthUser(request: FastifyRequest): Promise<PublicUser | null> {
  const token = restoreTokenFromRequest(request);
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload) return null;
  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
  });
  if (!user) return null;
  return serializeUser(user);
}

async function requireAuth(request: AuthRequest, reply: FastifyReply): Promise<void> {
  const user = await resolveAuthUser(request);
  if (!user) {
    reply.status(401).send({ error: "Unauthorized" });
    return;
  }
  request.authUser = user;
}

async function requireAdmin(request: AuthRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(request, reply);
  if (reply.sent) return;
  const user = request.authUser;
  if (!user || !user.isAdmin) {
    reply.status(403).send({ error: "Forbidden" });
  }
}

function setAuthCookie(
  reply: FastifyReply,
  token: string,
  expiresAt: number | null,
  isGuest: boolean
): void {
  if (isGuest || expiresAt === null) {
    reply.setCookie(COOKIE_NAME, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: false,
    });
    return;
  }

  reply.setCookie(COOKIE_NAME, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    maxAge: JWT_EXPIRES_USER_SEC,
  });
}

function clearAuthCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_NAME, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: false,
  });
}

function optionAnimeIdsForRoom(room: RoomWithRelations): string[] {
  const settings = parseRoomGameplaySettings(room.selectedAnimeIds);
  return settings.selectedAnimeIds;
}

function questionIndicesForRoom(
  room: RoomWithRelations,
  roomSettings: RoomGameplaySettings
): number[] {
  const selectedSet = new Set(roomSettings.selectedAnimeIds);
  const indices: number[] = [];

  if (roomSettings.gameMode === "opening") {
    for (let index = 0; index < openingDataset.questions.length; index += 1) {
      const question = openingDataset.questions[index];
      if (!question) continue;
      if (selectedSet.has(question.correctAnimeId)) {
        indices.push(index);
      }
    }
    return indices;
  }

  if (roomSettings.gameMode === "character") {
    for (let index = 0; index < characterDataset.questions.length; index += 1) {
      const question = characterDataset.questions[index];
      if (!question) continue;
      const passesLimit =
        roomSettings.characterPositionLimit === null ||
        question.position < roomSettings.characterPositionLimit;
      if (!passesLimit) continue;
      if (selectedSet.has(question.correctAnimeId)) {
        indices.push(index);
      }
    }
    return indices;
  }

  for (let index = 0; index < dataset.questions.length; index += 1) {
    const question = dataset.questions[index];
    if (!question) continue;
    if (selectedSet.has(question.correctAnimeId)) {
      indices.push(index);
    }
  }
  return indices;
}

function createRoomRounds(
  room: RoomWithRelations,
  questionIndices: number[],
  roomSettings: RoomGameplaySettings
): RuntimeRound[] {
  if (questionIndices.length === 0) return [];

  const selectedAnimeIds = roomSettings.selectedAnimeIds;
  const roundCount = Math.min(room.roundCount, questionIndices.length);
  const seed = makeSeed();
  const deck = makeDeck(questionIndices.length, seed, {
    getKey: (deckIndex) => {
      const questionIndex = questionIndices[deckIndex];
      if (roomSettings.gameMode === "opening") {
        return openingDataset.questions[questionIndex]?.correctAnimeId ?? "";
      }
      if (roomSettings.gameMode === "character") {
        return characterDataset.questions[questionIndex]?.correctAnimeId ?? "";
      }
      return dataset.questions[questionIndex]?.correctAnimeId ?? "";
    },
  });

  const rounds: RuntimeRound[] = [];
  let previousCorrectIndex: number | null = null;

  for (let position = 0; position < roundCount; position += 1) {
    const deckValue = deck[position];
    const questionIndex = questionIndices[deckValue];
    const randomIndex = createSeededRandomIndex((seed + position + 1) >>> 0);

    if (roomSettings.gameMode === "opening") {
      const question = openingDataset.questions[questionIndex];
      if (!question) continue;
      const sourceQuestionId = typeof question.id === "string" ? question.id.trim() : "";
      if (!sourceQuestionId) continue;
      const safeQuestionId = buildSafeQuestionId(questionIndex, sourceQuestionId);
      const mediaEntry = openingMediaByQuestionId.get(safeQuestionId);
      const safeAudioUrl = mediaEntry?.audio
        ? buildSafeOpeningMediaUrl(safeQuestionId, "audio")
        : "";
      const safeVideoUrl = mediaEntry?.video
        ? buildSafeOpeningMediaUrl(safeQuestionId, "video")
        : "";
      const options = pickOptions(question.correctAnimeId, selectedAnimeIds, {
        randomIndex,
        previousCorrectIndex,
      });
      previousCorrectIndex = options.indexOf(question.correctAnimeId);
      const useVideo = roomSettings.withVideo && safeVideoUrl.length > 0;
      const questionVideo = useVideo ? safeVideoUrl : "";
      const questionAudio = useVideo
        ? roomSettings.videoSound
          ? safeAudioUrl || safeVideoUrl
          : ""
        : safeAudioUrl || safeVideoUrl;
      const clipDurationSec = clampOpeningClipDurationSec(
        roomSettings.clipDurationSec,
        OPENING_CLIP_DURATION_DEFAULT_SEC
      );
      const questionDurationSec =
        typeof question.durationSec === "number" && Number.isFinite(question.durationSec)
          ? question.durationSec
          : 0;
      const maxStartSec = Math.max(0, questionDurationSec - clipDurationSec);
      const randomUnit = randomIndex(1_000_000) / 1_000_000;
      const clipStartSec =
        roomSettings.clipStartMode === "random" && maxStartSec > 0
          ? randomUnit * maxStartSec
          : 0;
      if (!questionAudio && !questionVideo) continue;
      rounds.push({
        questionIndex,
        questionId: safeQuestionId,
        questionImage: "",
        questionAudio,
        questionVideo,
        mediaStartAt: null,
        mediaClipStartSec: clipStartSec,
        mediaClipDurationSec: clipDurationSec,
        correctAnimeId: question.correctAnimeId,
        optionAnimeIds: options,
      });
      continue;
    }

    if (roomSettings.gameMode === "character") {
      const question = characterDataset.questions[questionIndex];
      if (!question) continue;
      const options = pickOptions(question.correctAnimeId, selectedAnimeIds, {
        randomIndex,
        previousCorrectIndex,
      });
      previousCorrectIndex = options.indexOf(question.correctAnimeId);
      rounds.push({
        questionIndex,
        questionId: question.id,
        questionImage: `/api/character/${encodeURIComponent(question.id)}`,
        questionAudio: "",
        questionVideo: "",
        mediaStartAt: null,
        mediaClipStartSec: 0,
        mediaClipDurationSec: 0,
        characterName: question.name,
        characterImage: `/api/character/${encodeURIComponent(question.id)}`,
        correctAnimeId: question.correctAnimeId,
        optionAnimeIds: options,
      });
      continue;
    }

    const question = dataset.questions[questionIndex];
    const safeQuestion = safeQuestionsByIndex[questionIndex];
    if (!question || !safeQuestion) continue;

    const options = pickOptions(question.correctAnimeId, selectedAnimeIds, {
      randomIndex,
      previousCorrectIndex,
    });
    previousCorrectIndex = options.indexOf(question.correctAnimeId);

    rounds.push({
      questionIndex,
      questionId: safeQuestion.id,
      questionImage: safeQuestion.image,
      questionAudio: "",
      questionVideo: "",
      mediaStartAt: null,
      mediaClipStartSec: 0,
      mediaClipDurationSec: 0,
      correctAnimeId: question.correctAnimeId,
      optionAnimeIds: options,
    });
  }

  return rounds;
}

function registerRoundFirstCorrect(runtime: RuntimeGame): void {
  let winnerUserId: string | null = null;
  let winnerElapsedMs = Number.POSITIVE_INFINITY;
  let winnerAnsweredAt = Number.POSITIVE_INFINITY;

  for (const userId of runtime.playerIds) {
    const answer = runtime.responses[userId];
    if (!answer || !answer.isCorrect) continue;

    if (
      answer.elapsedMs < winnerElapsedMs ||
      (answer.elapsedMs === winnerElapsedMs && answer.answeredAt < winnerAnsweredAt) ||
      (answer.elapsedMs === winnerElapsedMs &&
        answer.answeredAt === winnerAnsweredAt &&
        winnerUserId !== null &&
        userId < winnerUserId)
    ) {
      winnerUserId = userId;
      winnerElapsedMs = answer.elapsedMs;
      winnerAnsweredAt = answer.answeredAt;
    }
  }

  if (!winnerUserId) return;
  runtime.firstCorrectByUser[winnerUserId] =
    (runtime.firstCorrectByUser[winnerUserId] ?? 0) + 1;
}

function moveRuntimeToReveal(runtime: RuntimeGame, now: number): void {
  registerRoundFirstCorrect(runtime);
  runtime.phase = "reveal";
  runtime.revealResponses = { ...runtime.responses };
  runtime.answerDeadlineAt = null;
  runtime.revealUntilAt = now + runtime.revealTimerSec * 1000;
  runtime.frameShowAt = null;
  runtime.frameHideAt = null;
  runtime.frameSyncTimeoutAt = null;
  runtime.frameLoadedUserIds.clear();
  runtime.openingSyncTimeoutAt = null;
  runtime.openingLoadedUserIds.clear();
}

function moveRuntimeToNextRoundOrFinish(runtime: RuntimeGame, now: number): void {
  const nextRound = runtime.currentRound + 1;
  if (nextRound >= runtime.rounds.length) {
    runtime.phase = "finished";
    runtime.finishedAt = now;
    runtime.answerDeadlineAt = null;
    runtime.revealUntilAt = null;
    runtime.frameShowAt = null;
    runtime.frameHideAt = null;
    runtime.frameSyncTimeoutAt = null;
    runtime.frameLoadedUserIds.clear();
    runtime.openingSyncTimeoutAt = null;
    runtime.openingLoadedUserIds.clear();
    runtime.roundResultsSavingRound = null;
    return;
  }

  runtime.currentRound = nextRound;
  runtime.phase = "answering";
  runtime.roundStartedAt = now;
  runtime.answerDeadlineAt = null;
  runtime.revealUntilAt = null;
  runtime.responses = {};
  runtime.revealResponses = {};
  runtime.roundResultsSavingRound = null;
  initRuntimeRoundSyncWindow(runtime, now);
}

function activeAnsweredCount(runtime: RuntimeGame): number {
  const playerSet = new Set(runtime.playerIds);
  let answeredCount = 0;
  for (const userId of Object.keys(runtime.responses)) {
    if (playerSet.has(userId)) answeredCount += 1;
  }
  return answeredCount;
}

function tryActivateQuickFrameWindow(runtime: RuntimeGame, now: number): boolean {
  if (runtime.gameMode !== "frame") return false;
  const timeoutReached = shouldActivateQuickFrameWindow({
    enabled: runtime.quickFrameMode,
    phase: runtime.phase,
    isPaused: runtime.isPaused,
    frameShowAt: runtime.frameShowAt,
    frameHideAt: runtime.frameHideAt,
    frameSyncTimeoutAt: runtime.frameSyncTimeoutAt,
    now,
  });
  const allPlayersLoaded =
    runtime.quickFrameMode &&
    runtime.phase === "answering" &&
    !runtime.isPaused &&
    runtime.frameShowAt === null &&
    runtime.frameHideAt === null &&
    runtime.playerIds.length > 0 &&
    runtime.playerIds.every((userId) => runtime.frameLoadedUserIds.has(userId));
  if (!timeoutReached && !allPlayersLoaded) return false;

  const showAt = now + FRAME_SYNC_SCHEDULE_LEAD_MS;
  runtime.frameShowAt = showAt;
  runtime.frameHideAt = showAt + runtime.quickFrameDurationMs;
  runtime.frameSyncTimeoutAt = null;
  return true;
}

function tryActivateOpeningMedia(runtime: RuntimeGame, now: number): boolean {
  if (runtime.gameMode !== "opening") return false;
  if (runtime.phase !== "answering") return false;
  if (runtime.isPaused) return false;

  const round = runtime.rounds[runtime.currentRound];
  if (!round) return false;
  if (round.mediaStartAt !== null) return false;

  const playerCount = runtime.playerIds.length;
  const allLoaded =
    playerCount > 0 &&
    runtime.playerIds.every((userId) => runtime.openingLoadedUserIds.has(userId));
  const timeoutReached =
    runtime.openingSyncTimeoutAt !== null && now >= runtime.openingSyncTimeoutAt;
  if (!allLoaded && !timeoutReached) return false;

  const scheduleLeadMs =
    runtime.currentRound === 0
      ? OPENING_SYNC_FIRST_ROUND_SCHEDULE_LEAD_MS
      : OPENING_SYNC_SCHEDULE_LEAD_MS;
  round.mediaStartAt = now + scheduleLeadMs;
  runtime.openingSyncTimeoutAt = null;
  return true;
}

function applyMissedRoundAnswers(runtime: RuntimeGame, now: number): void {
  const round = runtime.rounds[runtime.currentRound];
  if (!round) return;

  const missingUserIds = runtime.playerIds.filter((userId) => !runtime.responses[userId]);
  if (missingUserIds.length === 0) return;

  const elapsedMs = Math.max(0, Math.round(now - runtime.roundStartedAt));
  const timeoutAnimeId = "__timeout__";

  for (const userId of missingUserIds) {
    runtime.responses[userId] = {
      animeId: timeoutAnimeId,
      answeredAt: now,
      elapsedMs,
      isCorrect: false,
    };
  }
}

async function persistRoundResults(
  roomId: string,
  runtime: RuntimeGame,
  roundIndex: number
): Promise<void> {
  const round = runtime.rounds[roundIndex];
  if (!round) return;

  const dbOps: Prisma.PrismaPromise<unknown>[] = [];
  for (const userId of runtime.playerIds) {
    const answer = runtime.responses[userId];
    // Стрик: верный ответ — инкремент, иначе (неверный или пропуск) — сброс.
    if (answer && answer.isCorrect) {
      runtime.streakByUser[userId] = (runtime.streakByUser[userId] ?? 0) + 1;
    } else {
      runtime.streakByUser[userId] = 0;
    }
    if (!answer) continue;

    dbOps.push(
      prisma.roomMember.updateMany({
        where: {
          roomId,
          userId,
        },
        data: {
          answered: { increment: 1 },
          correct: { increment: answer.isCorrect ? 1 : 0 },
          score: { increment: answer.isCorrect ? 1 : 0 },
          totalAnswerMs: { increment: answer.elapsedMs },
        },
      })
    );
    dbOps.push(
      prisma.gameAnswer.create({
        data: {
          roomId,
          userId,
          roundIndex,
          questionId: round.questionId,
          selectedAnimeId: answer.animeId,
          correctAnimeId: round.correctAnimeId,
          isCorrect: answer.isCorrect,
          elapsedMs: answer.elapsedMs,
          gameMode: runtime.gameMode,
        },
      })
    );
  }

  if (dbOps.length > 0) {
    await prisma.$transaction(dbOps);
  }
}

async function tryMoveRuntimeToReveal(
  roomId: string,
  runtime: RuntimeGame,
  now: number
): Promise<boolean> {
  const roundIndex = runtime.currentRound;
  if (runtime.roundResultsSavingRound === roundIndex) {
    return false;
  }
  runtime.roundResultsSavingRound = roundIndex;

  try {
    await persistRoundResults(roomId, runtime, roundIndex);
    moveRuntimeToReveal(runtime, now);
    markRoomActivity(roomId, now);
    return true;
  } finally {
    if (runtime.roundResultsSavingRound === roundIndex) {
      runtime.roundResultsSavingRound = null;
    }
  }
}

async function saveGameHistory(roomId: string, runtime: RuntimeGame, now: number): Promise<void> {
  const room = await findRoomById(roomId);
  if (!room) return;

  const payload = {
    roomId,
    seed: runtime.seed,
    rounds: runtime.rounds,
    finishedAt: now,
    players: room.memberships.map((member) => {
      const displayLogin = resolveDisplayLogin(member.user.nickname);
      return {
        userId: member.userId,
        login: displayLogin,
        nickname: displayLogin,
        avatarId: sanitizeAvatarValue(member.user.avatarId),
        score: member.score,
        answered: member.answered,
        correct: member.correct,
        firstCorrect: runtime.firstCorrectByUser[member.userId] ?? 0,
        totalAnswerMs: member.totalAnswerMs,
      };
    }),
  };

  await prisma.gameHistory.create({
    data: {
      roomId,
      finishedAt: new Date(now),
      roundsPlayed: runtime.rounds.length,
      payload: JSON.stringify(payload),
    },
  });
}

async function applyRuntimeProgress(
  roomId: string,
  runtime: RuntimeGame,
  now: number
): Promise<boolean> {
  if (runtime.phase === "finished") return false;
  if (runtime.isPaused) return false;

  if (runtime.phase === "answering") {
    const answeredCount = activeAnsweredCount(runtime);
    const playerCount = runtime.playerIds.length;
    const required = Math.ceil(playerCount / 2);

    if (playerCount > 0 && answeredCount >= playerCount) {
      return tryMoveRuntimeToReveal(roomId, runtime, now);
    }

    if (answeredCount >= required && answeredCount < playerCount) {
      if (runtime.answerDeadlineAt === null) {
        runtime.answerDeadlineAt = now + runtime.answerTimerSec * 1000;
        markRoomActivity(roomId, now);
        return true;
      }
    }

    if (runtime.answerDeadlineAt !== null && now >= runtime.answerDeadlineAt) {
      applyMissedRoundAnswers(runtime, now);
      return tryMoveRuntimeToReveal(roomId, runtime, now);
    }
    return false;
  }

  if (runtime.phase === "reveal") {
    if (runtime.revealUntilAt !== null && now >= runtime.revealUntilAt) {
      moveRuntimeToNextRoundOrFinish(runtime, now);

      if (runtime.phase === "finished") {
        await prisma.room.update({
          where: { id: roomId },
          data: {
            status: RoomStatus.FINISHED,
            pausedByOwnerDisconnect: false,
            pauseUntil: null,
          },
        });
        await saveGameHistory(roomId, runtime, now);
      }
      markRoomActivity(roomId, now);
      return true;
    }
  }

  return false;
}

async function handleUserFrameLoaded(
  userId: string,
  payload: unknown
): Promise<void> {
  if (typeof payload !== "object" || payload === null) return;
  const body = payload as Record<string, unknown>;
  const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
  const questionId = typeof body.questionId === "string" ? body.questionId.trim() : "";
  if (!roomId || !questionId) return;

  const room = await findRoomById(roomId);
  if (!room) return;
  if (!room.memberships.some((member) => member.userId === userId)) return;
  if (room.status !== RoomStatus.PLAYING) return;

  const runtime = runtimeGames.get(roomId);
  if (!runtime) return;
  if (runtime.gameMode !== "frame") return;
  if (!runtime.quickFrameMode) return;
  if (runtime.phase !== "answering" || runtime.isPaused) return;

  const round = runtime.rounds[runtime.currentRound];
  if (!round || round.questionId !== questionId) return;
  if (runtime.frameShowAt !== null || runtime.frameHideAt !== null) return;

  runtime.frameLoadedUserIds.add(userId);
  markRoomActivity(roomId);

  const changed = tryActivateQuickFrameWindow(runtime, Date.now());
  if (!changed) return;

  await emitRoomSync(roomId);
}

async function handleUserOpeningLoaded(
  userId: string,
  payload: unknown
): Promise<void> {
  if (typeof payload !== "object" || payload === null) return;
  const body = payload as Record<string, unknown>;
  const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
  const questionId = typeof body.questionId === "string" ? body.questionId.trim() : "";
  if (!roomId || !questionId) return;

  const room = await findRoomById(roomId);
  if (!room) return;
  if (!room.memberships.some((member) => member.userId === userId)) return;
  if (room.status !== RoomStatus.PLAYING) return;

  const runtime = runtimeGames.get(roomId);
  if (!runtime) return;
  if (runtime.gameMode !== "opening") return;
  if (runtime.phase !== "answering" || runtime.isPaused) return;

  const round = runtime.rounds[runtime.currentRound];
  if (!round || round.questionId !== questionId) return;
  if (round.mediaStartAt !== null) return;

  runtime.openingLoadedUserIds.add(userId);
  markRoomActivity(roomId);

  const changed = tryActivateOpeningMedia(runtime, Date.now());
  if (!changed) return;

  await emitRoomSync(roomId);
}

function pauseRuntimeForOwnerDisconnect(runtime: RuntimeGame, now: number): void {
  if (runtime.isPaused || runtime.phase === "finished") return;
  runtime.isPaused = true;
  runtime.pauseUntilAt = now + OWNER_RECONNECT_GRACE_SEC * 1000;
  runtime.pausedRemainingAnswerMs =
    runtime.answerDeadlineAt === null ? null : Math.max(0, runtime.answerDeadlineAt - now);
  runtime.pausedRemainingRevealMs =
    runtime.revealUntilAt === null ? null : Math.max(0, runtime.revealUntilAt - now);
  runtime.answerDeadlineAt = null;
  runtime.revealUntilAt = null;
}

function resumeRuntimeAfterPause(runtime: RuntimeGame, now: number): void {
  if (!runtime.isPaused) return;

  runtime.isPaused = false;
  if (runtime.pausedRemainingAnswerMs !== null) {
    runtime.answerDeadlineAt = now + runtime.pausedRemainingAnswerMs;
  }
  if (runtime.pausedRemainingRevealMs !== null) {
    runtime.revealUntilAt = now + runtime.pausedRemainingRevealMs;
  }
  runtime.pauseUntilAt = null;
  runtime.pausedRemainingAnswerMs = null;
  runtime.pausedRemainingRevealMs = null;
}

async function cleanupGuestUserIfUnused(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isGuest: true },
  });
  if (!user?.isGuest) return;

  const [membershipCount, directInviteCount] = await Promise.all([
    prisma.roomMember.count({ where: { userId } }),
    prisma.roomDirectInvite.count({ where: { userId } }),
  ]);
  if (membershipCount > 0 || directInviteCount > 0) return;

  const socketIds = getUserSocketIds(userId);
  for (const socketId of socketIds) {
    io.sockets.sockets.get(socketId)?.disconnect(true);
  }
  onlineSockets.delete(userId);

  try {
    await prisma.user.delete({
      where: { id: userId },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2025"
    ) {
      return;
    }
    throw error;
  }
}

async function deleteRoomWithCleanup(room: RoomWithRelations): Promise<void> {
  const roomId = room.id;
  const memberIds = room.memberships.map((item) => item.userId);
  const invitedIds = room.directInvites.map((item) => item.userId);

  try {
    await prisma.room.delete({
      where: { id: roomId },
    });
  } catch (error) {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2025"
    ) {
      throw error;
    }
  }

  runtimeGames.delete(roomId);
  clearRoomActivity(roomId);
  clearLobbyResetRequest(roomId);

  for (const memberId of memberIds) {
    leaveUserSocketsFromRoom(memberId, roomId);
    await cleanupGuestUserIfUnused(memberId);
  }

  await emitRoomSync(roomId, [...memberIds, ...invitedIds]);
}

async function processLobbyResetRequests(now: number): Promise<void> {
  if (lobbyResetRequests.size === 0) return;

  const entries = Array.from(lobbyResetRequests.entries());
  for (const [roomId, request] of entries) {
    const room = await findRoomById(roomId);
    if (!room) {
      clearLobbyResetRequest(roomId);
      continue;
    }
    if (room.status !== RoomStatus.FINISHED) {
      clearLobbyResetRequest(roomId);
      continue;
    }
    if (!isLobbyResetExpired(request.requestedAt, now, LOBBY_RESET_OWNER_WAIT_MS)) {
      continue;
    }

    const nextOwnerUserId = pickLobbyResetTransferOwner(
      room.memberships.map((member) => ({
        userId: member.userId,
        isOwner: member.userId === room.ownerId,
        isOnline: member.isOnline || isUserOnline(member.userId),
      }))
    );
    if (!nextOwnerUserId) {
      continue;
    }

    await prisma.room.update({
      where: { id: room.id },
      data: {
        ownerId: nextOwnerUserId,
      },
    });

    const runtime = runtimeGames.get(room.id);
    if (runtime) {
      runtime.ownerUserId = nextOwnerUserId;
      runtime.isPaused = false;
      runtime.pauseUntilAt = null;
      runtime.pausedRemainingAnswerMs = null;
      runtime.pausedRemainingRevealMs = null;
    }

    clearLobbyResetRequest(room.id);
    markRoomActivity(room.id, now);
    await emitRoomSync(room.id, [room.ownerId, nextOwnerUserId]);
  }
}

async function cleanupInactiveRooms(now: number): Promise<void> {
  const inactiveRoomIds = collectInactiveRoomIds(
    roomLastActivityAt,
    now,
    ROOM_INACTIVITY_TTL_MS
  );

  for (const roomId of inactiveRoomIds) {
    const latestActivityAt = roomLastActivityAt.get(roomId);
    if (
      latestActivityAt !== undefined &&
      now - latestActivityAt < ROOM_INACTIVITY_TTL_MS
    ) {
      continue;
    }

    const room = await findRoomById(roomId);
    if (!room) {
      runtimeGames.delete(roomId);
      clearRoomActivity(roomId);
      continue;
    }
    const refreshedActivityAt = roomLastActivityAt.get(roomId);
    if (
      refreshedActivityAt !== undefined &&
      now - refreshedActivityAt < ROOM_INACTIVITY_TTL_MS
    ) {
      continue;
    }

    await deleteRoomWithCleanup(room);
  }
}

async function hydrateRoomActivityMap(): Promise<void> {
  const rooms = await prisma.room.findMany({
    select: {
      id: true,
      updatedAt: true,
    },
  });
  const now = Date.now();
  for (const room of rooms) {
    const updatedAtMs = room.updatedAt.getTime();
    roomLastActivityAt.set(room.id, Number.isFinite(updatedAtMs) ? updatedAtMs : now);
  }
}

const HISTORY_RETENTION_DAYS = 30;

async function pruneOldHistory(): Promise<void> {
  const cutoff = new Date(Date.now() - HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const [history, answers] = await Promise.all([
    prisma.gameHistory.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    prisma.gameAnswer.deleteMany({ where: { createdAt: { lt: cutoff } } }),
  ]);
  if (history.count > 0 || answers.count > 0) {
    // eslint-disable-next-line no-console
    console.log(
      `pruneOldHistory: deleted ${history.count} GameHistory, ${answers.count} GameAnswer rows older than ${HISTORY_RETENTION_DAYS}d`
    );
  }
}

async function removeMemberFromRoom(input: {
  roomId: string;
  userId: string;
  reason: "leave" | "disconnect" | "kick" | "owner-timeout";
}): Promise<ActionResult<{ room: RoomWithRelations | null; deleted: boolean }>> {
  const room = await findRoomById(input.roomId);
  if (!room) return fail("Room not found.");

  const member = room.memberships.find((item) => item.userId === input.userId);
  if (!member) return fail("Player is not in room.");

  if (input.reason === "kick") {
    await prisma.roomKick.upsert({
      where: {
        roomId_userId: {
          roomId: room.id,
          userId: input.userId,
        },
      },
      update: {
        inviteVersion: room.inviteVersion,
      },
      create: {
        roomId: room.id,
        userId: input.userId,
        inviteVersion: room.inviteVersion,
      },
    });
  }

  await prisma.roomDirectInvite.deleteMany({
    where: {
      roomId: room.id,
      userId: input.userId,
    },
  });
  await prisma.roomMember.delete({
    where: {
      roomId_userId: {
        roomId: room.id,
        userId: input.userId,
      },
    },
  });

  const pendingLobbyReset = lobbyResetRequests.get(room.id);
  if (
    pendingLobbyReset &&
    (pendingLobbyReset.requestedByUserId === input.userId || room.ownerId === input.userId)
  ) {
    clearLobbyResetRequest(room.id);
  }

  const runtime = runtimeGames.get(room.id);
  if (runtime) {
    delete runtime.responses[input.userId];
    delete runtime.revealResponses[input.userId];
    delete runtime.firstCorrectByUser[input.userId];
  }

  let updatedRoom = await findRoomById(room.id);
  if (!updatedRoom) {
    runtimeGames.delete(room.id);
    clearRoomActivity(room.id);
    clearLobbyResetRequest(room.id);
    await cleanupGuestUserIfUnused(input.userId);
    return ok({ room: null, deleted: true });
  }

  if (updatedRoom.memberships.length === 0) {
    await prisma.room.delete({
      where: { id: updatedRoom.id },
    });
    runtimeGames.delete(updatedRoom.id);
    clearRoomActivity(updatedRoom.id);
    clearLobbyResetRequest(updatedRoom.id);
    await cleanupGuestUserIfUnused(input.userId);
    return ok({ room: null, deleted: true });
  }

  if (updatedRoom.ownerId === input.userId) {
    const nextOwner =
      updatedRoom.memberships[
        Math.floor(Math.random() * updatedRoom.memberships.length)
      ];
    if (!nextOwner) {
      await prisma.room.delete({
        where: { id: updatedRoom.id },
      });
      runtimeGames.delete(updatedRoom.id);
      clearRoomActivity(updatedRoom.id);
      clearLobbyResetRequest(updatedRoom.id);
      await cleanupGuestUserIfUnused(input.userId);
      return ok({ room: null, deleted: true });
    }
    await prisma.room.update({
      where: { id: updatedRoom.id },
      data: {
        ownerId: nextOwner.userId,
        pausedByOwnerDisconnect: false,
        pauseUntil: null,
      },
    });
    updatedRoom = await findRoomById(updatedRoom.id);
    if (!updatedRoom) {
      runtimeGames.delete(room.id);
      clearRoomActivity(room.id);
      clearLobbyResetRequest(room.id);
      await cleanupGuestUserIfUnused(input.userId);
      return ok({ room: null, deleted: true });
    }
  }

  if (runtime) {
    refreshRuntimeFromRoom(updatedRoom);

    if (input.reason === "owner-timeout") {
      resumeRuntimeAfterPause(runtime, Date.now());
    }

    const changedByTimers = await applyRuntimeProgress(
      updatedRoom.id,
      runtime,
      Date.now()
    );
    if (changedByTimers && runtime.phase === "finished") {
      updatedRoom = await findRoomById(updatedRoom.id);
    }
  }

  if (!updatedRoom) {
    runtimeGames.delete(room.id);
    clearRoomActivity(room.id);
    clearLobbyResetRequest(room.id);
    await cleanupGuestUserIfUnused(input.userId);
    return ok({ room: null, deleted: true });
  }

  markRoomActivity(updatedRoom.id);
  await cleanupGuestUserIfUnused(input.userId);
  return ok({ room: updatedRoom, deleted: false });
}

async function tickRoomRuntimes(): Promise<void> {
  if (tickLocked) return;
  tickLocked = true;

  try {
    const now = Date.now();
    if (now - lastPresenceSweepAt >= PRESENCE_SWEEP_INTERVAL_MS) {
      lastPresenceSweepAt = now;
      await cleanupStaleSockets(now);
      await processLobbyResetRequests(now);
    }

    const roomIds = Array.from(runtimeGames.keys());

    for (const roomId of roomIds) {
      const runtime = runtimeGames.get(roomId);
      if (!runtime) continue;

      if (runtime.isPaused && runtime.pauseUntilAt !== null && now >= runtime.pauseUntilAt) {
        const ownerStillOnline = isUserOnline(runtime.ownerUserId);
        if (!ownerStillOnline) {
          const removed = await removeMemberFromRoom({
            roomId,
            userId: runtime.ownerUserId,
            reason: "owner-timeout",
          });
          if (removed.ok) {
            await emitRoomSync(roomId, [runtime.ownerUserId]);
          }
          continue;
        }
      }

      const quickFrameChanged = tryActivateQuickFrameWindow(runtime, now);
      const openingMediaChanged = tryActivateOpeningMedia(runtime, now);
      const changed = await applyRuntimeProgress(roomId, runtime, now);
      if (!changed && !quickFrameChanged && !openingMediaChanged) continue;

      if (runtime.phase === "finished") {
        await prisma.room.update({
          where: { id: roomId },
          data: {
            status: RoomStatus.FINISHED,
            pausedByOwnerDisconnect: false,
            pauseUntil: null,
          },
        });
      }
      await emitRoomSync(roomId);
    }

    if (now - lastInactivitySweepAt >= ROOM_INACTIVITY_SWEEP_INTERVAL_MS) {
      lastInactivitySweepAt = now;
      await cleanupInactiveRooms(now);
    }
  } finally {
    tickLocked = false;
  }
}

async function cleanupUserRoomOnDisconnect(userId: string): Promise<void> {
  const room = await findRoomByUserId(userId);
  if (!room) {
    await cleanupGuestUserIfUnused(userId);
    return;
  }
  const member = room.memberships.find((item) => item.userId === userId);
  if (!member) {
    await cleanupGuestUserIfUnused(userId);
    return;
  }

  markRoomActivity(room.id);

  if (room.status === RoomStatus.PLAYING) {
    const shouldRemove = shouldRemoveDisconnectedMember({
      roomStatus: "playing",
      isOwner: room.ownerId === userId,
      isGuest: member.user.isGuest,
    });
    if (!shouldRemove && room.ownerId === userId) {
      const runtime = runtimeGames.get(room.id);
      if (runtime && runtime.phase !== "finished") {
        pauseRuntimeForOwnerDisconnect(runtime, Date.now());
        await prisma.room.update({
          where: { id: room.id },
          data: {
            pausedByOwnerDisconnect: true,
            pauseUntil: runtime.pauseUntilAt ? new Date(runtime.pauseUntilAt) : null,
          },
        });
        await emitRoomSync(room.id, [userId]);
        return;
      }
    }

    if (!shouldRemove) {
      // Registered non-owners in active game may reconnect and continue.
      await emitRoomSync(room.id, [userId]);
      return;
    }
  }

  const removed = await removeMemberFromRoom({
    roomId: room.id,
    userId,
    reason: "disconnect",
  });
  if (removed.ok) {
    leaveUserSocketsFromRoom(userId, room.id);
    await emitRoomSync(room.id, [userId]);
  }
}

async function cleanupUserOnLogout(userId: string): Promise<void> {
  const room = await findRoomByUserId(userId);
  if (!room) {
    await cleanupGuestUserIfUnused(userId);
    return;
  }

  const removed = await removeMemberFromRoom({
    roomId: room.id,
    userId,
    reason: "leave",
  });
  if (removed.ok) {
    leaveUserSocketsFromRoom(userId, room.id);
    await emitRoomSync(room.id, [userId]);
  }

  await cleanupGuestUserIfUnused(userId);
}

async function leaveCurrentLobbyForUser(userId: string): Promise<ActionResult<null>> {
  const room = await findRoomByUserId(userId);
  if (!room) {
    await cleanupGuestUserIfUnused(userId);
    return ok(null);
  }

  if (room.status === RoomStatus.PLAYING && room.ownerId === userId) {
    const runtime = runtimeGames.get(room.id);
    if (runtime && runtime.phase !== "finished") {
      pauseRuntimeForOwnerDisconnect(runtime, Date.now());
      await prisma.room.update({
        where: { id: room.id },
        data: {
          pausedByOwnerDisconnect: true,
          pauseUntil: runtime.pauseUntilAt ? new Date(runtime.pauseUntilAt) : null,
        },
      });
      markRoomActivity(room.id);
      leaveUserSocketsFromRoom(userId, room.id);
      await emitRoomSync(room.id, [userId]);
      return ok(null);
    }
  }

  const removed = await removeMemberFromRoom({
    roomId: room.id,
    userId,
    reason: "leave",
  });
  if (!removed.ok) return fail(removed.error);

  leaveUserSocketsFromRoom(userId, room.id);
  await emitRoomSync(room.id, [userId]);
  await cleanupGuestUserIfUnused(userId);
  return ok(null);
}

function roomActionInput(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  if (!body || typeof body !== "object") return {};
  return body as Record<string, unknown>;
}

function tokenFromSocket(socket: Socket<never, never, never, SocketData>): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === "string" && authToken.length > 0) {
    return authToken;
  }

  const cookieHeader = socket.handshake.headers.cookie;
  if (typeof cookieHeader === "string") {
    return parseCookieToken(cookieHeader);
  }
  return null;
}

async function bootstrap(): Promise<void> {
  await applySqlitePragmas();
  [dataset, openingDataset, characterDataset] = await Promise.all([
    loadDataset(),
    loadOpeningDataset(),
    loadCharacterDataset(),
  ]);
  rebuildSafeQuestionAccessState();
  rebuildSafeOpeningMediaAccessState();
  rebuildSafeCharacterAccessState();
  datasetAnimeIds = dataset.anime.map((item) => item.id);
  datasetAnimeSet = new Set(datasetAnimeIds);
  openingAnimeIds = openingDataset.anime.map((item) => item.id);
  openingAnimeSet = new Set(openingAnimeIds);
  characterAnimeIds = characterDataset.anime.map((item) => item.id);
  characterAnimeSet = new Set(characterAnimeIds);
  await hydrateRoomActivityMap();
  await pruneOldHistory();
  setInterval(() => {
    void pruneOldHistory().catch((error) => {
      // eslint-disable-next-line no-console
      console.error("pruneOldHistory failed:", error);
    });
  }, 24 * 60 * 60 * 1000);

  const app = Fastify({
    logger: {
      level: process.env.NODE_ENV === "development" ? "debug" : "warn",
    },
  });

  await app.register(cors, {
    origin: CORS_ORIGIN,
    credentials: true,
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
  });

  io = new SocketIOServer(app.server, {
    cors: {
      origin: CORS_ORIGIN,
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      const token = tokenFromSocket(socket);
      if (!token) {
        next(new Error("Unauthorized"));
        return;
      }
      const payload = verifyToken(token);
      if (!payload) {
        next(new Error("Unauthorized"));
        return;
      }
      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true },
      });
      if (!user) {
        next(new Error("Unauthorized"));
        return;
      }
      socket.data.userId = user.id;
      socket.data.lastHeartbeatAt = Date.now();
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.data.userId;
    addOnlineSocket(userId, socket.id);
    socket.join(userChannel(userId));
    socket.data.lastHeartbeatAt = Date.now();

    socket.on("multiplayer:heartbeat", () => {
      socket.data.lastHeartbeatAt = Date.now();
    });

    socket.on("multiplayer:frame-loaded", (payload: unknown) => {
      void handleUserFrameLoaded(userId, payload).catch((error) => {
        app.log.error(error);
      });
    });
    socket.on("multiplayer:opening-loaded", (payload: unknown) => {
      void handleUserOpeningLoaded(userId, payload).catch((error) => {
        app.log.error(error);
      });
    });

    void (async () => {
      await setMemberOnlineState(userId, true, socket.id);
      const room = await findRoomByUserId(userId);
      if (room) {
        markRoomActivity(room.id);
        socket.join(roomChannel(room.id));
        refreshRuntimeFromRoom(room);

        if (room.ownerId === userId && room.status === RoomStatus.PLAYING) {
          const runtime = runtimeGames.get(room.id);
          if (runtime?.isPaused) {
            resumeRuntimeAfterPause(runtime, Date.now());
            await prisma.room.update({
              where: { id: room.id },
              data: {
                pausedByOwnerDisconnect: false,
                pauseUntil: null,
              },
            });
          }
        }

        await emitRoomSync(room.id, [userId]);
      } else {
        await emitUserSync(userId);
      }
    })().catch((error) => {
      app.log.error(error);
    });

    socket.on("disconnect", () => {
      void finalizeSocketDisconnect(userId, socket.id).catch((error) => {
        app.log.error(error);
      });
    });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/dataset", async (request, reply) => {
    const cached = cachedDatasetResponse;
    if (!cached) {
      reply.status(503);
      return reply.send({ error: "Dataset not ready" });
    }
    const ifNoneMatchHeader = request.headers["if-none-match"];
    const ifNoneMatch =
      typeof ifNoneMatchHeader === "string" ? ifNoneMatchHeader.trim() : "";
    // nginx после gzip превращает strong ETag в weak (W/"..."), поэтому
    // сравниваем по содержимому, игнорируя W/-префикс с обеих сторон.
    const stripWeak = (value: string): string =>
      value.startsWith("W/") ? value.slice(2) : value;
    if (ifNoneMatch && stripWeak(ifNoneMatch) === stripWeak(cached.etag)) {
      reply.status(304);
      reply.header("etag", cached.etag);
      return reply.send();
    }
    reply.type("application/json; charset=utf-8");
    reply.header("etag", cached.etag);
    reply.header("cache-control", "public, max-age=60, must-revalidate");
    return reply.send(cached.body);
  });

  app.get("/api/characters", async (request, reply) => {
    const cached = cachedCharacterDatasetResponse;
    if (!cached) {
      reply.status(503);
      return reply.send({ error: "Character dataset not ready" });
    }
    const ifNoneMatchHeader = request.headers["if-none-match"];
    const ifNoneMatch =
      typeof ifNoneMatchHeader === "string" ? ifNoneMatchHeader.trim() : "";
    const stripWeak = (value: string): string =>
      value.startsWith("W/") ? value.slice(2) : value;
    if (ifNoneMatch && stripWeak(ifNoneMatch) === stripWeak(cached.etag)) {
      reply.status(304);
      reply.header("etag", cached.etag);
      return reply.send();
    }
    reply.type("application/json; charset=utf-8");
    reply.header("etag", cached.etag);
    reply.header("cache-control", "public, max-age=60, must-revalidate");
    return reply.send(cached.body);
  });

  app.get("/api/character/:questionId", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { questionId?: string };
    const questionId = typeof params.questionId === "string" ? params.questionId.trim() : "";
    if (!questionId) {
      reply.status(404);
      return reply.send();
    }
    const entry = characterFilesByQuestionId.get(questionId);
    if (!entry) {
      reply.status(404);
      return reply.send();
    }
    if (STATIC_ACCEL_REDIRECT_ENABLED) {
      const accelPath = buildAccelRedirectPath(
        STATIC_ACCEL_CHARACTERS_PREFIX,
        CHARACTER_FILES_ROOT,
        entry.absolutePath
      );
      if (accelPath) {
        reply.header("cache-control", "public, max-age=31536000, immutable");
        reply.header("x-accel-redirect", accelPath);
        return reply.send();
      }
    }
    try {
      const buf = await readFile(entry.absolutePath);
      reply.header("cache-control", "public, max-age=31536000, immutable");
      reply.type(entry.mimeType);
      return reply.send(buf);
    } catch {
      reply.status(404);
      return reply.send();
    }
  });

  app.get(
    "/api/animethemes",
    async (
      request: FastifyRequest<{
        Querystring: {
          search?: string;
          q?: string;
          debug?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const searchRaw = request.query.search ?? request.query.q ?? "";
      const search = typeof searchRaw === "string" ? searchRaw.trim() : "";
      const debug = request.query.debug === "1";
      const result = await resolveAnimethemesSearch(search, debug);
      reply.status(result.status).send(result.body);
    }
  );

  app.get(
    "/api/animethemes/cover",
    async (
      request: FastifyRequest<{
        Querystring: {
          slug?: string;
          title?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const slugRaw = request.query.slug ?? "";
      const titleRaw = request.query.title ?? "";
      const slug = typeof slugRaw === "string" ? slugRaw.trim() : "";
      const title = typeof titleRaw === "string" ? titleRaw.trim() : "";

      const result = await resolveAnimethemesCover(slug, title);
      if (Buffer.isBuffer(result.body)) {
        reply.header("cache-control", "public, max-age=86400");
        reply.type(result.contentType);
        return reply.status(result.status).send(result.body);
      }
      return reply.status(result.status).send(result.body);
    }
  );

  app.get(
    "/api/themes-moe/anime/search/:query",
    async (
      request: FastifyRequest<{
        Params: {
          query?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const raw = request.params.query ?? "";
      const query = typeof raw === "string" ? raw.trim() : "";
      const result = await resolveThemesMoeAnimeSearch(query);
      reply.status(result.status).send(result.body);
    }
  );

  app.get(
    "/api/themes-moe/themes/:malId",
    async (
      request: FastifyRequest<{
        Params: {
          malId?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const malIdRaw = request.params.malId ?? "";
      const malId = Number(malIdRaw);
      const result = await resolveThemesMoeThemesByMalId(malId);
      reply.status(result.status).send(result.body);
    }
  );

  app.get(
    "/api/themes-moe/themes/:malId/:themeType/mirrors",
    async (
      request: FastifyRequest<{
        Params: {
          malId?: string;
          themeType?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const malIdRaw = request.params.malId ?? "";
      const themeTypeRaw = request.params.themeType ?? "";
      const malId = Number(malIdRaw);
      const themeType = typeof themeTypeRaw === "string" ? themeTypeRaw.trim() : "";
      const result = await resolveThemesMoeThemeMirrors(malId, themeType);
      reply.status(result.status).send(result.body);
    }
  );

  app.get(
    "/api/themes-moe/mal/:username",
    async (
      request: FastifyRequest<{
        Params: {
          username?: string;
        };
      }>,
      reply: FastifyReply
    ) => {
      const raw = request.params.username ?? "";
      const username = typeof raw === "string" ? raw.trim() : "";
      const result = await resolveThemesMoeMalByUsername(username);
      reply.status(result.status).send(result.body);
    }
  );

  app.get("/api/frame/:questionId", async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as { questionId?: string };
    const questionId = typeof params.questionId === "string" ? params.questionId.trim() : "";
    if (!questionId) {
      reply.status(404);
      return reply.send();
    }

    const frameEntry = frameFilesByQuestionId.get(questionId);
    if (!frameEntry) {
      reply.status(404);
      return reply.send();
    }

    if (STATIC_ACCEL_REDIRECT_ENABLED) {
      const accelPath = buildAccelRedirectPath(
        STATIC_ACCEL_FRAMES_PREFIX,
        FRAME_FILES_ROOT,
        frameEntry.absolutePath
      );
      if (accelPath) {
        reply.header("cache-control", "public, max-age=31536000, immutable");
        reply.header("x-accel-redirect", accelPath);
        return reply.send();
      }
    }

    try {
      const imageBuffer = await readFile(frameEntry.absolutePath);
      reply.header("cache-control", "public, max-age=31536000, immutable");
      reply.type(frameEntry.mimeType);
      return reply.send(imageBuffer);
    } catch {
      reply.status(404);
      return reply.send();
    }
  });

  app.get(
    "/api/opening-media/:mediaType/:questionId",
    async (request: FastifyRequest, reply: FastifyReply) => {
      const params = request.params as {
        mediaType?: string;
        questionId?: string;
      };
      const mediaType =
        typeof params.mediaType === "string" ? params.mediaType.trim().toLowerCase() : "";
      const questionId =
        typeof params.questionId === "string" ? params.questionId.trim() : "";
      if (!questionId || (mediaType !== "audio" && mediaType !== "video")) {
        reply.status(404);
        return reply.send();
      }

      const mediaEntry = openingMediaByQuestionId.get(questionId);
      const fileEntry =
        mediaType === "audio" ? mediaEntry?.audio ?? null : mediaEntry?.video ?? null;
      if (!fileEntry) {
        reply.status(404);
        return reply.send();
      }

      if (STATIC_ACCEL_REDIRECT_ENABLED) {
        const accelPath = buildAccelRedirectPath(
          STATIC_ACCEL_OPENINGS_PREFIX,
          OPENING_FILES_ROOT,
          fileEntry.absolutePath
        );
        if (accelPath) {
          reply.header("cache-control", "public, max-age=31536000, immutable");
          reply.header("x-accel-redirect", accelPath);
          return reply.send();
        }
      }

      try {
        const fileStat = await stat(fileEntry.absolutePath);
        const fileSize = fileStat.size;
        const rawRange = request.headers.range;
        const rangeHeader = Array.isArray(rawRange) ? rawRange[0] : rawRange;
        reply.header("cache-control", "public, max-age=31536000, immutable");
        reply.header("accept-ranges", "bytes");
        reply.type(fileEntry.mimeType);

        if (typeof rangeHeader === "string" && rangeHeader.trim().length > 0) {
          const range = parseHttpByteRange(rangeHeader, fileSize);
          if (!range) {
            reply.status(416);
            reply.header("content-range", `bytes */${fileSize}`);
            return reply.send();
          }

          const contentLength = range.end - range.start + 1;
          reply.status(206);
          reply.header("content-range", `bytes ${range.start}-${range.end}/${fileSize}`);
          reply.header("content-length", String(contentLength));
          return reply.send(
            createReadStream(fileEntry.absolutePath, {
              start: range.start,
              end: range.end,
            })
          );
        }

        reply.header("content-length", String(fileSize));
        return reply.send(createReadStream(fileEntry.absolutePath));
      } catch {
        reply.status(404);
        return reply.send();
      }
    }
  );

  app.get("/api/auth/rules", async () => ({
    authValidation: {
      ...authRules,
      avatars: AVATAR_IDS,
      customAvatarMaxBytes: CUSTOM_AVATAR_MAX_BYTES,
    },
  }));

  app.get("/api/auth/me", async (request, reply) => {
    const user = await resolveAuthUser(request);
    if (!user) {
      reply.status(401).send({ error: "Unauthorized" });
      return;
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { lastSeenAt: new Date() },
    });

    const session: AuthSessionResponse = {
      token: "",
      expiresAt: user.isGuest ? null : Date.now() + JWT_EXPIRES_USER_SEC * 1000,
      user,
    };
    reply.send({ session });
  });

  app.get(
    "/api/admin/stats",
    { preHandler: requireAdmin },
    async (_request: AuthRequest, reply: FastifyReply) => {
      const now = Date.now();
      const day = 24 * 60 * 60 * 1000;
      const last7d = new Date(now - 7 * day);
      const prev7d = new Date(now - 14 * day);
      const last14dStart = new Date(now - 14 * day);
      // Округляем «сегодня 00:00 локально», но БД хранит UTC — берём UTC-сутки.
      const todayUtcMidnight = new Date(
        Date.UTC(
          new Date(now).getUTCFullYear(),
          new Date(now).getUTCMonth(),
          new Date(now).getUTCDate()
        )
      );

      const [
        userTotal,
        userVerified,
        userGuests,
        userNewLast7d,
        userNewPrev7d,
        gamesTotal,
        gamesLast7d,
        roundsTotal,
        correctTotal,
        answersFrame,
        answersOpening,
        answersCharacter,
        answersUnknownMode,
        roomsLobby,
        roomsPlaying,
        roomsFinished,
        roomsLast7d,
        roomsPrev7d,
        rawDailyAnswers,
        rawDailyUsers,
        topPlayersRaw,
        recentGamesRaw,
        activeRoomsRaw,
      ] = await Promise.all([
        prisma.user.count(),
        prisma.user.count({ where: { emailVerified: true } }),
        prisma.user.count({ where: { isGuest: true } }),
        prisma.user.count({ where: { createdAt: { gte: last7d } } }),
        prisma.user.count({
          where: { createdAt: { gte: prev7d, lt: last7d } },
        }),
        prisma.gameHistory.count(),
        prisma.gameHistory.count({ where: { createdAt: { gte: last7d } } }),
        prisma.gameAnswer.count(),
        prisma.gameAnswer.count({ where: { isCorrect: true } }),
        prisma.gameAnswer.count({ where: { gameMode: "frame" } }),
        prisma.gameAnswer.count({ where: { gameMode: "opening" } }),
        prisma.gameAnswer.count({ where: { gameMode: "character" } }),
        prisma.gameAnswer.count({ where: { gameMode: null } }),
        prisma.room.count({ where: { status: RoomStatus.LOBBY } }),
        prisma.room.count({ where: { status: RoomStatus.PLAYING } }),
        prisma.room.count({ where: { status: RoomStatus.FINISHED } }),
        prisma.room.count({ where: { createdAt: { gte: last7d } } }),
        prisma.room.count({
          where: { createdAt: { gte: prev7d, lt: last7d } },
        }),
        // Сырые createdAt за 14д — потом сгруппируем по UTC-датам в JS.
        prisma.gameAnswer.findMany({
          where: { createdAt: { gte: last14dStart } },
          select: { createdAt: true },
        }),
        prisma.user.findMany({
          where: { createdAt: { gte: last14dStart } },
          select: { createdAt: true },
        }),
        // Топ-игроки: по RoomMember агрегируем (score / correct / answered).
        prisma.roomMember.groupBy({
          by: ["userId"],
          _sum: { score: true, correct: true, answered: true },
          orderBy: { _sum: { score: "desc" } },
          take: 10,
        }),
        prisma.gameHistory.findMany({
          orderBy: { finishedAt: "desc" },
          take: 10,
          select: {
            id: true,
            roomId: true,
            finishedAt: true,
            roundsPlayed: true,
          },
        }),
        prisma.room.findMany({
          where: { status: { in: [RoomStatus.LOBBY, RoomStatus.PLAYING] } },
          orderBy: { updatedAt: "desc" },
          take: 20,
          select: {
            id: true,
            ownerId: true,
            status: true,
            selectedAnimeIds: true,
            createdAt: true,
            updatedAt: true,
            owner: { select: { nickname: true, avatarId: true } },
            memberships: { select: { userId: true } },
          },
        }),
      ]);

      // Гидрируем имена топ-игроков отдельным запросом.
      const topUserIds = topPlayersRaw.map((p) => p.userId);
      const topUserInfo = topUserIds.length
        ? await prisma.user.findMany({
            where: { id: { in: topUserIds } },
            select: { id: true, nickname: true, avatarId: true, isGuest: true },
          })
        : [];
      const topUserMap = new Map(topUserInfo.map((u) => [u.id, u]));
      const topPlayers = topPlayersRaw.map((p) => {
        const info = topUserMap.get(p.userId);
        const score = p._sum.score ?? 0;
        const answered = p._sum.answered ?? 0;
        const correct = p._sum.correct ?? 0;
        return {
          userId: p.userId,
          nickname: info?.nickname ?? "?",
          avatarId: info?.avatarId ?? "avatar-01",
          isGuest: info?.isGuest ?? false,
          score,
          answered,
          correct,
          accuracyPercent:
            answered > 0 ? Math.round((correct / answered) * 1000) / 10 : 0,
        };
      });

      // Активные комнаты — count участников и читаем gameMode из настроек.
      const activeRooms = activeRoomsRaw.map((room) => {
        const settings = parseRoomGameplaySettings(room.selectedAnimeIds);
        return {
          id: room.id,
          ownerNickname: room.owner?.nickname ?? "?",
          ownerAvatarId: room.owner?.avatarId ?? "avatar-01",
          status: room.status === RoomStatus.PLAYING ? "playing" : "lobby",
          gameMode: settings.gameMode,
          playerCount: room.memberships.length,
          createdAt: room.createdAt.getTime(),
          updatedAt: room.updatedAt.getTime(),
        };
      });

      // Последние партии — нужны owner/mode/players. Делаем lookup по roomId.
      const recentRoomIds = recentGamesRaw.map((g) => g.roomId);
      const recentRooms = recentRoomIds.length
        ? await prisma.room.findMany({
            where: { id: { in: recentRoomIds } },
            select: {
              id: true,
              selectedAnimeIds: true,
              owner: { select: { nickname: true, avatarId: true } },
              memberships: { select: { userId: true } },
            },
          })
        : [];
      const recentRoomMap = new Map(recentRooms.map((r) => [r.id, r]));
      const recentGames = recentGamesRaw.map((g) => {
        const room = recentRoomMap.get(g.roomId);
        const settings = room ? parseRoomGameplaySettings(room.selectedAnimeIds) : null;
        return {
          id: g.id,
          roomId: g.roomId,
          finishedAt: g.finishedAt.getTime(),
          roundsPlayed: g.roundsPlayed,
          gameMode: settings?.gameMode ?? null,
          ownerNickname: room?.owner?.nickname ?? null,
          ownerAvatarId: room?.owner?.avatarId ?? null,
          playerCount: room?.memberships.length ?? 0,
        };
      });

      // Daily activity за 14 дней (UTC-сутки).
      const days: string[] = [];
      for (let i = 13; i >= 0; i -= 1) {
        const d = new Date(todayUtcMidnight.getTime() - i * day);
        days.push(d.toISOString().slice(0, 10));
      }
      const answersByDay = new Map<string, number>(days.map((d) => [d, 0]));
      const usersByDay = new Map<string, number>(days.map((d) => [d, 0]));
      for (const a of rawDailyAnswers) {
        const key = a.createdAt.toISOString().slice(0, 10);
        if (answersByDay.has(key)) {
          answersByDay.set(key, (answersByDay.get(key) ?? 0) + 1);
        }
      }
      for (const u of rawDailyUsers) {
        const key = u.createdAt.toISOString().slice(0, 10);
        if (usersByDay.has(key)) {
          usersByDay.set(key, (usersByDay.get(key) ?? 0) + 1);
        }
      }
      const dailyActivity = days.map((date) => ({
        date,
        answers: answersByDay.get(date) ?? 0,
        newUsers: usersByDay.get(date) ?? 0,
      }));

      // Размеры файлов/папок.
      async function safeStat(path: string): Promise<number> {
        try {
          return (await stat(path)).size;
        } catch {
          return 0;
        }
      }
      async function dirSize(path: string): Promise<number> {
        try {
          // du -sb — самый быстрый и точный путь.
          const { execFileSync } = await import("node:child_process");
          const out = execFileSync("du", ["-sb", path], {
            encoding: "utf8",
            timeout: 5000,
          });
          return Number(out.split(/\s+/)[0]) || 0;
        } catch {
          return 0;
        }
      }
      const dbPath = resolve(process.cwd(), "prisma", "dev.db");
      const [
        dbSize,
        dbWalSize,
        dbShmSize,
        framesSize,
        openingsSize,
        charactersSize,
      ] = await Promise.all([
        safeStat(dbPath),
        safeStat(dbPath + "-wal"),
        safeStat(dbPath + "-shm"),
        dirSize(FRAME_FILES_ROOT),
        dirSize(OPENING_FILES_ROOT),
        dirSize(CHARACTER_FILES_ROOT),
      ]);

      // Свободное место на разделе с БД.
      let diskFree = 0;
      let diskTotal = 0;
      try {
        const fs = await statfs(dbPath);
        diskFree = Number(fs.bavail) * Number(fs.bsize);
        diskTotal = Number(fs.blocks) * Number(fs.bsize);
      } catch {
        // ignore
      }

      // Сокеты: счётчик всех активных подключений.
      let socketCount = 0;
      for (const sockets of onlineSockets.values()) socketCount += sockets.size;

      const accuracyPercent =
        roundsTotal > 0 ? Math.round((correctTotal / roundsTotal) * 1000) / 10 : 0;

      reply.send({
        serverNow: now,
        users: {
          total: userTotal,
          verified: userVerified,
          guests: userGuests,
          online: onlineSockets.size,
          newLast7d: userNewLast7d,
          newPrev7d: userNewPrev7d,
        },
        games: {
          totalGames: gamesTotal,
          totalGamesLast7d: gamesLast7d,
          totalAnswers: roundsTotal,
          totalCorrect: correctTotal,
          accuracyPercent,
          byMode: {
            frame: answersFrame,
            opening: answersOpening,
            character: answersCharacter,
            unknown: answersUnknownMode,
          },
        },
        rooms: {
          lobby: roomsLobby,
          playing: roomsPlaying,
          finished: roomsFinished,
          activeRuntime: runtimeGames.size,
          createdLast7d: roomsLast7d,
          createdPrev7d: roomsPrev7d,
          active: activeRooms,
        },
        topPlayers,
        recentGames,
        dailyActivity,
        sockets: {
          uniqueUsers: onlineSockets.size,
          connections: socketCount,
        },
        system: {
          uptimeSec: Math.round(process.uptime()),
          nodeVersion: process.version,
          memoryRssBytes: process.memoryUsage().rss,
          loadAvg: os.loadavg(),
          cpus: os.cpus().length,
        },
        storage: {
          dbBytes: dbSize,
          dbWalBytes: dbWalSize,
          dbShmBytes: dbShmSize,
          framesBytes: framesSize,
          openingsBytes: openingsSize,
          charactersBytes: charactersSize,
          diskFreeBytes: diskFree,
          diskTotalBytes: diskTotal,
        },
        datasets: {
          frame: {
            anime: dataset.anime.length,
            questions: publicDatasetQuestions.length,
            etag: cachedDatasetResponse?.etag ?? null,
          },
          opening: {
            anime: openingDataset.anime.length,
            questions: openingDataset.questions.length,
          },
          character: {
            anime: characterDataset.anime.length,
            questions: publicCharacterQuestions.length,
            etag: cachedCharacterDatasetResponse?.etag ?? null,
          },
        },
      });
    }
  );

  app.post(
    "/api/auth/profile/avatar",
    { preHandler: requireAuth },
    async (request: AuthRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const avatarRaw = typeof body.avatarId === "string" ? body.avatarId : "";
      const avatarDataUrlRaw =
        typeof body.avatarDataUrl === "string" ? body.avatarDataUrl : "";

      const currentUser = request.authUser!;
      const avatarResult = resolveAvatarValue({
        avatarIdRaw: avatarRaw,
        avatarDataUrlRaw,
        fallbackSeed: currentUser.login ?? currentUser.nickname ?? currentUser.id,
      });
      if (!avatarResult.ok) {
        reply.status(400).send({ error: avatarResult.error });
        return;
      }

      const updatedUser = await prisma.user.update({
        where: { id: currentUser.id },
        data: {
          avatarId: avatarResult.value,
          lastSeenAt: new Date(),
        },
      });

      const room = await findRoomByUserId(currentUser.id);
      if (room) {
        markRoomActivity(room.id);
        await emitRoomSync(room.id);
      } else {
        await emitUserSync(currentUser.id);
      }

      reply.send({
        user: serializeUser(updatedUser),
      });
    }
  );

  // --- Смена никнейма (без подтверждения) ----------------------------------
  app.post(
    "/api/auth/profile/nickname",
    { preHandler: requireAuth },
    async (request: AuthRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const nicknameRaw = typeof body.nickname === "string" ? body.nickname : "";
      const nicknameError = validateNickname(nicknameRaw);
      if (nicknameError) {
        reply.status(400).send({ error: nicknameError });
        return;
      }
      const currentUser = request.authUser!;
      if (currentUser.isGuest) {
        reply.status(403).send({ error: "Гости не могут менять никнейм." });
        return;
      }
      const nickname = normalizeNickname(nicknameRaw, "user");

      const taken = await prisma.user.findUnique({
        where: { nickname },
        select: { id: true },
      });
      if (taken && taken.id !== currentUser.id) {
        reply.status(409).send({ error: "Никнейм занят." });
        return;
      }

      const updatedUser = await prisma.user.update({
        where: { id: currentUser.id },
        data: { nickname, lastSeenAt: new Date() },
      });

      const room = await findRoomByUserId(currentUser.id);
      if (room) {
        markRoomActivity(room.id);
        await emitRoomSync(room.id);
      } else {
        await emitUserSync(currentUser.id);
      }

      reply.send({ user: serializeUser(updatedUser) });
    }
  );

  // --- Смена пароля через код на привязанный email --------------------------
  // Поток: profile/password/start (только авторизованный, шлёт код)
  //        → profile/password/verify { code, newPassword } (меняет hash).
  // Новый пароль вводится только на шаге verify — до этого момента
  // мы ничего парольного в БД не храним.
  app.post(
    "/api/auth/profile/password/start",
    { preHandler: requireAuth },
    async (request: AuthRequest, reply: FastifyReply) => {
      const currentUser = request.authUser!;
      if (currentUser.isGuest) {
        reply.status(403).send({ error: "Гости не могут менять пароль." });
        return;
      }
      const account = await prisma.user.findUnique({ where: { id: currentUser.id } });
      if (!account || !account.email) {
        reply.status(400).send({ error: "К аккаунту не привязан email." });
        return;
      }

      const recent = await prisma.emailVerificationCode.findFirst({
        where: { email: account.email, purpose: "password-change" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      if (
        recent &&
        Date.now() - recent.createdAt.getTime() < EMAIL_CODE_RESEND_COOLDOWN_MS
      ) {
        reply.status(429).send({
          error: `Подождите ${Math.ceil(EMAIL_CODE_RESEND_COOLDOWN_MS / 1000)} с перед повторной отправкой.`,
        });
        return;
      }

      const code = generateOtpCode();
      const codeHash = hashOtpCode(code);
      await prisma.emailVerificationCode.deleteMany({
        where: { email: account.email, purpose: "password-change" },
      });
      await prisma.emailVerificationCode.create({
        data: {
          email: account.email,
          codeHash,
          purpose: "password-change",
          payload: JSON.stringify({ userId: account.id }),
          expiresAt: new Date(Date.now() + EMAIL_CODE_TTL_MS),
        },
      });

      const { subject, html, text } = buildVerificationEmail(code);
      try {
        await sendEmail({ to: account.email, subject, html, text });
      } catch (error) {
        app.log.error(error);
        reply.status(502).send({ error: "Не удалось отправить письмо. Попробуйте позже." });
        return;
      }
      reply.send({
        ok: true,
        email: account.email,
        expiresInSec: Math.floor(EMAIL_CODE_TTL_MS / 1000),
      });
    }
  );

  app.post(
    "/api/auth/profile/password/verify",
    { preHandler: requireAuth },
    async (request: AuthRequest, reply: FastifyReply) => {
      const currentUser = request.authUser!;
      if (currentUser.isGuest) {
        reply.status(403).send({ error: "Гости не могут менять пароль." });
        return;
      }
      const body = roomActionInput(request);
      const codeRaw = typeof body.code === "string" ? body.code : "";
      const code = codeRaw.replace(/\D/g, "");
      const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";

      if (code.length !== 6) {
        reply.status(400).send({ error: "Введите 6-значный код." });
        return;
      }
      const passwordError = validatePassword(newPassword);
      if (passwordError) {
        reply.status(400).send({ error: passwordError });
        return;
      }

      const account = await prisma.user.findUnique({ where: { id: currentUser.id } });
      if (!account || !account.email) {
        reply.status(400).send({ error: "К аккаунту не привязан email." });
        return;
      }

      const record = await prisma.emailVerificationCode.findFirst({
        where: { email: account.email, purpose: "password-change" },
        orderBy: { createdAt: "desc" },
      });
      if (!record) {
        reply.status(404).send({ error: "Код не запрашивался или истёк." });
        return;
      }
      if (record.expiresAt.getTime() < Date.now()) {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(410).send({ error: "Код истёк. Запросите новый." });
        return;
      }
      if (record.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(429).send({ error: "Слишком много попыток. Запросите новый код." });
        return;
      }
      // Защита от подмены: payload должен указывать на текущего юзера.
      try {
        const payload = JSON.parse(record.payload) as { userId?: string };
        if (payload.userId !== account.id) {
          reply.status(403).send({ error: "Код не подходит для этого аккаунта." });
          return;
        }
      } catch {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(400).send({ error: "Повреждённый запрос. Запросите код заново." });
        return;
      }
      if (hashOtpCode(code) !== record.codeHash) {
        await prisma.emailVerificationCode.update({
          where: { id: record.id },
          data: { attempts: { increment: 1 } },
        });
        reply.status(400).send({
          error: `Неверный код. Осталось попыток: ${EMAIL_CODE_MAX_ATTEMPTS - record.attempts - 1}.`,
        });
        return;
      }

      const passwordHash = await hashPassword(newPassword);
      await prisma.user.update({
        where: { id: account.id },
        data: { passwordHash, lastSeenAt: new Date() },
      });
      await prisma.emailVerificationCode.delete({ where: { id: record.id } });

      reply.send({ ok: true });
    }
  );

  const rateLimitConfig = {
    config: {
      rateLimit: {
        max: LOGIN_RATE_LIMIT_MAX,
        timeWindow: `${LOGIN_RATE_LIMIT_WINDOW_SEC} seconds`,
      },
    },
  };

  // ---- Регистрация: 2-шаговая через email-код ------------------------
  // Шаг 1: client отправляет email + nickname + password + avatar.
  //   Сервер кладёт всё в EmailVerificationCode (hash кода + payload),
  //   шлёт код на email. User в БД пока НЕ создаётся.
  // Шаг 2: client присылает email + код. Сервер проверяет, создаёт User,
  //   выдаёт сессионную куку.

  type RegisterPayload = {
    nickname: string;
    passwordHash: string;
    avatarId: string;
  };

  async function sendVerificationCode(
    email: string,
    payload: RegisterPayload,
    purpose: string
  ): Promise<void> {
    const code = generateOtpCode();
    const codeHash = hashOtpCode(code);
    await prisma.emailVerificationCode.deleteMany({ where: { email, purpose } });
    await prisma.emailVerificationCode.create({
      data: {
        email,
        codeHash,
        purpose,
        payload: JSON.stringify(payload),
        expiresAt: new Date(Date.now() + EMAIL_CODE_TTL_MS),
      },
    });
    const { subject, html, text } = buildVerificationEmail(code);
    await sendEmail({ to: email, subject, html, text });
  }

  app.post(
    "/api/auth/register/start",
    rateLimitConfig,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const emailRaw = typeof body.email === "string" ? body.email : "";
      const nicknameRaw = typeof body.nickname === "string" ? body.nickname : "";
      const password = typeof body.password === "string" ? body.password : "";
      const avatarRaw = typeof body.avatarId === "string" ? body.avatarId : "";
      const avatarDataUrlRaw =
        typeof body.avatarDataUrl === "string" ? body.avatarDataUrl : "";

      const emailError = validateEmail(emailRaw);
      if (emailError) {
        reply.status(400).send({ error: emailError });
        return;
      }
      const nicknameError = validateNickname(nicknameRaw);
      if (nicknameError) {
        reply.status(400).send({ error: nicknameError });
        return;
      }
      const passwordError = validatePassword(password);
      if (passwordError) {
        reply.status(400).send({ error: passwordError });
        return;
      }

      const email = normalizeEmail(emailRaw);
      const nickname = normalizeNickname(nicknameRaw, "user");

      const [emailTaken, nicknameTaken, recentCode] = await Promise.all([
        prisma.user.findUnique({ where: { email }, select: { id: true } }),
        prisma.user.findUnique({ where: { nickname }, select: { id: true } }),
        prisma.emailVerificationCode.findFirst({
          where: { email, purpose: "register" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        }),
      ]);
      if (emailTaken) {
        reply.status(409).send({ error: "Этот email уже зарегистрирован." });
        return;
      }
      if (nicknameTaken) {
        reply.status(409).send({ error: "Никнейм занят." });
        return;
      }
      if (
        recentCode &&
        Date.now() - recentCode.createdAt.getTime() < EMAIL_CODE_RESEND_COOLDOWN_MS
      ) {
        reply.status(429).send({
          error: `Подождите ${Math.ceil(EMAIL_CODE_RESEND_COOLDOWN_MS / 1000)} с перед повторной отправкой.`,
        });
        return;
      }

      const avatarResult = resolveAvatarValue({
        avatarIdRaw: avatarRaw,
        avatarDataUrlRaw,
        fallbackSeed: nickname,
      });
      if (!avatarResult.ok) {
        reply.status(400).send({ error: avatarResult.error });
        return;
      }

      const passwordHash = await hashPassword(password);
      try {
        await sendVerificationCode(
          email,
          { nickname, passwordHash, avatarId: avatarResult.value },
          "register"
        );
      } catch (error) {
        app.log.error(error);
        reply.status(502).send({ error: "Не удалось отправить письмо. Попробуйте позже." });
        return;
      }

      reply.send({
        ok: true,
        email,
        expiresInSec: Math.floor(EMAIL_CODE_TTL_MS / 1000),
      });
    }
  );

  app.post(
    "/api/auth/register/resend",
    rateLimitConfig,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const emailRaw = typeof body.email === "string" ? body.email : "";
      const emailError = validateEmail(emailRaw);
      if (emailError) {
        reply.status(400).send({ error: emailError });
        return;
      }
      const email = normalizeEmail(emailRaw);

      const existing = await prisma.emailVerificationCode.findFirst({
        where: { email, purpose: "register" },
        orderBy: { createdAt: "desc" },
      });
      if (!existing) {
        reply.status(404).send({ error: "Нет активной заявки. Начните регистрацию заново." });
        return;
      }
      if (Date.now() - existing.createdAt.getTime() < EMAIL_CODE_RESEND_COOLDOWN_MS) {
        reply.status(429).send({
          error: `Подождите ${Math.ceil(EMAIL_CODE_RESEND_COOLDOWN_MS / 1000)} с перед повторной отправкой.`,
        });
        return;
      }

      const payload = JSON.parse(existing.payload) as RegisterPayload;
      try {
        await sendVerificationCode(email, payload, "register");
      } catch (error) {
        app.log.error(error);
        reply.status(502).send({ error: "Не удалось отправить письмо. Попробуйте позже." });
        return;
      }
      reply.send({ ok: true, expiresInSec: Math.floor(EMAIL_CODE_TTL_MS / 1000) });
    }
  );

  app.post(
    "/api/auth/register/verify",
    rateLimitConfig,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const emailRaw = typeof body.email === "string" ? body.email : "";
      const codeRaw = typeof body.code === "string" ? body.code : "";
      const code = codeRaw.replace(/\D/g, "");
      const emailError = validateEmail(emailRaw);
      if (emailError) {
        reply.status(400).send({ error: emailError });
        return;
      }
      if (code.length !== 6) {
        reply.status(400).send({ error: "Введите 6-значный код." });
        return;
      }
      const email = normalizeEmail(emailRaw);

      const record = await prisma.emailVerificationCode.findFirst({
        where: { email, purpose: "register" },
        orderBy: { createdAt: "desc" },
      });
      if (!record) {
        reply.status(404).send({ error: "Заявка не найдена. Начните регистрацию заново." });
        return;
      }
      if (record.expiresAt.getTime() < Date.now()) {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(410).send({ error: "Код истёк. Запросите новый." });
        return;
      }
      if (record.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(429).send({ error: "Слишком много попыток. Запросите новый код." });
        return;
      }

      if (hashOtpCode(code) !== record.codeHash) {
        await prisma.emailVerificationCode.update({
          where: { id: record.id },
          data: { attempts: { increment: 1 } },
        });
        reply.status(400).send({
          error: `Неверный код. Осталось попыток: ${EMAIL_CODE_MAX_ATTEMPTS - record.attempts - 1}.`,
        });
        return;
      }

      const payload = JSON.parse(record.payload) as RegisterPayload;

      // Финальная проверка уникальности — на случай если кто-то занял
      // никнейм или email между шагом 1 и шагом 2.
      const [emailTaken, nicknameTaken] = await Promise.all([
        prisma.user.findUnique({ where: { email }, select: { id: true } }),
        prisma.user.findUnique({
          where: { nickname: payload.nickname },
          select: { id: true },
        }),
      ]);
      if (emailTaken) {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(409).send({ error: "Этот email уже зарегистрирован." });
        return;
      }
      if (nicknameTaken) {
        await prisma.emailVerificationCode.delete({ where: { id: record.id } });
        reply.status(409).send({ error: "Никнейм занят." });
        return;
      }

      const created = await prisma.user.create({
        data: {
          email,
          emailVerified: true,
          passwordHash: payload.passwordHash,
          nickname: payload.nickname,
          avatarId: payload.avatarId,
          isGuest: false,
        },
      });
      await prisma.emailVerificationCode.delete({ where: { id: record.id } });

      const tokenData = signUserToken({
        userId: created.id,
        login: created.nickname,
        isGuest: created.isGuest,
      });
      setAuthCookie(reply, tokenData.token, tokenData.expiresAt, false);

      const session: AuthSessionResponse = {
        token: "",
        expiresAt: tokenData.expiresAt,
        user: serializeUser(created),
      };
      reply.send({ session });
    }
  );

  app.post(
    "/api/auth/login",
    rateLimitConfig,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const identifierRaw =
        typeof body.identifier === "string"
          ? body.identifier
          : typeof body.email === "string"
            ? body.email
            : typeof body.login === "string"
              ? body.login
              : "";
      const password = typeof body.password === "string" ? body.password : "";
      const identifier = identifierRaw.trim();
      if (identifier.length === 0 || password.length === 0) {
        reply.status(401).send({ error: "Неверные данные для входа." });
        return;
      }

      // Если в идентификаторе есть @ — считаем email, иначе nickname.
      const account = identifier.includes("@")
        ? await prisma.user.findUnique({ where: { email: normalizeEmail(identifier) } })
        : await prisma.user.findUnique({ where: { nickname: identifier } });

      if (!account || account.isGuest || !account.passwordHash) {
        reply.status(401).send({ error: "Неверные данные для входа." });
        return;
      }

      const valid = await verifyPassword(password, account.passwordHash);
      if (!valid) {
        reply.status(401).send({ error: "Неверные данные для входа." });
        return;
      }

      const tokenData = signUserToken({
        userId: account.id,
        login: account.nickname,
        isGuest: account.isGuest,
      });
      setAuthCookie(reply, tokenData.token, tokenData.expiresAt, false);

      await prisma.user.update({
        where: { id: account.id },
        data: { lastSeenAt: new Date() },
      });

      const session: AuthSessionResponse = {
        token: "",
        expiresAt: tokenData.expiresAt,
        user: serializeUser(account),
      };
      reply.send({ session });
    }
  );

  app.post("/api/auth/guest", async (request: FastifyRequest, reply: FastifyReply) => {
    const body = roomActionInput(request);
    const avatarRaw = typeof body.avatarId === "string" ? body.avatarId : "";
    const avatarDataUrlRaw =
      typeof body.avatarDataUrl === "string" ? body.avatarDataUrl : "";
    const inviteCode = typeof body.inviteCode === "string" ? body.inviteCode.trim() : "";
    const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";

    if (!inviteCode) {
      reply.status(400).send({ error: "Invite code is required." });
      return;
    }

    const resolvedRoom = await resolveLobbyByInviteInput({
      inviteCode,
      roomId: roomId || undefined,
    });
    if (!resolvedRoom.ok) {
      reply.status(400).send({ error: resolvedRoom.error });
      return;
    }

    const room = resolvedRoom.value;
    if (room.memberships.length >= ROOM_MAX_PLAYERS) {
      reply.status(400).send({ error: "Room is full." });
      return;
    }

    const guestNickname = await generateGuestNickname(room.id);
    const avatarResult = resolveAvatarValue({
      avatarIdRaw: avatarRaw,
      avatarDataUrlRaw,
      fallbackSeed: guestNickname,
    });
    if (!avatarResult.ok) {
      reply.status(400).send({ error: avatarResult.error });
      return;
    }
    const avatarId = avatarResult.value;
    const created = await prisma.user.create({
      data: {
        email: null,
        emailVerified: false,
        passwordHash: null,
        nickname: guestNickname,
        avatarId,
        isGuest: true,
      },
    });

    const tokenData = signUserToken({
      userId: created.id,
      login: created.nickname,
      isGuest: true,
      isSessionCookie: true,
    });
    setAuthCookie(reply, tokenData.token, null, true);

    const session: AuthSessionResponse = {
      token: "",
      expiresAt: null,
      user: serializeUser(created),
    };
    reply.send({ session });
  });

  app.post("/api/auth/logout", async (request: AuthRequest, reply: FastifyReply) => {
    const user = await resolveAuthUser(request);
    if (user) {
      await cleanupUserOnLogout(user.id);
    }
    clearAuthCookie(reply);
    reply.send({ ok: true });
  });

  app.get(
    "/api/multiplayer/state",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      return userSyncPayload(request.authUser!.id);
    }
  );

  app.get(
    "/api/multiplayer/search",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const queryText =
        typeof request.query === "object" && request.query !== null
          ? String(
              (request.query as Record<string, unknown>).q ??
                (request.query as Record<string, unknown>).query ??
                ""
            )
          : "";
      const query = queryText.trim().toLowerCase();

      const onlineIds = Array.from(onlineSockets.entries())
        .filter(([, sockets]) => sockets.size > 0)
        .map(([userId]) => userId)
        .filter((id) => id !== request.authUser!.id);

      if (onlineIds.length === 0) {
        return { players: [] };
      }

      const users = await prisma.user.findMany({
        where: {
          id: { in: onlineIds },
          isGuest: false,
        },
        select: {
          id: true,
          login: true,
          nickname: true,
          avatarId: true,
          isGuest: true,
        },
      });

      const players = users
        .filter((user) => {
          const login = resolveDisplayLogin(user.nickname);
          if (!query) return true;
          const combined = login.toLowerCase();
          return combined.includes(query);
        })
        .sort((left, right) =>
          resolveDisplayLogin(left.nickname).localeCompare(
            resolveDisplayLogin(right.nickname),
            "ru",
            { sensitivity: "base" }
          )
        )
        .slice(0, 40)
        .map((user) => ({
          userId: user.id,
          login: resolveDisplayLogin(user.nickname),
          nickname: resolveDisplayLogin(user.nickname),
          avatarId: sanitizeAvatarValue(user.avatarId),
          isGuest: user.isGuest,
          isOnline: true,
        }));

      return { players };
    }
  );

  app.post(
    "/api/multiplayer/rooms/create",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const user = request.authUser!;
      const existingRoom = await findRoomIdByUserId(user.id);
      if (existingRoom) {
        return fail<SnapshotRoom>("You are already in a room.");
      }

      const body = roomActionInput(request);
      const answerTimerSec = clampTimerSec(body.answerTimerSec, 15);
      const revealTimerSec = clampTimerSec(body.revealTimerSec, 6);
      const questionLimit = clampQuestionLimit(body.questionLimit, 20);
      const gameMode = normalizeGameMode(body.gameMode, "frame");
      const selectedAnimeIds = normalizeSelectedAnimeIds(
        body.selectedAnimeIds,
        gameMode
      );
      const quickFrameMode =
        gameMode === "frame" ? Boolean(body.quickFrameMode) : false;
      const quickFrameDurationMs =
        gameMode === "frame"
          ? clampQuickFrameDurationMs(body.quickFrameDurationMs)
          : QUICK_FRAME_DEFAULT_DURATION_MS;
      const withVideo = gameMode === "opening" ? Boolean(body.withVideo) : false;
      const videoSound =
        gameMode === "opening"
          ? typeof body.videoSound === "boolean"
            ? body.videoSound
            : true
          : true;
      const clipStartMode =
        gameMode === "opening"
          ? normalizeOpeningClipStartMode(body.clipStartMode, "from_start")
          : "from_start";
      const clipDurationSec =
        gameMode === "opening"
          ? clampOpeningClipDurationSec(body.clipDurationSec)
          : OPENING_CLIP_DURATION_DEFAULT_SEC;
      const characterShowImageFromStart =
        gameMode === "character" ? Boolean(body.characterShowImageFromStart) : false;
      const characterPositionLimit =
        gameMode === "character"
          ? normalizeCharacterPositionLimit(body.characterPositionLimit ?? null, 30)
          : 30;
      const inviteCode = await generateUniqueInviteCode();

      const now = new Date();
      const room = await prisma.room.create({
        data: {
          ownerId: user.id,
          status: RoomStatus.LOBBY,
          inviteCode,
          inviteVersion: 1,
          inviteExpiresAt: new Date(now.getTime() + INVITE_TTL_MS),
          answerTimerSec,
          revealTimerSec,
          roundCount: questionLimit,
          selectedAnimeIds: serializeRoomGameplaySettings({
            gameMode,
            selectedAnimeIds,
            quickFrameMode,
            quickFrameDurationMs,
            withVideo,
            videoSound,
            clipStartMode,
            clipDurationSec,
            characterShowImageFromStart,
            characterPositionLimit,
          }),
          memberships: {
            create: {
              userId: user.id,
              isOnline: isUserOnline(user.id),
              lastConnection: firstSocketId(user.id),
            },
          },
        },
        ...roomWithRelations,
      });

      joinUserSocketsToRoom(user.id, room.id);
      markRoomActivity(room.id, now.getTime());
      await emitRoomSync(room.id, [user.id]);
      return ok(roomSnapshot(room, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/regenerate-invite",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<SnapshotRoom>("Room id is required.");

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom>("Only owner can regenerate invite.");
      }
      if (room.status !== RoomStatus.LOBBY) {
        return fail<SnapshotRoom>("Invite can be regenerated only in lobby.");
      }

      const inviteCode = await generateUniqueInviteCode(room.id);
      const updated = await prisma.room.update({
        where: { id: room.id },
        data: {
          inviteCode,
          inviteVersion: room.inviteVersion + 1,
          inviteExpiresAt: new Date(Date.now() + INVITE_TTL_MS),
        },
        ...roomWithRelations,
      });

      markRoomActivity(updated.id);
      await emitRoomSync(updated.id);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/update-settings",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<SnapshotRoom>("Room id is required.");

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom>("Only owner can change room settings.");
      }
      if (room.status !== RoomStatus.LOBBY) {
        return fail<SnapshotRoom>("Settings can be changed only before game start.");
      }

      const roomSettings = parseRoomGameplaySettings(room.selectedAnimeIds);
      const answerTimerSec = clampTimerSec(body.answerTimerSec, room.answerTimerSec);
      const revealTimerSec = clampTimerSec(body.revealTimerSec, room.revealTimerSec);
      const questionLimit = clampQuestionLimit(body.questionLimit, room.roundCount);
      const gameMode = normalizeGameMode(body.gameMode, roomSettings.gameMode);
      const hasSelectedAnimeIds = Array.isArray(body.selectedAnimeIds);
      let selectedAnimeIds: string[];
      if (hasSelectedAnimeIds) {
        selectedAnimeIds = normalizeSelectedAnimeIds(
          body.selectedAnimeIds,
          gameMode,
          true
        );
      } else if (gameMode !== roomSettings.gameMode) {
        selectedAnimeIds = animeIdsByMode(gameMode).slice();
      } else {
        selectedAnimeIds = normalizeSelectedAnimeIds(
          roomSettings.selectedAnimeIds,
          gameMode,
          true
        );
      }
      const quickFrameMode =
        gameMode === "frame"
          ? typeof body.quickFrameMode === "boolean"
            ? body.quickFrameMode
            : roomSettings.quickFrameMode
          : false;
      const quickFrameDurationMs =
        gameMode === "frame"
          ? clampQuickFrameDurationMs(
              body.quickFrameDurationMs,
              roomSettings.quickFrameDurationMs
            )
          : QUICK_FRAME_DEFAULT_DURATION_MS;
      const withVideo =
        gameMode === "opening"
          ? typeof body.withVideo === "boolean"
            ? body.withVideo
            : roomSettings.withVideo
          : false;
      const videoSound =
        gameMode === "opening"
          ? typeof body.videoSound === "boolean"
            ? body.videoSound
            : roomSettings.videoSound
          : true;
      const clipStartMode =
        gameMode === "opening"
          ? normalizeOpeningClipStartMode(body.clipStartMode, roomSettings.clipStartMode)
          : "from_start";
      const clipDurationSec =
        gameMode === "opening"
          ? clampOpeningClipDurationSec(
              body.clipDurationSec,
              roomSettings.clipDurationSec
            )
          : OPENING_CLIP_DURATION_DEFAULT_SEC;
      const characterShowImageFromStart =
        gameMode === "character"
          ? typeof body.characterShowImageFromStart === "boolean"
            ? body.characterShowImageFromStart
            : roomSettings.characterShowImageFromStart
          : false;
      const characterPositionLimit =
        gameMode === "character"
          ? normalizeCharacterPositionLimit(
              body.characterPositionLimit ?? null,
              roomSettings.characterPositionLimit
            )
          : roomSettings.characterPositionLimit;

      const updated = await prisma.room.update({
        where: { id: room.id },
        data: {
          answerTimerSec,
          revealTimerSec,
          roundCount: questionLimit,
          selectedAnimeIds: serializeRoomGameplaySettings({
            gameMode,
            selectedAnimeIds,
            quickFrameMode,
            quickFrameDurationMs,
            withVideo,
            videoSound,
            clipStartMode,
            clipDurationSec,
            characterShowImageFromStart,
            characterPositionLimit,
          }),
        },
        ...roomWithRelations,
      });

      markRoomActivity(updated.id);
      await emitRoomSync(updated.id);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/invite-player",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const targetUserId =
        typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
      if (!roomId || !targetUserId) {
        return fail<SnapshotRoom>("Room id and target user id are required.");
      }

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom>("Only owner can invite players.");
      }
      if (room.status !== RoomStatus.LOBBY) {
        return fail<SnapshotRoom>("Invites are available only in lobby.");
      }
      if (room.memberships.some((member) => member.userId === targetUserId)) {
        return fail<SnapshotRoom>("Player is already in room.");
      }
      if (room.memberships.length >= ROOM_MAX_PLAYERS) {
        return fail<SnapshotRoom>("Room is full.");
      }
      const targetUser = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { isGuest: true },
      });
      if (!targetUser || targetUser.isGuest) {
        return fail<SnapshotRoom>("Only registered users can be invited by search.");
      }
      if (!isUserOnline(targetUserId)) {
        return fail<SnapshotRoom>("Target user is offline.");
      }

      await prisma.roomDirectInvite.upsert({
        where: {
          roomId_userId: {
            roomId,
            userId: targetUserId,
          },
        },
        update: {},
        create: {
          roomId,
          userId: targetUserId,
        },
      });

      const updated = await findRoomById(roomId);
      if (!updated) return fail<SnapshotRoom>("Room not found.");
      markRoomActivity(roomId);
      await emitRoomSync(roomId, [targetUserId]);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/join-invite",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const user = request.authUser!;
      const currentRoomId = await findRoomIdByUserId(user.id);
      if (currentRoomId) {
        return fail<SnapshotRoom>("Leave your current room first.");
      }

      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const inviteCode =
        typeof body.inviteCode === "string" ? body.inviteCode.trim() : "";

      if (!inviteCode) {
        return fail<SnapshotRoom>("Invite code is required.");
      }

      const resolvedRoom = await resolveLobbyByInviteInput({
        inviteCode,
        roomId: roomId || undefined,
      });
      if (!resolvedRoom.ok) {
        return fail<SnapshotRoom>(resolvedRoom.error);
      }

      const room = resolvedRoom.value;
      if (room.memberships.length >= ROOM_MAX_PLAYERS) {
        return fail<SnapshotRoom>("Room is full.");
      }

      const kicked = room.kicks.find((item) => item.userId === user.id);
      if (kicked && kicked.inviteVersion >= room.inviteVersion) {
        return fail<SnapshotRoom>(
          "You were kicked from this lobby. Ask for a new link or direct invite."
        );
      }

      await prisma.roomMember.create({
        data: {
          roomId: room.id,
          userId: user.id,
          isOnline: isUserOnline(user.id),
          lastConnection: firstSocketId(user.id),
        },
      });
      await prisma.roomDirectInvite.deleteMany({
        where: {
          roomId: room.id,
          userId: user.id,
        },
      });

      joinUserSocketsToRoom(user.id, room.id);

      const updated = await findRoomById(room.id);
      if (!updated) return fail<SnapshotRoom>("Room not found.");
      refreshRuntimeFromRoom(updated);
      markRoomActivity(room.id);
      await emitRoomSync(room.id, [user.id]);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/join-direct",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const user = request.authUser!;
      const currentRoomId = await findRoomIdByUserId(user.id);
      if (currentRoomId) {
        return fail<SnapshotRoom>("Leave your current room first.");
      }

      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<SnapshotRoom>("Room id is required.");

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.status !== RoomStatus.LOBBY) {
        return fail<SnapshotRoom>("Game already started.");
      }
      if (!room.directInvites.some((invite) => invite.userId === user.id)) {
        return fail<SnapshotRoom>("No direct invite for this room.");
      }
      if (room.memberships.length >= ROOM_MAX_PLAYERS) {
        return fail<SnapshotRoom>("Room is full.");
      }

      await prisma.roomMember.create({
        data: {
          roomId: room.id,
          userId: user.id,
          isOnline: isUserOnline(user.id),
          lastConnection: firstSocketId(user.id),
        },
      });
      await prisma.roomDirectInvite.deleteMany({
        where: {
          roomId: room.id,
          userId: user.id,
        },
      });

      joinUserSocketsToRoom(user.id, room.id);
      const updated = await findRoomById(room.id);
      if (!updated) return fail<SnapshotRoom>("Room not found.");

      refreshRuntimeFromRoom(updated);
      markRoomActivity(room.id);
      await emitRoomSync(room.id, [user.id]);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/leave",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<SnapshotRoom | null>("Room id is required.");

      const removed = await removeMemberFromRoom({
        roomId,
        userId: request.authUser!.id,
        reason: "leave",
      });
      if (!removed.ok) return removed;

      leaveUserSocketsFromRoom(request.authUser!.id, roomId);
      await emitRoomSync(roomId, [request.authUser!.id]);

      if (removed.value.deleted || !removed.value.room) {
        return ok(null);
      }
      return ok(roomSnapshot(removed.value.room, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/leave-current",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      return leaveCurrentLobbyForUser(request.authUser!.id);
    }
  );

  app.post(
    "/api/multiplayer/rooms/delete",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<null>("Room id is required.");

      const room = await findRoomById(roomId);
      if (!room) return fail<null>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<null>("Only owner can delete room.");
      }

      await deleteRoomWithCleanup(room);
      return ok(null);
    }
  );

  app.post(
    "/api/multiplayer/rooms/kick",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const targetUserId =
        typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
      if (!roomId || !targetUserId) {
        return fail<SnapshotRoom | null>("Room id and target user id are required.");
      }

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom | null>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom | null>("Only owner can kick players.");
      }
      if (targetUserId === request.authUser!.id) {
        return fail<SnapshotRoom | null>("Owner cannot kick themselves.");
      }
      if (!room.memberships.some((member) => member.userId === targetUserId)) {
        return fail<SnapshotRoom | null>("Player is not in room.");
      }

      const removed = await removeMemberFromRoom({
        roomId,
        userId: targetUserId,
        reason: "kick",
      });
      if (!removed.ok) return removed;

      leaveUserSocketsFromRoom(targetUserId, roomId);
      await emitRoomSync(roomId, [targetUserId]);

      if (!removed.value.room || removed.value.deleted) {
        return ok(null);
      }
      return ok(roomSnapshot(removed.value.room, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/transfer-owner",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const targetUserId =
        typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
      if (!roomId || !targetUserId) {
        return fail<SnapshotRoom>("Room id and target user id are required.");
      }

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom>("Only owner can transfer ownership.");
      }
      if (!room.memberships.some((member) => member.userId === targetUserId)) {
        return fail<SnapshotRoom>("Target player is not in room.");
      }

      const updated = await prisma.room.update({
        where: { id: room.id },
        data: {
          ownerId: targetUserId,
          pausedByOwnerDisconnect: false,
          pauseUntil: null,
        },
        ...roomWithRelations,
      });

      const runtime = runtimeGames.get(room.id);
      if (runtime) {
        runtime.ownerUserId = targetUserId;
        runtime.isPaused = false;
        runtime.pauseUntilAt = null;
        runtime.pausedRemainingAnswerMs = null;
        runtime.pausedRemainingRevealMs = null;
      }

      clearLobbyResetRequest(room.id);
      markRoomActivity(room.id);
      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/start",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<SnapshotRoom>("Room id is required.");

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom>("Only owner can start game.");
      }
      if (room.status !== RoomStatus.LOBBY) {
        return fail<SnapshotRoom>("Game already started.");
      }
      if (room.memberships.length === 0) {
        return fail<SnapshotRoom>("Room has no players.");
      }

      const roomSettings = parseRoomGameplaySettings(room.selectedAnimeIds);
      const questionIndices = questionIndicesForRoom(room, roomSettings);
      if (questionIndices.length === 0) {
        return fail<SnapshotRoom>("No questions for selected anime filters.");
      }

      const rounds = createRoomRounds(room, questionIndices, roomSettings);
      if (rounds.length === 0) {
        return fail<SnapshotRoom>("Failed to generate rounds.");
      }
      const quickFrameMode =
        roomSettings.gameMode === "frame" && roomSettings.quickFrameMode;
      const quickFrameDurationMs =
        roomSettings.gameMode === "frame"
          ? roomSettings.quickFrameDurationMs
          : QUICK_FRAME_DEFAULT_DURATION_MS;

      const now = Date.now();
      await prisma.roomMember.updateMany({
        where: { roomId: room.id },
        data: {
          score: 0,
          answered: 0,
          correct: 0,
          totalAnswerMs: 0,
        },
      });
      await prisma.gameAnswer.deleteMany({
        where: {
          roomId: room.id,
        },
      });

      await prisma.room.update({
        where: { id: room.id },
        data: {
          status: RoomStatus.PLAYING,
          gameStartedAt: new Date(now),
          pausedByOwnerDisconnect: false,
          pauseUntil: null,
        },
      });

      const runtime: RuntimeGame = {
        roomId: room.id,
        ownerUserId: room.ownerId,
        playerIds: room.memberships.map((member) => member.userId),
        answerTimerSec: room.answerTimerSec,
        revealTimerSec: room.revealTimerSec,
        gameMode: roomSettings.gameMode,
        quickFrameMode,
        quickFrameDurationMs,
        frameSyncTimeoutAt: null,
        frameShowAt: null,
        frameHideAt: null,
        frameLoadedUserIds: new Set<string>(),
        openingSyncTimeoutAt: null,
        openingLoadedUserIds: new Set<string>(),
        firstCorrectByUser: Object.fromEntries(
          room.memberships.map((member) => [member.userId, 0])
        ),
        streakByUser: Object.fromEntries(
          room.memberships.map((member) => [member.userId, 0])
        ),
        seed: makeSeed(),
        rounds,
        currentRound: 0,
        phase: "answering",
        roundStartedAt: now,
        answerDeadlineAt: null,
        revealUntilAt: null,
        responses: {},
        revealResponses: {},
        roundResultsSavingRound: null,
        finishedAt: null,
        isPaused: false,
        pauseUntilAt: null,
        pausedRemainingAnswerMs: null,
        pausedRemainingRevealMs: null,
      };
      initRuntimeRoundSyncWindow(runtime, now);
      runtimeGames.set(room.id, runtime);
      clearLobbyResetRequest(room.id);
      markRoomActivity(room.id, now);

      const updated = await findRoomById(room.id);
      if (!updated) return fail<SnapshotRoom>("Room not found.");

      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/answer",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      const animeId = typeof body.animeId === "string" ? body.animeId.trim() : "";
      if (!roomId || !animeId) {
        return fail<SnapshotRoom>("Room id and answer are required.");
      }

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (!room.memberships.some((member) => member.userId === request.authUser!.id)) {
        return fail<SnapshotRoom>("You are not in this room.");
      }
      if (room.status !== RoomStatus.PLAYING) {
        return fail<SnapshotRoom>("Game is not running.");
      }

      const runtime = runtimeGames.get(room.id);
      if (!runtime) return fail<SnapshotRoom>("Runtime state is missing.");
      if (runtime.phase !== "answering") {
        return fail<SnapshotRoom>("Answers are closed for this round.");
      }
      if (runtime.isPaused) {
        return fail<SnapshotRoom>("Game is paused while waiting for owner reconnect.");
      }

      const round = runtime.rounds[runtime.currentRound];
      if (!round) {
        return fail<SnapshotRoom>("Round not found.");
      }

      const now = Date.now();
      if (
        runtime.gameMode === "frame" &&
        runtime.quickFrameMode &&
        (runtime.frameShowAt === null || now < runtime.frameShowAt)
      ) {
        return fail<SnapshotRoom>("Frame is not visible yet.");
      }
      if (
        runtime.gameMode === "opening" &&
        (round.mediaStartAt === null || now < round.mediaStartAt)
      ) {
        return fail<SnapshotRoom>("Frame is not visible yet.");
      }
      if (runtime.responses[request.authUser!.id]) {
        return fail<SnapshotRoom>("Answer already submitted.");
      }
      if (!round.optionAnimeIds.includes(animeId)) {
        return fail<SnapshotRoom>("Invalid answer option.");
      }

      const elapsedMs = Math.max(0, Math.round(now - runtime.roundStartedAt));
      const isCorrect = animeId === round.correctAnimeId;

      runtime.responses[request.authUser!.id] = {
        animeId,
        answeredAt: now,
        elapsedMs,
        isCorrect,
      };

      markRoomActivity(room.id, now);
      await applyRuntimeProgress(room.id, runtime, now);
      const updated = await findRoomById(room.id);
      if (!updated) return fail<SnapshotRoom>("Room not found.");

      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  app.post(
    "/api/multiplayer/rooms/reset-finished",
    { preHandler: requireAuth },
    async (request: AuthRequest) => {
      const body = roomActionInput(request);
      const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
      if (!roomId) return fail<SnapshotRoom>("Room id is required.");

      const room = await findRoomById(roomId);
      if (!room) return fail<SnapshotRoom>("Room not found.");
      if (room.status !== RoomStatus.FINISHED) {
        return fail<SnapshotRoom>("Room is not finished.");
      }
      const requesterId = request.authUser!.id;
      if (!room.memberships.some((member) => member.userId === requesterId)) {
        return fail<SnapshotRoom>("You are not in this room.");
      }

      if (room.ownerId !== requesterId) {
        const existingRequest = lobbyResetRequests.get(room.id);
        if (!existingRequest) {
          lobbyResetRequests.set(room.id, {
            requestedByUserId: requesterId,
            requestedAt: Date.now(),
          });
          await emitRoomSync(room.id);
        }
        markRoomActivity(room.id);
        const updatedRoom = await findRoomById(room.id);
        if (!updatedRoom) return fail<SnapshotRoom>("Room not found.");
        return ok(roomSnapshot(updatedRoom, requesterId));
      }

      runtimeGames.delete(room.id);
      clearLobbyResetRequest(room.id);

      await prisma.roomMember.updateMany({
        where: { roomId: room.id },
        data: {
          score: 0,
          answered: 0,
          correct: 0,
          totalAnswerMs: 0,
        },
      });
      const updated = await prisma.room.update({
        where: { id: room.id },
        data: {
          status: RoomStatus.LOBBY,
          pausedByOwnerDisconnect: false,
          pauseUntil: null,
          gameStartedAt: null,
        },
        ...roomWithRelations,
      });

      markRoomActivity(room.id);
      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated, request.authUser!.id));
    }
  );

  // Адаптивный tick: 500 мс пока есть активные runtime,
  // 2.5 с в idle (только presence-sweep и housekeeping).
  let currentTickInterval = 500;
  let tick: NodeJS.Timeout;
  const scheduleTick = (intervalMs: number) => {
    if (tick) clearInterval(tick);
    currentTickInterval = intervalMs;
    tick = setInterval(() => {
      void tickRoomRuntimes()
        .catch((error) => {
          app.log.error(error);
        })
        .finally(() => {
          const targetMs = runtimeGames.size > 0 ? 500 : 2500;
          if (targetMs !== currentTickInterval) {
            scheduleTick(targetMs);
          }
        });
    }, intervalMs);
  };
  scheduleTick(500);

  app.addHook("onClose", async () => {
    clearInterval(tick);
    await prisma.$disconnect();
    io.close();
  });

  await app.listen({
    port: SERVER_PORT,
    host: "127.0.0.1",
  });

  app.log.info(`Server started on http://127.0.0.1:${SERVER_PORT}`);
}

void bootstrap().catch(async (error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});





