import bcrypt from "bcryptjs";
import { createHash, randomInt } from "node:crypto";
import jwt from "jsonwebtoken";
import { COOKIE_NAME, JWT_EXPIRES_USER_SEC, JWT_SECRET } from "./config";

export type AuthJwtPayload = {
  sub: string;
  guest: boolean;
  // Поле сохранено для обратной совместимости с уже выданными токенами.
  // В новой регистрации сюда кладётся nickname.
  login: string | null;
};

const PASSWORD_MIN = 6;
const PASSWORD_MAX = 64;
const NICKNAME_MIN = 2;
const NICKNAME_MAX = 24;
const EMAIL_MAX = 254;
// Допустимые символы ника: буквы (рус/лат), цифры, _ . - и пробел.
const NICKNAME_RE = /^[\p{L}\p{N}_.\- ]+$/u;
// Простая проверка email (RFC 5322 покрыть полностью невозможно — этого
// достаточно для отсечения явного мусора).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validatePassword(password: string): string | null {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return `Длина пароля должна быть ${PASSWORD_MIN}–${PASSWORD_MAX} символов.`;
  }
  return null;
}

export function validateNickname(nickname: string): string | null {
  const trimmed = nickname.trim();
  if (trimmed.length < NICKNAME_MIN || trimmed.length > NICKNAME_MAX) {
    return `Длина никнейма должна быть ${NICKNAME_MIN}–${NICKNAME_MAX} символов.`;
  }
  if (!NICKNAME_RE.test(trimmed)) {
    return "Никнейм поддерживает буквы, цифры, ._- и пробел.";
  }
  return null;
}

export function validateEmail(email: string): string | null {
  const normalized = normalizeEmail(email);
  if (normalized.length === 0 || normalized.length > EMAIL_MAX) {
    return "Введите корректный email.";
  }
  if (!EMAIL_RE.test(normalized)) {
    return "Введите корректный email.";
  }
  return null;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizeNickname(nickname: string, fallback: string): string {
  const trimmed = nickname.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export function generateOtpCode(): string {
  // 6 цифр, ведущие нули сохраняются.
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashOtpCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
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
  nicknameMin: NICKNAME_MIN,
  nicknameMax: NICKNAME_MAX,
  emailMax: EMAIL_MAX,
};
