import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeMultiplayerAnswersForClient,
  sanitizeMultiplayerRoundsForClient,
} from "./multiplayer-snapshot";

test("sanitizeMultiplayerRoundsForClient exposes only current round payload", () => {
  const rounds = sanitizeMultiplayerRoundsForClient({
    currentRound: 1,
    phase: "answering",
    rounds: [
      {
        questionIndex: 10,
        questionId: "q-a",
        questionImage: "/api/frame/a",
        correctAnimeId: "a1",
        optionAnimeIds: ["a1", "a2", "a3", "a4"],
      },
      {
        questionIndex: 20,
        questionId: "q-b",
        questionImage: "/api/frame/b",
        correctAnimeId: "b1",
        optionAnimeIds: ["b1", "b2", "b3", "b4"],
      },
    ],
  });

  assert.deepEqual(rounds[0], {
    questionIndex: -1,
    questionId: "",
    questionImage: "",
    questionAudio: "",
    questionVideo: "",
    mediaStartAt: null,
    mediaClipStartSec: 0,
    mediaClipDurationSec: 0,
    optionAnimeIds: [],
  });
  assert.deepEqual(rounds[1], {
    questionIndex: 20,
    questionId: "q-b",
    questionImage: "/api/frame/b",
    questionAudio: "",
    questionVideo: "",
    mediaStartAt: null,
    mediaClipStartSec: 0,
    mediaClipDurationSec: 0,
    optionAnimeIds: ["b1", "b2", "b3", "b4"],
  });
  assert.equal("correctAnimeId" in (rounds[1] ?? {}), false);
});

test("sanitizeMultiplayerRoundsForClient reveals correct answer only after answering phase", () => {
  const rounds = sanitizeMultiplayerRoundsForClient({
    currentRound: 0,
    phase: "reveal",
    rounds: [
      {
        questionIndex: 10,
        questionId: "q-a",
        questionImage: "/api/frame/a",
        correctAnimeId: "a1",
        optionAnimeIds: ["a1", "a2", "a3", "a4"],
      },
    ],
  });

  assert.equal(rounds[0]?.correctAnimeId, "a1");
});

test("sanitizeMultiplayerAnswersForClient keeps correctness only for viewer", () => {
  const responses = sanitizeMultiplayerAnswersForClient({
    viewerUserId: "u1",
    responses: {
      u1: {
        animeId: "a1",
        answeredAt: 1000,
        elapsedMs: 1200,
        isCorrect: true,
      },
      u2: {
        animeId: "a2",
        answeredAt: 1100,
        elapsedMs: 1300,
        isCorrect: false,
      },
    },
  });

  assert.equal(responses.u1?.isCorrect, true);
  assert.equal("isCorrect" in (responses.u2 ?? {}), false);
});
