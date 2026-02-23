type JwtHeader = {
  alg: "HS256";
  typ: "JWT";
};

export type JwtPayload = {
  sub: string;
  iat: number;
  exp: number;
  [key: string]: string | number | boolean | null;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const normalized = padded + "=".repeat((4 - (padded.length % 4)) % 4);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function timingSafeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

async function sign(data: string, secret: string): Promise<string> {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle) {
    throw new Error("Web Crypto API is not available");
  }

  const key = await cryptoObj.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await cryptoObj.subtle.sign(
    "HMAC",
    key,
    encoder.encode(data)
  );
  return toBase64Url(new Uint8Array(signature));
}

export async function createJwt(
  payload: JwtPayload,
  secret: string
): Promise<string> {
  const header: JwtHeader = { alg: "HS256", typ: "JWT" };
  const encodedHeader = toBase64Url(encoder.encode(JSON.stringify(header)));
  const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const base = `${encodedHeader}.${encodedPayload}`;
  const signature = await sign(base, secret);
  return `${base}.${signature}`;
}

export async function verifyJwt(
  token: string,
  secret: string
): Promise<JwtPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, signature] = parts;
  const expected = await sign(`${encodedHeader}.${encodedPayload}`, secret);
  if (!timingSafeEqual(expected, signature)) return null;

  try {
    const header = JSON.parse(decoder.decode(fromBase64Url(encodedHeader))) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const payload = JSON.parse(
      decoder.decode(fromBase64Url(encodedPayload))
    ) as JwtPayload;
    if (!payload || typeof payload !== "object") return null;
    if (typeof payload.exp !== "number" || Date.now() >= payload.exp) return null;
    if (typeof payload.sub !== "string") return null;
    return payload;
  } catch {
    return null;
  }
}
