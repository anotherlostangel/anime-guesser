import {
  AVATAR_IDS,
  CUSTOM_AVATAR_MAX_BYTES,
  pickAvatarFromSeed,
  type AvatarId,
} from "./avatars";
import { i18n, interpolate, localizeApiError } from "./i18n";

export type AuthUser = {
  id: string;
  login: string | null;
  nickname: string;
  email: string | null;
  emailVerified: boolean;
  avatarId: string;
  isGuest: boolean;
  isAdmin: boolean;
};

export type AuthSession = {
  token: string;
  user: AuthUser;
  expiresAt: number | null;
};

export type KnownProfile = {
  userId: string;
  login: string | null;
  nickname: string;
  avatarId: string;
  isGuest: boolean;
  lastSeenAt: number;
};

const PASSWORD_MIN = 6;
const PASSWORD_MAX = 64;
const NICKNAME_MIN = 2;
const NICKNAME_MAX = 24;
const EMAIL_MAX = 254;

type AuthSessionEnvelope = {
  session: {
    token?: string;
    expiresAt?: number | null;
    user: {
      id: string;
      login: string | null;
      nickname: string;
      email?: string | null;
      emailVerified?: boolean;
      avatarId: string;
      isGuest: boolean;
      isAdmin?: boolean;
    };
  };
};

type AuthUserEnvelope = {
  user: {
    id: string;
    login: string | null;
    nickname: string;
    avatarId: string;
    isGuest: boolean;
  };
};

function normalizeNicknameSeed(value: string): string {
  return value.trim().toLowerCase();
}

async function parseError(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error.trim().length > 0) {
      return localizeApiError(data.error);
    }
  } catch {
    // no-op
  }
  return interpolate(i18n.errors.requestFailed, { status: response.status });
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "include",
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    throw new Error(
      localizeApiError(error instanceof Error ? error.message : String(error))
    );
  }

  if (!response.ok) {
    throw new Error(await parseError(response));
  }
  return (await response.json()) as T;
}

function parseUser(rawUser: {
  id: string;
  login: string | null;
  nickname: string;
  email?: string | null;
  emailVerified?: boolean;
  avatarId: string;
  isGuest: boolean;
  isAdmin?: boolean;
}): AuthUser {
  const safeLogin =
    typeof rawUser.login === "string" && rawUser.login.trim().length > 0
      ? rawUser.login
      : rawUser.nickname;
  const safeNickname =
    typeof rawUser.nickname === "string" && rawUser.nickname.trim().length > 0
      ? rawUser.nickname
      : safeLogin;
  const avatarId =
    typeof rawUser.avatarId === "string" && rawUser.avatarId.trim().length > 0
      ? rawUser.avatarId
      : pickAvatarFromSeed(safeLogin || rawUser.id);
  const email =
    typeof rawUser.email === "string" && rawUser.email.trim().length > 0
      ? rawUser.email
      : null;

  return {
    id: rawUser.id,
    login: safeLogin || null,
    nickname: safeNickname,
    email,
    emailVerified: Boolean(rawUser.emailVerified),
    avatarId,
    isGuest: rawUser.isGuest,
    isAdmin: Boolean(rawUser.isAdmin),
  };
}

function parseSession(envelope: AuthSessionEnvelope): AuthSession {
  return {
    token: envelope.session.token ?? "",
    expiresAt:
      typeof envelope.session.expiresAt === "number" || envelope.session.expiresAt === null
        ? envelope.session.expiresAt
        : null,
    user: parseUser(envelope.session.user),
  };
}

export async function restoreAuthSession(): Promise<AuthSession | null> {
  const response = await fetch("/api/auth/me", {
    credentials: "include",
  });

  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await parseError(response));
  }

  const envelope = (await response.json()) as AuthSessionEnvelope;
  return parseSession(envelope);
}

export type RegisterStartResult = {
  email: string;
  expiresInSec: number;
};

export async function startRegistration(input: {
  email: string;
  nickname: string;
  password: string;
  avatarId: string;
  avatarDataUrl?: string;
}): Promise<RegisterStartResult> {
  const data = await requestJson<{ email: string; expiresInSec: number }>(
    "/api/auth/register/start",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email.trim().toLowerCase(),
        nickname: input.nickname.trim(),
        password: input.password,
        avatarId: input.avatarId,
        avatarDataUrl: input.avatarDataUrl,
      }),
    }
  );
  return { email: data.email, expiresInSec: data.expiresInSec };
}

export async function resendRegistrationCode(input: {
  email: string;
}): Promise<{ expiresInSec: number }> {
  const data = await requestJson<{ ok: true; expiresInSec: number }>(
    "/api/auth/register/resend",
    {
      method: "POST",
      body: JSON.stringify({ email: input.email.trim().toLowerCase() }),
    }
  );
  return { expiresInSec: data.expiresInSec };
}

export async function verifyRegistration(input: {
  email: string;
  code: string;
}): Promise<AuthSession> {
  const envelope = await requestJson<AuthSessionEnvelope>(
    "/api/auth/register/verify",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email.trim().toLowerCase(),
        code: input.code.trim(),
      }),
    }
  );
  return parseSession(envelope);
}

export async function loginAccount(input: {
  identifier: string;
  password: string;
}): Promise<AuthSession> {
  const envelope = await requestJson<AuthSessionEnvelope>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      identifier: input.identifier.trim(),
      password: input.password,
    }),
  });
  return parseSession(envelope);
}

export async function createGuestSession(input: {
  avatarId: string;
  avatarDataUrl?: string;
  roomId?: string;
  inviteCode: string;
}): Promise<AuthSession> {
  const envelope = await requestJson<AuthSessionEnvelope>("/api/auth/guest", {
    method: "POST",
    body: JSON.stringify({
      avatarId: input.avatarId,
      avatarDataUrl: input.avatarDataUrl,
      roomId: input.roomId,
      inviteCode: input.inviteCode,
    }),
  });
  return parseSession(envelope);
}

export async function updateProfileAvatar(input: {
  avatarId: string;
  avatarDataUrl?: string;
}): Promise<AuthUser> {
  const envelope = await requestJson<AuthUserEnvelope>("/api/auth/profile/avatar", {
    method: "POST",
    body: JSON.stringify({
      avatarId: input.avatarId,
      avatarDataUrl: input.avatarDataUrl,
    }),
  });
  return parseUser(envelope.user);
}

export async function updateProfileNickname(input: {
  nickname: string;
}): Promise<AuthUser> {
  const envelope = await requestJson<AuthUserEnvelope>("/api/auth/profile/nickname", {
    method: "POST",
    body: JSON.stringify({ nickname: input.nickname.trim() }),
  });
  return parseUser(envelope.user);
}

export async function startPasswordChange(): Promise<{
  email: string;
  expiresInSec: number;
}> {
  return requestJson<{ ok: true; email: string; expiresInSec: number }>(
    "/api/auth/profile/password/start",
    { method: "POST", body: JSON.stringify({}) }
  );
}

export async function verifyPasswordChange(input: {
  code: string;
  newPassword: string;
}): Promise<void> {
  await requestJson<{ ok: true }>("/api/auth/profile/password/verify", {
    method: "POST",
    body: JSON.stringify({
      code: input.code.trim(),
      newPassword: input.newPassword,
    }),
  });
}

export type AdminTopPlayer = {
  userId: string;
  nickname: string;
  avatarId: string;
  isGuest: boolean;
  score: number;
  answered: number;
  correct: number;
  accuracyPercent: number;
};

export type AdminRecentGame = {
  id: string;
  roomId: string;
  finishedAt: number;
  roundsPlayed: number;
  gameMode: "frame" | "opening" | "character" | null;
  ownerNickname: string | null;
  ownerAvatarId: string | null;
  playerCount: number;
};

export type AdminActiveRoom = {
  id: string;
  ownerNickname: string;
  ownerAvatarId: string;
  status: "lobby" | "playing";
  gameMode: "frame" | "opening" | "character";
  playerCount: number;
  createdAt: number;
  updatedAt: number;
};

export type AdminDailyPoint = {
  date: string;
  answers: number;
  newUsers: number;
};

export type AdminStats = {
  serverNow: number;
  users: {
    total: number;
    verified: number;
    guests: number;
    online: number;
    newLast7d: number;
    newPrev7d: number;
  };
  games: {
    totalGames: number;
    totalGamesLast7d: number;
    totalAnswers: number;
    totalCorrect: number;
    accuracyPercent: number;
    byMode: {
      frame: number;
      opening: number;
      character: number;
      unknown: number;
    };
  };
  rooms: {
    lobby: number;
    playing: number;
    finished: number;
    activeRuntime: number;
    createdLast7d: number;
    createdPrev7d: number;
    active: AdminActiveRoom[];
  };
  topPlayers: AdminTopPlayer[];
  recentGames: AdminRecentGame[];
  dailyActivity: AdminDailyPoint[];
  sockets: { uniqueUsers: number; connections: number };
  system: {
    uptimeSec: number;
    nodeVersion: string;
    memoryRssBytes: number;
    loadAvg: number[];
    cpus: number;
  };
  storage: {
    dbBytes: number;
    dbWalBytes: number;
    dbShmBytes: number;
    framesBytes: number;
    openingsBytes: number;
    charactersBytes: number;
    diskFreeBytes: number;
    diskTotalBytes: number;
  };
  datasets: {
    frame: { anime: number; questions: number; etag: string | null };
    opening: { anime: number; questions: number };
    character: { anime: number; questions: number; etag: string | null };
  };
};

export async function loadAdminStats(): Promise<AdminStats> {
  return requestJson<AdminStats>("/api/admin/stats");
}

export function logoutSession(): void {
  void fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
  });
}

export function listKnownProfiles(): KnownProfile[] {
  return [];
}

export function listRegisteredLogins(): string[] {
  return [];
}

export function suggestAvatarForLogin(seed: string): AvatarId {
  return pickAvatarFromSeed(normalizeNicknameSeed(seed));
}

export const authValidation = {
  passwordMin: PASSWORD_MIN,
  passwordMax: PASSWORD_MAX,
  nicknameMin: NICKNAME_MIN,
  nicknameMax: NICKNAME_MAX,
  emailMax: EMAIL_MAX,
  avatars: AVATAR_IDS,
  customAvatarMaxBytes: CUSTOM_AVATAR_MAX_BYTES,
};
