import test from "node:test";
import assert from "node:assert/strict";
import {
  applySessionAnswer,
  createSessionStatsState,
  finalizeSessionStats,
} from "./session-stats";

test("session stats model updates counters, streaks and timing", () => {
  let state = createSessionStatsState();

  state = applySessionAnswer(state, {
    questionId: "q1",
    correctAnimeId: "a",
    correctTitle: "Anime A",
    selectedAnimeId: "a",
    selectedTitle: "Anime A",
    elapsedMs: 1200,
  });

  state = applySessionAnswer(state, {
    questionId: "q2",
    correctAnimeId: "b",
    correctTitle: "Anime B",
    selectedAnimeId: "x",
    selectedTitle: "Anime X",
    elapsedMs: 1800,
  });

  state = applySessionAnswer(state, {
    questionId: "q3",
    correctAnimeId: "c",
    correctTitle: "Anime C",
    selectedAnimeId: "c",
    selectedTitle: "Anime C",
    elapsedMs: 1000,
  });

  assert.equal(state.answered, 3);
  assert.equal(state.correct, 2);
  assert.equal(state.score, 2);
  assert.equal(state.streak, 1);
  assert.equal(state.maxStreak, 1);
  assert.equal(state.totalAnswerMs, 4000);
  assert.equal(state.recentAnswers.length, 3);

  const summary = finalizeSessionStats(state, 20, "exit");
  assert.equal(summary.wrong, 1);
  assert.equal(summary.accuracy, 67);
  assert.equal(summary.averageAnswerMs, 1333);
  assert.equal(summary.endedBy, "exit");
  assert.equal(summary.recentAnswers.length, 3);
});
