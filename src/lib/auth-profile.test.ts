import test from "node:test";
import assert from "node:assert/strict";
import { updateProfileAvatar } from "./auth";
import { localizeApiError } from "./i18n";

test("updateProfileAvatar posts payload and returns parsed user", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : null;

    return new Response(
      JSON.stringify({
        user: {
          id: "u_1",
          login: "",
          nickname: "demo-user",
          avatarId: "avatar-04",
          isGuest: false,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const user = await updateProfileAvatar({
      avatarId: "avatar-02",
      avatarDataUrl: "data:image/png;base64,AAAA",
    });

    assert.equal(capturedUrl, "/api/auth/profile/avatar");
    assert.deepEqual(capturedBody, {
      avatarId: "avatar-02",
      avatarDataUrl: "data:image/png;base64,AAAA",
    });
    assert.equal(user.id, "u_1");
    assert.equal(user.login, "demo-user");
    assert.equal(user.nickname, "demo-user");
    assert.equal(user.avatarId, "avatar-04");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("updateProfileAvatar maps API error message", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () => {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => updateProfileAvatar({ avatarId: "avatar-01" }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, localizeApiError("Unauthorized"));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
