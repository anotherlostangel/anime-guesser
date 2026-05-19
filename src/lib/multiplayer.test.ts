import assert from "node:assert/strict";
import test from "node:test";
import { buildInvitePath, type MultiplayerRoom } from "./multiplayer";

function makeRoom(mode: "frame" | "opening", inviteCode: string): MultiplayerRoom {
  return {
    id: "room-1",
    ownerUserId: "owner-1",
    createdAt: 0,
    updatedAt: 0,
    status: "lobby",
    invite: {
      code: inviteCode,
      version: 1,
      expiresAt: 1,
    },
    kickedByInviteVersion: {},
    directInvites: [],
    lobbyResetRequest: null,
    players: [],
    settings: {
      answerTimerSec: 15,
      revealTimerSec: 6,
      gameMode: mode,
      quickFrameMode: false,
      quickFrameDurationMs: 350,
      withVideo: false,
      videoSound: true,
      clipStartMode: "from_start",
      clipDurationSec: 5,
      characterShowImageFromStart: false,
      characterPositionLimit: 30,
      questionLimit: 20,
      maxPlayers: 99,
      selectedAnimeIds: [],
    },
    game: null,
    historySaved: true,
  };
}

test("buildInvitePath uses frame multiplayer route for frame rooms", () => {
  assert.equal(buildInvitePath(makeRoom("frame", "ABC")), "/multiplayer?invite=ABC");
});

test("buildInvitePath uses opening multiplayer route for opening rooms", () => {
  assert.equal(
    buildInvitePath(makeRoom("opening", "ABC")),
    "/multiplayer?mode=opening&invite=ABC"
  );
});
