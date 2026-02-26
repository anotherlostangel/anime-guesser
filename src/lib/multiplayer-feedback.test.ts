import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMultiplayerFeedbackScopeKey,
  clearStaleMultiplayerFeedback,
  type MultiplayerFeedback,
} from "./multiplayer-feedback";
import { i18n } from "./i18n";

test("clears stale 'Game started' info after lobby to playing transition", () => {
  const lobbyScope = buildMultiplayerFeedbackScopeKey({
    id: "room-1",
    status: "lobby",
    game: null,
  });
  const playingScope = buildMultiplayerFeedbackScopeKey({
    id: "room-1",
    status: "playing",
    game: {
      currentRound: 0,
      phase: "answering",
    },
  });

  const feedback: MultiplayerFeedback = {
    tone: "info",
    text: i18n.multiplayer.gameStarted,
    scopeKey: lobbyScope,
  };

  assert.equal(clearStaleMultiplayerFeedback(feedback, playingScope), null);
});

test("keeps feedback when scope did not change", () => {
  const scope = buildMultiplayerFeedbackScopeKey({
    id: "room-2",
    status: "lobby",
    game: null,
  });
  const feedback: MultiplayerFeedback = {
    tone: "error",
    text: i18n.multiplayer.inviteLinkCopyError,
    scopeKey: scope,
  };

  assert.deepEqual(clearStaleMultiplayerFeedback(feedback, scope), feedback);
});

test("scope key changes when playing round phase advances", () => {
  const answeringScope = buildMultiplayerFeedbackScopeKey({
    id: "room-3",
    status: "playing",
    game: {
      currentRound: 1,
      phase: "answering",
    },
  });
  const revealScope = buildMultiplayerFeedbackScopeKey({
    id: "room-3",
    status: "playing",
    game: {
      currentRound: 1,
      phase: "reveal",
    },
  });

  assert.notEqual(answeringScope, revealScope);
});
