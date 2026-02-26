export type MultiplayerRoomStatus = "lobby" | "playing" | "finished";

export type MultiplayerPhase = "answering" | "reveal" | "finished";

export type MultiplayerFeedbackScopeRoom = {
  id: string;
  status: MultiplayerRoomStatus;
  game: {
    currentRound: number;
    phase: MultiplayerPhase;
  } | null;
};

export type MultiplayerFeedback = {
  tone: "info" | "error";
  text: string;
  scopeKey: string;
};

export function buildMultiplayerFeedbackScopeKey(
  room: MultiplayerFeedbackScopeRoom | null
): string {
  if (!room) return "multiplayer:none";
  if (room.status !== "playing") {
    return `multiplayer:${room.id}:${room.status}`;
  }

  const round = room.game?.currentRound ?? -1;
  const phase = room.game?.phase ?? "finished";
  return `multiplayer:${room.id}:playing:${round}:${phase}`;
}

export function clearStaleMultiplayerFeedback(
  feedback: MultiplayerFeedback | null,
  activeScopeKey: string
): MultiplayerFeedback | null {
  if (!feedback) return null;
  if (feedback.scopeKey === activeScopeKey) return feedback;
  return null;
}
