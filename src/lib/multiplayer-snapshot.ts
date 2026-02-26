export type MultiplayerSnapshotPhase = "answering" | "reveal" | "finished";

export type MultiplayerRuntimeRound = {
  questionIndex: number;
  questionId: string;
  questionImage: string;
  correctAnimeId: string;
  optionAnimeIds: string[];
};

export type MultiplayerSnapshotRound = {
  questionIndex: number;
  questionId: string;
  questionImage: string;
  correctAnimeId?: string;
  optionAnimeIds: string[];
};

export type MultiplayerRuntimeAnswer = {
  animeId: string;
  answeredAt: number;
  elapsedMs: number;
  isCorrect: boolean;
};

export type MultiplayerSnapshotAnswer = {
  animeId: string;
  answeredAt: number;
  elapsedMs: number;
  isCorrect?: boolean;
};

export function sanitizeMultiplayerRoundsForClient(input: {
  rounds: MultiplayerRuntimeRound[];
  currentRound: number;
  phase: MultiplayerSnapshotPhase;
}): MultiplayerSnapshotRound[] {
  return input.rounds.map((round, index) => {
    if (index !== input.currentRound) {
      return {
        questionIndex: -1,
        questionId: "",
        questionImage: "",
        optionAnimeIds: [],
      };
    }

    return {
      questionIndex: round.questionIndex,
      questionId: round.questionId,
      questionImage: round.questionImage,
      ...(input.phase !== "answering"
        ? { correctAnimeId: round.correctAnimeId }
        : {}),
      optionAnimeIds: round.optionAnimeIds.slice(),
    };
  });
}

export function sanitizeMultiplayerAnswersForClient(input: {
  responses: Record<string, MultiplayerRuntimeAnswer>;
  viewerUserId: string | null;
}): Record<string, MultiplayerSnapshotAnswer> {
  const sanitized: Record<string, MultiplayerSnapshotAnswer> = {};

  for (const [userId, answer] of Object.entries(input.responses)) {
    sanitized[userId] = {
      animeId: answer.animeId,
      answeredAt: answer.answeredAt,
      elapsedMs: answer.elapsedMs,
      ...(input.viewerUserId !== null && userId === input.viewerUserId
        ? { isCorrect: answer.isCorrect }
        : {}),
    };
  }

  return sanitized;
}
