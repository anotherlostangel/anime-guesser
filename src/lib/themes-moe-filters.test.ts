import test from "node:test";
import assert from "node:assert/strict";
import { convertThemesMoeMalIds } from "../tierlist/lib/convertAnimethemesCsv";

function withMockThemes(
  payloadById: Record<number, unknown>,
  run: () => Promise<void>,
  mirrorsByTheme: Record<string, unknown> = {},
  onRequest?: (url: string) => void
): Promise<void> {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    onRequest?.(url);
    const mirrorsMatch = url.match(/^https:\/\/mock\.local\/themes\/(\d+)\/([^/]+)\/mirrors$/);
    if (mirrorsMatch) {
      const id = Number(mirrorsMatch[1]);
      const themeType = decodeURIComponent(mirrorsMatch[2] ?? "").trim().toUpperCase();
      const payload = mirrorsByTheme[`${id}:${themeType}`];
      if (payload !== undefined) {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    const match = url.match(/^https:\/\/mock\.local\/themes\/(\d+)$/);
    if (match) {
      const id = Number(match[1]);
      const payload = payloadById[id];
      if (payload !== undefined) {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    return new Response("Not found", { status: 404 });
  };

  return run().finally(() => {
    globalThis.fetch = originalFetch;
  });
}

test("convertThemesMoeMalIds keeps ncbd1080 when it is the only OP", async () => {
  await withMockThemes(
    {
      123: [
        {
          malID: 123,
          name: "Mock Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Only OP",
              mirror: {
                mirrorURL: "mock-anime-op1-ncbd1080.webm",
              },
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([123], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.equal(result.candidates.length, 1);
      assert.equal(result.reports.length, 1);
      assert.equal(result.reports[0]?.status, "ok");
      assert.equal(result.reports[0]?.openings, 1);
      assert.match(result.candidates[0]?.sourceUrl ?? "", /ncbd1080/i);
    }
  );
});

test("convertThemesMoeMalIds adds default and all unique mirrors per opening", async () => {
  await withMockThemes(
    {
      124: [
        {
          malID: 124,
          name: "Mirror Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Mirror OP",
              mirror: { mirrorURL: "mirror-anime-op1-default.webm" },
              mirrors: [
                { mirrorURL: "mirror-anime-op1-default.webm", priority: 1 },
                { mirrorURL: "mirror-anime-op1-alt-a.webm", priority: 2 },
                { mirrorURL: "mirror-anime-op1-alt-b.webm", priority: 3 },
              ],
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([124], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.equal(result.candidates.length, 3);
      assert.deepEqual(
        result.candidates.map((item) => item.sourceUrl),
        [
          "https://v.animethemes.moe/mirror-anime-op1-default.webm",
          "https://v.animethemes.moe/mirror-anime-op1-alt-a.webm",
          "https://v.animethemes.moe/mirror-anime-op1-alt-b.webm",
        ]
      );

      const decisions = result.reports[0]?.decisions ?? [];
      const added = decisions.filter((item) => item.action === "added");
      assert.deepEqual(
        added.map((item) => item.linkSource),
        ["default", "mirror #2", "mirror #3"]
      );
    }
  );
});

test("convertThemesMoeMalIds uses mirrors even when default is missing", async () => {
  await withMockThemes(
    {
      125: [
        {
          malID: 125,
          name: "Mirrors Only Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Mirrors Only OP",
              mirrors: [
                { mirrorURL: "mirrors-only-op1-a.webm", priority: 1 },
                { mirrorURL: "mirrors-only-op1-b.webm", priority: 2 },
              ],
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([125], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.equal(result.candidates.length, 2);
      assert.deepEqual(
        result.candidates.map((item) => item.sourceUrl),
        [
          "https://v.animethemes.moe/mirrors-only-op1-a.webm",
          "https://v.animethemes.moe/mirrors-only-op1-b.webm",
        ]
      );
    }
  );
});

test("hard duplicate filter applies to mirrors too", async () => {
  await withMockThemes(
    {
      126: [
        {
          malID: 126,
          name: "Hard Filter Anime",
          themes: [
            {
              themeType: "OP1 V2",
              themeName: "Filtered OP",
              mirror: { mirrorURL: "hard-filter-op1-default.webm" },
              mirrors: [{ mirrorURL: "hard-filter-op1-alt.webm", priority: 1 }],
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([126], {
        apiBase: "https://mock.local",
        mode: "op",
        removeThemesMoeDuplicates: true,
      });

      assert.equal(result.candidates.length, 0);
      assert.equal(result.reports[0]?.status, "no_openings");
      const decisions = result.reports[0]?.decisions ?? [];
      assert.equal(decisions.length, 2);
      assert.ok(decisions.every((item) => item.reason === "themes.moe duplicate filter"));
    }
  );
});

test("duplicate links from mirrors are deduplicated across different titles", async () => {
  await withMockThemes(
    {
      127: [
        {
          malID: 127,
          name: "First Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Shared Link",
              mirror: { mirrorURL: "shared-op-link.webm" },
            },
          ],
        },
      ],
      128: [
        {
          malID: 128,
          name: "Second Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Shared Link Again",
              mirrors: [{ mirrorURL: "shared-op-link.webm", priority: 1 }],
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([127, 128], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.equal(result.candidates.length, 1);
      const secondReport = result.reports.find((item) => item.animeTitle === "Second Anime");
      assert.ok(secondReport);
      assert.equal(secondReport?.status, "no_openings");
      assert.ok(
        (secondReport?.decisions ?? []).some(
          (item) => item.reason === "duplicate link (post-filter)"
        )
      );
    }
  );
});

test("convertThemesMoeMalIds keeps OP4 link when default points to OP6 (themes.moe 17074 case)", async () => {
  await withMockThemes(
    {
      17074: [
        {
          malID: 17074,
          name: "Monogatari Series: Second Season",
          themes: [
            {
              themeType: "OP4",
              themeName: "white lies",
              mirror: { mirrorURL: "MonogatariSS-OP6.webm" },
            },
            {
              themeType: "OP6",
              themeName: "Kogarashi Sentiment",
              mirror: { mirrorURL: "MonogatariSS-OP6.webm" },
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([17074], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.deepEqual(
        result.candidates.map((item) => item.sourceUrl),
        [
          "https://v.animethemes.moe/MonogatariSS-OP6.webm",
          "https://v.animethemes.moe/MonogatariSS-OP4-BD.webm",
        ]
      );

      const report = result.reports[0];
      assert.equal(report?.status, "ok");
      assert.ok(
        (report?.decisions ?? []).some(
          (item) =>
            item.themeType === "OP4" &&
            item.sourceUrl === "https://v.animethemes.moe/MonogatariSS-OP4-BD.webm" &&
            item.action === "added"
        )
      );
      assert.ok(
        (report?.decisions ?? []).some(
          (item) =>
            item.themeType === "OP6" &&
            item.sourceUrl === "https://v.animethemes.moe/MonogatariSS-OP6.webm" &&
            item.action === "skipped" &&
            item.reason === "duplicate link (post-filter)"
        )
      );
    },
    {
      "17074:OP4": {
        themeType: "OP4",
        mirrors: [
          { mirrorURL: "MonogatariSS-OP6.webm", priority: 0 },
          { mirrorURL: "MonogatariSS-OP4-BD.webm", priority: 0 },
        ],
      },
      "17074:OP6": {
        themeType: "OP6",
        mirrors: [{ mirrorURL: "MonogatariSS-OP6.webm", priority: 0 }],
      },
    }
  );
});

test("convertThemesMoeMalIds does not call mirrors endpoint when default links are unique", async () => {
  const requestedUrls: string[] = [];
  await withMockThemes(
    {
      131: [
        {
          malID: 131,
          name: "Unique Defaults Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Unique One",
              mirror: { mirrorURL: "unique-default-op1.webm" },
            },
            {
              themeType: "OP2",
              themeName: "Unique Two",
              mirror: { mirrorURL: "unique-default-op2.webm" },
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([131], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.deepEqual(
        result.candidates.map((item) => item.sourceUrl),
        [
          "https://v.animethemes.moe/unique-default-op1.webm",
          "https://v.animethemes.moe/unique-default-op2.webm",
        ]
      );
      assert.equal(
        requestedUrls.filter((url) => url.includes("/mirrors")).length,
        0
      );
    },
    {
      "131:OP1": {
        themeType: "OP1",
        mirrors: [{ mirrorURL: "unique-default-op1-alt.webm", priority: 0 }],
      },
      "131:OP2": {
        themeType: "OP2",
        mirrors: [{ mirrorURL: "unique-default-op2-alt.webm", priority: 0 }],
      },
    },
    (url) => {
      requestedUrls.push(url);
    }
  );
});

test("convertThemesMoeMalIds preserves default-only flow", async () => {
  await withMockThemes(
    {
      129: [
        {
          malID: 129,
          name: "Default Only",
          themes: [
            {
              themeType: "OP1",
              themeName: "Single",
              mirror: { mirrorURL: "default-only-op1.webm" },
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([129], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.equal(result.candidates.length, 1);
      assert.equal(result.reports[0]?.openings, 1);
    }
  );
});

test("convertThemesMoeMalIds keeps behavior for requested list with one id", async () => {
  await withMockThemes(
    {
      130: [
        {
          malID: 130,
          name: "Single ID Anime",
          themes: [
            {
              themeType: "OP1",
              themeName: "Only OP",
              mirror: { mirrorURL: "single-id-only-op.webm" },
            },
          ],
        },
      ],
    },
    async () => {
      const result = await convertThemesMoeMalIds([130], {
        apiBase: "https://mock.local",
        mode: "op",
      });

      assert.equal(result.candidates.length, 1);
      assert.equal(result.reports.length, 1);
      assert.equal(result.reports[0]?.status, "ok");
      assert.equal(result.reports[0]?.openings, 1);
      assert.match(result.candidates[0]?.sourceUrl ?? "", /single-id-only-op/i);
    }
  );
});
