import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { COOKIE_NAME, JWT_EXPIRES_USER_SEC, JWT_SECRET } from "./config";

export type AuthJwtPayload = {
  sub: string;
  guest: boolean;
  login: string | null;
};

const PASSWORD_MIN = 6;
const PASSWORD_MAX = 20;
const LOGIN_MIN = 3;
const LOGIN_MAX = 20;
const NICKNAME_MIN = 2;
const NICKNAME_MAX = 24;

export function validateLogin(login: string): string | null {
  const normalized = normalizeLogin(login);
  if (normalized.length < LOGIN_MIN || normalized.length > LOGIN_MAX) {
    return `Login length must be ${LOGIN_MIN}-${LOGIN_MAX}.`;
  }
  if (!/^[a-z0-9_]+$/i.test(normalized)) {
    return "Login supports only letters, numbers and _.";
  }
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return `Password length must be ${PASSWORD_MIN}-${PASSWORD_MAX}.`;
  }
  return null;
}

export function validateNickname(nickname: string): string | null {
  const trimmed = nickname.trim();
  if (trimmed.length < NICKNAME_MIN || trimmed.length > NICKNAME_MAX) {
    return `Nickname length must be ${NICKNAME_MIN}-${NICKNAME_MAX}.`;
  }
  return null;
}

export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

export function normalizeNickname(nickname: string, fallback: string): string {
  const trimmed = nickname.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signUserToken(input: {
  userId: string;
  login: string | null;
  isGuest: boolean;
  isSessionCookie?: boolean;
}): { token: string; expiresAt: number | null } {
  const payload: AuthJwtPayload = {
    sub: input.userId,
    guest: input.isGuest,
    login: input.login,
  };

  if (input.isSessionCookie) {
    const token = jwt.sign(payload, JWT_SECRET);
    return { token, expiresAt: null };
  }

  const token = jwt.sign(payload, JWT_SECRET, {
    expiresIn: JWT_EXPIRES_USER_SEC,
  });
  return {
    token,
    expiresAt: Date.now() + JWT_EXPIRES_USER_SEC * 1000,
  };
}

export function verifyToken(token: string): AuthJwtPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as AuthJwtPayload;
    if (!decoded || typeof decoded.sub !== "string") return null;
    return decoded;
  } catch {
    return null;
  }
}

export function parseCookieToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const chunks = cookieHeader.split(";").map((item) => item.trim());
  for (const chunk of chunks) {
    if (!chunk.startsWith(`${COOKIE_NAME}=`)) continue;
    const value = chunk.slice(COOKIE_NAME.length + 1).trim();
    return value || null;
  }
  return null;
}

export const authRules = {
  passwordMin: PASSWORD_MIN,
  passwordMax: PASSWORD_MAX,
  loginMin: LOGIN_MIN,
  loginMax: LOGIN_MAX,
  nicknameMin: NICKNAME_MIN,
  nicknameMax: NICKNAME_MAX,
};
