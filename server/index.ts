import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { Prisma, RoomStatus, type User } from "@prisma/client";
import { Server as SocketIOServer, type Socket } from "socket.io";
import {
  authRules,
  hashPassword,
  normalizeLogin,
  parseCookieToken,
  signUserToken,
  validateLogin,
  validatePassword,
  verifyPassword,
  verifyToken,
} from "./auth";
import {
  COOKIE_NAME,
  INVITE_TTL_MS,
  JWT_EXPIRES_USER_SEC,
  LOGIN_RATE_LIMIT_MAX,
  LOGIN_RATE_LIMIT_WINDOW_SEC,
  OWNER_RECONNECT_GRACE_SEC,
  ROOM_MAX_PLAYERS,
  SERVER_PORT,
} from "./config";
import { prisma } from "./db";
import { loadDataset, type Dataset } from "./dataset";
import { AVATAR_IDS, isAvatarId, pickAvatarFromSeed, type AvatarId } from "../src/lib/avatars.ts";
import { createSeededRandomIndex, makeDeck, makeSeed, pickOptions } from "../src/lib/game.ts";

type PublicUser = {
  id: string;
  login: string | null;
  nickname: string;
  avatarId: AvatarId;
  isGuest: boolean;
};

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
  correctAnimeId: string;
  optionAnimeIds: string[];
};

type RuntimeGame = {
  roomId: string;
  ownerUserId: string;
  playerIds: string[];
  answerTimerSec: number;
  revealTimerSec: number;
  seed: number;
  rounds: RuntimeRound[];
  currentRound: number;
  phase: "answering" | "reveal" | "finished";
  roundStartedAt: number;
  answerDeadlineAt: number | null;
  revealUntilAt: number | null;
  responses: Record<string, RuntimeAnswer>;
  revealResponses: Record<string, RuntimeAnswer>;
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
  totalAnswerMs: number;
};

type SnapshotRoom = {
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
  players: SnapshotPlayer[];
  settings: {
    answerTimerSec: number;
    revealTimerSec: number;
    questionLimit: number;
    maxPlayers: number;
    selectedAnimeIds: string[];
  };
  game: {
    seed: number;
    rounds: RuntimeRound[];
    currentRound: number;
    phase: "answering" | "reveal" | "finished";
    roundStartedAt: number;
    answerDeadlineAt: number | null;
    revealUntilAt: number | null;
    responses: Record<string, RuntimeAnswer>;
    revealResponses: Record<string, RuntimeAnswer>;
    finishedAt: number | null;
    isPaused: boolean;
    pauseUntilAt: number | null;
  } | null;
};

type UserSyncPayload = {
  myRoom: SnapshotRoom | null;
  invitedRooms: SnapshotRoom[];
};

type AuthRequest = FastifyRequest & {
  authUser?: PublicUser;
};

type SocketData = {
  userId: string;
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

const runtimeGames = new Map<string, RuntimeGame>();
const onlineSockets = new Map<string, Set<string>>();

let io: SocketIOServer<never, never, never, SocketData>;
let dataset: Dataset;
let datasetAnimeSet = new Set<string>();
let datasetAnimeIds: string[] = [];

let tickLocked = false;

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

function resolveDisplayLogin(login: string | null, nickname: string): string {
  const normalizedLogin = login?.trim() ?? "";
  if (normalizedLogin.length > 0) return normalizedLogin;
  const normalizedNickname = nickname.trim();
  if (normalizedNickname.length > 0) return normalizedNickname;
  return "user";
}

function serializeUser(user: User): PublicUser {
  const displayLogin = resolveDisplayLogin(user.login, user.nickname);
  return {
    id: user.id,
    login: displayLogin,
    nickname: displayLogin,
    avatarId: isAvatarId(user.avatarId) ? user.avatarId : AVATAR_IDS[0],
    isGuest: user.isGuest,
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

function normalizeSelectedAnimeIds(value: unknown, allowEmpty = false): string[] {
  if (!Array.isArray(value)) {
    return datasetAnimeIds.slice();
  }

  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || !datasetAnimeSet.has(id)) continue;
    seen.add(id);
  }
  if (seen.size === 0) {
    if (allowEmpty) {
      return [];
    }
    return datasetAnimeIds.slice();
  }
  return Array.from(seen);
}

function parseRoomAnimeIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return normalizeSelectedAnimeIds(parsed, true);
  } catch {
    return datasetAnimeIds.slice();
  }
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

async function generateGuestLogin(roomId: string): Promise<string> {
  const roomSeed = roomId.slice(-4).toLowerCase();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const suffix = Math.random().toString(36).slice(2, 8).toLowerCase();
    const candidate = normalizeLogin(`guest_${roomSeed}_${suffix}`).slice(0, 20);
    const exists = await prisma.user.findUnique({
      where: { login: candidate },
      select: { id: true },
    });
    if (!exists) {
      return candidate;
    }
  }

  throw new Error("Failed to generate unique guest login.");
}

function statusToClient(status: RoomStatus): "lobby" | "playing" | "finished" {
  if (status === RoomStatus.LOBBY) return "lobby";
  if (status === RoomStatus.PLAYING) return "playing";
  return "finished";
}

function roomSnapshot(room: RoomWithRelations): SnapshotRoom {
  const runtime = runtimeGames.get(room.id) ?? null;
  const kickedByInviteVersion: Record<string, number> = {};
  for (const kicked of room.kicks) {
    kickedByInviteVersion[kicked.userId] = kicked.inviteVersion;
  }

  const game =
    runtime === null
      ? null
      : {
          seed: runtime.seed,
          rounds: runtime.rounds,
          currentRound: runtime.currentRound,
          phase: runtime.phase,
          roundStartedAt: runtime.roundStartedAt,
          answerDeadlineAt: runtime.answerDeadlineAt,
          revealUntilAt: runtime.revealUntilAt,
          responses: runtime.responses,
          revealResponses: runtime.revealResponses,
          finishedAt: runtime.finishedAt,
          isPaused: runtime.isPaused,
          pauseUntilAt: runtime.pauseUntilAt,
        };

  return {
    id: room.id,
    ownerUserId: room.ownerId,
    createdAt: room.createdAt.getTime(),
    updatedAt: room.updatedAt.getTime(),
    status: statusToClient(room.status),
    invite: {
      code: room.inviteCode,
      version: room.inviteVersion,
      expiresAt: room.inviteExpiresAt.getTime(),
    },
    kickedByInviteVersion,
    directInvites: room.directInvites.map((item) => item.userId),
    players: room.memberships.map((member) => {
      const displayLogin = resolveDisplayLogin(member.user.login, member.user.nickname);
      return {
        userId: member.userId,
        login: displayLogin,
        nickname: displayLogin,
        avatarId: member.user.avatarId,
        joinedAt: member.joinedAt.getTime(),
        isOnline: member.isOnline,
        score: member.score,
        answered: member.answered,
        correct: member.correct,
        totalAnswerMs: member.totalAnswerMs,
      };
    }),
    settings: {
      answerTimerSec: room.answerTimerSec,
      revealTimerSec: room.revealTimerSec,
      questionLimit: room.roundCount,
      maxPlayers: ROOM_MAX_PLAYERS,
      selectedAnimeIds: parseRoomAnimeIds(room.selectedAnimeIds),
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

  runtime.ownerUserId = room.ownerId;
  runtime.playerIds = room.memberships.map((member) => member.userId);
  runtime.answerTimerSec = room.answerTimerSec;
  runtime.revealTimerSec = room.revealTimerSec;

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
}

async function invitedRoomsForUser(userId: string): Promise<SnapshotRoom[]> {
  const memberships = await prisma.roomMember.findMany({
    where: { userId },
    select: { roomId: true },
  });
  const memberRoomIds = new Set(memberships.map((item) => item.roomId));

  const invites = await prisma.roomDirectInvite.findMany({
    where: {
      userId,
      room: {
        status: RoomStatus.LOBBY,
      },
    },
    select: {
      roomId: true,
    },
  });

  const rooms: SnapshotRoom[] = [];
  for (const invite of invites) {
    if (memberRoomIds.has(invite.roomId)) continue;
    const room = await findRoomById(invite.roomId);
    if (!room) continue;
    rooms.push(roomSnapshot(room));
  }

  rooms.sort((left, right) => right.updatedAt - left.updatedAt);
  return rooms;
}

async function userSyncPayload(userId: string): Promise<UserSyncPayload> {
  const [room, invites] = await Promise.all([
    findRoomByUserId(userId),
    invitedRoomsForUser(userId),
  ]);

  return {
    myRoom: room ? roomSnapshot(room) : null,
    invitedRooms: invites,
  };
}

async function emitUserSync(userId: string): Promise<void> {
  const payload = await userSyncPayload(userId);
  io.to(userChannel(userId)).emit("multiplayer:sync", payload);
}

async function emitRoomSync(roomId: string, extraUserIds: string[] = []): Promise<void> {
  const room = await findRoomById(roomId);
  const targets = new Set(extraUserIds);

  if (!room) {
    for (const userId of targets) {
      await emitUserSync(userId);
    }
    io.to(roomChannel(roomId)).emit("multiplayer:deleted", { roomId });
    return;
  }

  const snapshot = roomSnapshot(room);
  io.to(roomChannel(room.id)).emit("multiplayer:room", snapshot);

  for (const member of room.memberships) {
    targets.add(member.userId);
  }
  for (const invite of room.directInvites) {
    targets.add(invite.userId);
  }

  for (const userId of targets) {
    await emitUserSync(userId);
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
  return parseRoomAnimeIds(room.selectedAnimeIds);
}

function questionIndicesForRoom(room: RoomWithRelations): number[] {
  const selectedSet = new Set(optionAnimeIdsForRoom(room));
  const indices: number[] = [];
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
  questionIndices: number[]
): RuntimeRound[] {
  if (questionIndices.length === 0) return [];

  const selectedAnimeIds = optionAnimeIdsForRoom(room);
  const roundCount = Math.min(room.roundCount, questionIndices.length);
  const seed = makeSeed();
  const deck = makeDeck(questionIndices.length, seed, {
    getKey: (deckIndex) => {
      const questionIndex = questionIndices[deckIndex];
      return dataset.questions[questionIndex]?.correctAnimeId ?? "";
    },
  });

  const rounds: RuntimeRound[] = [];
  let previousCorrectIndex: number | null = null;

  for (let position = 0; position < roundCount; position += 1) {
    const deckValue = deck[position];
    const questionIndex = questionIndices[deckValue];
    const question = dataset.questions[questionIndex];
    if (!question) continue;

    const randomIndex = createSeededRandomIndex((seed + position + 1) >>> 0);
    const options = pickOptions(question.correctAnimeId, selectedAnimeIds, {
      randomIndex,
      previousCorrectIndex,
    });
    previousCorrectIndex = options.indexOf(question.correctAnimeId);

    rounds.push({
      questionIndex,
      questionId: question.id,
      questionImage: question.image,
      correctAnimeId: question.correctAnimeId,
      optionAnimeIds: options,
    });
  }

  return rounds;
}

function moveRuntimeToReveal(runtime: RuntimeGame, now: number): void {
  runtime.phase = "reveal";
  runtime.revealResponses = { ...runtime.responses };
  runtime.answerDeadlineAt = null;
  runtime.revealUntilAt = now + runtime.revealTimerSec * 1000;
}

function moveRuntimeToNextRoundOrFinish(runtime: RuntimeGame, now: number): void {
  const nextRound = runtime.currentRound + 1;
  if (nextRound >= runtime.rounds.length) {
    runtime.phase = "finished";
    runtime.finishedAt = now;
    runtime.answerDeadlineAt = null;
    runtime.revealUntilAt = null;
    return;
  }

  runtime.currentRound = nextRound;
  runtime.phase = "answering";
  runtime.roundStartedAt = now;
  runtime.answerDeadlineAt = null;
  runtime.revealUntilAt = null;
  runtime.responses = {};
  runtime.revealResponses = {};
}

function activeAnsweredCount(runtime: RuntimeGame): number {
  const playerSet = new Set(runtime.playerIds);
  let answeredCount = 0;
  for (const userId of Object.keys(runtime.responses)) {
    if (playerSet.has(userId)) answeredCount += 1;
  }
  return answeredCount;
}

async function applyMissedRoundAnswers(
  roomId: string,
  runtime: RuntimeGame,
  now: number
): Promise<void> {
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

  const dbOps: Prisma.PrismaPromise<unknown>[] = [];
  for (const userId of missingUserIds) {
    dbOps.push(
      prisma.roomMember.updateMany({
        where: {
          roomId,
          userId,
        },
        data: {
          answered: { increment: 1 },
          totalAnswerMs: { increment: elapsedMs },
        },
      })
    );
    dbOps.push(
      prisma.gameAnswer.create({
        data: {
          roomId,
          userId,
          roundIndex: runtime.currentRound,
          questionId: round.questionId,
          selectedAnimeId: timeoutAnimeId,
          correctAnimeId: round.correctAnimeId,
          isCorrect: false,
          elapsedMs,
        },
      })
    );
  }
  if (dbOps.length > 0) {
    await prisma.$transaction(dbOps);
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
      const displayLogin = resolveDisplayLogin(member.user.login, member.user.nickname);
      return {
        userId: member.userId,
        login: displayLogin,
        nickname: displayLogin,
        avatarId: member.user.avatarId,
        score: member.score,
        answered: member.answered,
        correct: member.correct,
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
      moveRuntimeToReveal(runtime, now);
      return true;
    }

    if (answeredCount >= required && answeredCount < playerCount) {
      if (runtime.answerDeadlineAt === null) {
        runtime.answerDeadlineAt = now + runtime.answerTimerSec * 1000;
        return true;
      }
    }

    if (runtime.answerDeadlineAt !== null && now >= runtime.answerDeadlineAt) {
      await applyMissedRoundAnswers(roomId, runtime, now);
      moveRuntimeToReveal(runtime, now);
      return true;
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
      return true;
    }
  }

  return false;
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

  const runtime = runtimeGames.get(room.id);
  if (runtime) {
    delete runtime.responses[input.userId];
    delete runtime.revealResponses[input.userId];
  }

  let updatedRoom = await findRoomById(room.id);
  if (!updatedRoom) {
    runtimeGames.delete(room.id);
    await cleanupGuestUserIfUnused(input.userId);
    return ok({ room: null, deleted: true });
  }

  if (updatedRoom.memberships.length === 0) {
    await prisma.room.delete({
      where: { id: updatedRoom.id },
    });
    runtimeGames.delete(updatedRoom.id);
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

  await cleanupGuestUserIfUnused(input.userId);
  return ok({ room: updatedRoom, deleted: false });
}

async function tickRoomRuntimes(): Promise<void> {
  if (tickLocked) return;
  tickLocked = true;

  try {
    const now = Date.now();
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

      const changed = await applyRuntimeProgress(roomId, runtime, now);
      if (!changed) continue;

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

  if (room.status === RoomStatus.PLAYING) {
    if (room.ownerId === userId) {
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

    // During an active game non-owners stay in lobby when disconnected,
    // so they can reconnect and continue from the current round.
    await emitRoomSync(room.id, [userId]);
    return;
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
  dataset = await loadDataset();
  datasetAnimeIds = dataset.anime.map((item) => item.id);
  datasetAnimeSet = new Set(datasetAnimeIds);

  const app = Fastify({
    logger: true,
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
  });

  io = new SocketIOServer(app.server, {
    cors: {
      origin: true,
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
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.data.userId;
    addOnlineSocket(userId, socket.id);
    socket.join(userChannel(userId));

    void (async () => {
      await setMemberOnlineState(userId, true, socket.id);
      const room = await findRoomByUserId(userId);
      if (room) {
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
      void (async () => {
        removeOnlineSocket(userId, socket.id);
        if (isUserOnline(userId)) return;
        await setMemberOnlineState(userId, false, null);
        await cleanupUserRoomOnDisconnect(userId);
      })().catch((error) => {
        app.log.error(error);
      });
    });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/auth/rules", async () => ({
    authValidation: {
      ...authRules,
      avatars: AVATAR_IDS,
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

  const rateLimitConfig = {
    config: {
      rateLimit: {
        max: LOGIN_RATE_LIMIT_MAX,
        timeWindow: `${LOGIN_RATE_LIMIT_WINDOW_SEC} seconds`,
      },
    },
  };

  app.post(
    "/api/auth/register",
    rateLimitConfig,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const body = roomActionInput(request);
      const loginRaw = typeof body.login === "string" ? body.login : "";
      const password = typeof body.password === "string" ? body.password : "";
      const avatarRaw = typeof body.avatarId === "string" ? body.avatarId : "";

      const login = normalizeLogin(loginRaw);
      const loginError = validateLogin(login);
      if (loginError) {
        reply.status(400).send({ error: loginError });
        return;
      }

      const passwordError = validatePassword(password);
      if (passwordError) {
        reply.status(400).send({ error: passwordError });
        return;
      }

      const existing = await prisma.user.findUnique({
        where: { login },
        select: { id: true },
      });
      if (existing) {
        reply.status(409).send({ error: "User with this login already exists." });
        return;
      }

      const passwordHash = await hashPassword(password);
      const avatarId = isAvatarId(avatarRaw) ? avatarRaw : pickAvatarFromSeed(login);

      const created = await prisma.user.create({
        data: {
          login,
          passwordHash,
          nickname: login,
          avatarId,
          isGuest: false,
        },
      });

      const tokenData = signUserToken({
        userId: created.id,
        login: created.login,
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
      const loginRaw = typeof body.login === "string" ? body.login : "";
      const password = typeof body.password === "string" ? body.password : "";
      const login = normalizeLogin(loginRaw);

      const account = await prisma.user.findUnique({
        where: { login },
      });
      if (!account || account.isGuest || !account.passwordHash) {
        reply.status(401).send({ error: "Invalid login or password." });
        return;
      }

      const valid = await verifyPassword(password, account.passwordHash);
      if (!valid) {
        reply.status(401).send({ error: "Invalid login or password." });
        return;
      }

      const tokenData = signUserToken({
        userId: account.id,
        login: account.login,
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

    const guestLogin = await generateGuestLogin(room.id);
    const avatarId = isAvatarId(avatarRaw) ? avatarRaw : pickAvatarFromSeed(guestLogin);
    const created = await prisma.user.create({
      data: {
        login: guestLogin,
        passwordHash: null,
        nickname: guestLogin,
        avatarId,
        isGuest: true,
      },
    });

    const tokenData = signUserToken({
      userId: created.id,
      login: created.login,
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
          const login = resolveDisplayLogin(user.login, user.nickname);
          if (!query) return true;
          const combined = login.toLowerCase();
          return combined.includes(query);
        })
        .sort((left, right) =>
          resolveDisplayLogin(left.login, left.nickname).localeCompare(
            resolveDisplayLogin(right.login, right.nickname),
            "ru",
            { sensitivity: "base" }
          )
        )
        .slice(0, 40)
        .map((user) => ({
          userId: user.id,
          login: resolveDisplayLogin(user.login, user.nickname),
          nickname: resolveDisplayLogin(user.login, user.nickname),
          avatarId: user.avatarId,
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
      const selectedAnimeIds = normalizeSelectedAnimeIds(body.selectedAnimeIds);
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
          selectedAnimeIds: JSON.stringify(selectedAnimeIds),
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
      await emitRoomSync(room.id, [user.id]);
      return ok(roomSnapshot(room));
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

      await emitRoomSync(updated.id);
      return ok(roomSnapshot(updated));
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

      const answerTimerSec = clampTimerSec(body.answerTimerSec, room.answerTimerSec);
      const revealTimerSec = clampTimerSec(body.revealTimerSec, room.revealTimerSec);
      const questionLimit = clampQuestionLimit(body.questionLimit, room.roundCount);
      const selectedAnimeIds = normalizeSelectedAnimeIds(body.selectedAnimeIds, true);

      const updated = await prisma.room.update({
        where: { id: room.id },
        data: {
          answerTimerSec,
          revealTimerSec,
          roundCount: questionLimit,
          selectedAnimeIds: JSON.stringify(selectedAnimeIds),
        },
        ...roomWithRelations,
      });

      await emitRoomSync(updated.id);
      return ok(roomSnapshot(updated));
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
      await emitRoomSync(roomId, [targetUserId]);
      return ok(roomSnapshot(updated));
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
      await emitRoomSync(room.id, [user.id]);
      return ok(roomSnapshot(updated));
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
      await emitRoomSync(room.id, [user.id]);
      return ok(roomSnapshot(updated));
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
      return ok(roomSnapshot(removed.value.room));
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

      const memberIds = room.memberships.map((item) => item.userId);
      const invitedIds = room.directInvites.map((item) => item.userId);

      await prisma.room.delete({
        where: { id: roomId },
      });
      runtimeGames.delete(roomId);

      for (const memberId of memberIds) {
        leaveUserSocketsFromRoom(memberId, roomId);
        await cleanupGuestUserIfUnused(memberId);
      }
      await emitRoomSync(roomId, [...memberIds, ...invitedIds]);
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
      return ok(roomSnapshot(removed.value.room));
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

      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated));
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

      const questionIndices = questionIndicesForRoom(room);
      if (questionIndices.length === 0) {
        return fail<SnapshotRoom>("No questions for selected anime filters.");
      }

      const rounds = createRoomRounds(room, questionIndices);
      if (rounds.length === 0) {
        return fail<SnapshotRoom>("Failed to generate rounds.");
      }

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

      runtimeGames.set(room.id, {
        roomId: room.id,
        ownerUserId: room.ownerId,
        playerIds: room.memberships.map((member) => member.userId),
        answerTimerSec: room.answerTimerSec,
        revealTimerSec: room.revealTimerSec,
        seed: makeSeed(),
        rounds,
        currentRound: 0,
        phase: "answering",
        roundStartedAt: now,
        answerDeadlineAt: null,
        revealUntilAt: null,
        responses: {},
        revealResponses: {},
        finishedAt: null,
        isPaused: false,
        pauseUntilAt: null,
        pausedRemainingAnswerMs: null,
        pausedRemainingRevealMs: null,
      });

      const updated = await findRoomById(room.id);
      if (!updated) return fail<SnapshotRoom>("Room not found.");

      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated));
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
      if (runtime.responses[request.authUser!.id]) {
        return fail<SnapshotRoom>("Answer already submitted.");
      }

      const round = runtime.rounds[runtime.currentRound];
      if (!round) {
        return fail<SnapshotRoom>("Round not found.");
      }
      if (!round.optionAnimeIds.includes(animeId)) {
        return fail<SnapshotRoom>("Invalid answer option.");
      }

      const now = Date.now();
      const elapsedMs = Math.max(0, Math.round(now - runtime.roundStartedAt));
      const isCorrect = animeId === round.correctAnimeId;

      runtime.responses[request.authUser!.id] = {
        animeId,
        answeredAt: now,
        elapsedMs,
        isCorrect,
      };

      await prisma.roomMember.update({
        where: {
          roomId_userId: {
            roomId: room.id,
            userId: request.authUser!.id,
          },
        },
        data: {
          answered: { increment: 1 },
          correct: { increment: isCorrect ? 1 : 0 },
          score: { increment: isCorrect ? 1 : 0 },
          totalAnswerMs: { increment: elapsedMs },
        },
      });

      await prisma.gameAnswer.create({
        data: {
          roomId: room.id,
          userId: request.authUser!.id,
          roundIndex: runtime.currentRound,
          questionId: round.questionId,
          selectedAnimeId: animeId,
          correctAnimeId: round.correctAnimeId,
          isCorrect,
          elapsedMs,
        },
      });

      await applyRuntimeProgress(room.id, runtime, now);
      const updated = await findRoomById(room.id);
      if (!updated) return fail<SnapshotRoom>("Room not found.");

      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated));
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
      if (room.ownerId !== request.authUser!.id) {
        return fail<SnapshotRoom>("Only owner can reset room.");
      }
      if (room.status !== RoomStatus.FINISHED) {
        return fail<SnapshotRoom>("Room is not finished.");
      }

      runtimeGames.delete(room.id);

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

      await emitRoomSync(room.id);
      return ok(roomSnapshot(updated));
    }
  );

  const tick = setInterval(() => {
    void tickRoomRuntimes().catch((error) => {
      app.log.error(error);
    });
  }, 250);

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
