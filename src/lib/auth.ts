import { AVATAR_IDS, isAvatarId, pickAvatarFromSeed, type AvatarId } from "./avatars";

export type AuthUser = {
  id: string;
  login: string | null;
  nickname: string;
  avatarId: AvatarId;
  isGuest: boolean;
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
  avatarId: AvatarId;
  isGuest: boolean;
  lastSeenAt: number;
};

const PASSWORD_MIN = 6;
const PASSWORD_MAX = 20;
const LOGIN_MIN = 3;
const LOGIN_MAX = 20;

type AuthSessionEnvelope = {
  session: {
    token?: string;
    expiresAt?: number | null;
    user: {
      id: string;
      login: string | null;
      nickname: string;
      avatarId: string;
      isGuest: boolean;
    };
  };
};

function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

async function parseError(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error.trim().length > 0) {
      return data.error;
    }
  } catch {
    // no-op
  }
  return `Request failed (${response.status})`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    throw new Error(await parseError(response));
  }
  return (await response.json()) as T;
}

function parseSession(envelope: AuthSessionEnvelope): AuthSession {
  const rawUser = envelope.session.user;
  const safeLogin =
    typeof rawUser.login === "string" && rawUser.login.trim().length > 0
      ? rawUser.login
      : rawUser.nickname;
  const safeNickname =
    typeof rawUser.nickname === "string" && rawUser.nickname.trim().length > 0
      ? rawUser.nickname
      : safeLogin;
  const avatarId = isAvatarId(rawUser.avatarId)
    ? rawUser.avatarId
    : pickAvatarFromSeed(safeLogin || rawUser.id);

  return {
    token: envelope.session.token ?? "",
    expiresAt:
      typeof envelope.session.expiresAt === "number" || envelope.session.expiresAt === null
        ? envelope.session.expiresAt
        : null,
    user: {
      id: rawUser.id,
      login: safeLogin || null,
      nickname: safeNickname,
      avatarId,
      isGuest: rawUser.isGuest,
    },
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

export async function registerAccount(input: {
  login: string;
  password: string;
  avatarId: string;
}): Promise<AuthSession> {
  const envelope = await requestJson<AuthSessionEnvelope>("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      login: normalizeLogin(input.login),
      password: input.password,
      avatarId: input.avatarId,
    }),
  });
  return parseSession(envelope);
}

export async function loginAccount(input: {
  login: string;
  password: string;
}): Promise<AuthSession> {
  const envelope = await requestJson<AuthSessionEnvelope>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      login: normalizeLogin(input.login),
      password: input.password,
    }),
  });
  return parseSession(envelope);
}

export async function createGuestSession(input: {
  avatarId: string;
  roomId?: string;
  inviteCode: string;
}): Promise<AuthSession> {
  const envelope = await requestJson<AuthSessionEnvelope>("/api/auth/guest", {
    method: "POST",
    body: JSON.stringify({
      avatarId: input.avatarId,
      roomId: input.roomId,
      inviteCode: input.inviteCode,
    }),
  });
  return parseSession(envelope);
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

export function suggestAvatarForLogin(login: string): AvatarId {
  return pickAvatarFromSeed(normalizeLogin(login));
}

export const authValidation = {
  passwordMin: PASSWORD_MIN,
  passwordMax: PASSWORD_MAX,
  loginMin: LOGIN_MIN,
  loginMax: LOGIN_MAX,
  avatars: AVATAR_IDS,
};
