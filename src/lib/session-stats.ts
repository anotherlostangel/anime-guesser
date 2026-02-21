import { isCorrectAnswerId } from "./answer-check";

export type SessionEndReason = "completed" | "exit";

export type SessionAnswerRecord = {
  questionId: string;
  correctAnimeId: string;
  correctTitle: string;
  selectedAnimeId: string;
  selectedTitle: string;
  isCorrect: boolean;
  elapsedMs: number;
};

export type SessionStatsState = {
  score: number;
  streak: number;
  maxStreak: number;
  answered: number;
  correct: number;
  totalAnswerMs: number;
  recentAnswers: SessionAnswerRecord[];
};

export type SessionResult = {
  score: number;
  streak: number;
  maxStreak: number;
  answered: number;
  correct: number;
  wrong: number;
  accuracy: number;
  averageAnswerMs: number;
  totalAnswerMs: number;
  sessionLength: number | null;
  endedBy: SessionEndReason;
  recentAnswers: SessionAnswerRecord[];
};

export type AnswerInput = {
  questionId: string;
  correctAnimeId: string;
  correctTitle: string;
  selectedAnimeId: string;
  selectedTitle: string;
  elapsedMs: number;
};

const DEFAULT_RECENT_LIMIT = 8;

export function createSessionStatsState(
  initial: Partial<SessionStatsState> = {}
): SessionStatsState {
  return {
    score: initial.score ?? 0,
    streak: initial.streak ?? 0,
    maxStreak: initial.maxStreak ?? initial.streak ?? 0,
    answered: initial.answered ?? 0,
    correct: initial.correct ?? 0,
    totalAnswerMs: initial.totalAnswerMs ?? 0,
    recentAnswers: (initial.recentAnswers ?? []).slice(-DEFAULT_RECENT_LIMIT),
  };
}

function clampNonNegativeInt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

export function applySessionAnswer(
  state: SessionStatsState,
  input: AnswerInput,
  recentLimit = DEFAULT_RECENT_LIMIT
): SessionStatsState {
  const isCorrect = isCorrectAnswerId(input.selectedAnimeId, input.correctAnimeId);
  const nextStreak = isCorrect ? state.streak + 1 : 0;
  const elapsedMs = clampNonNegativeInt(input.elapsedMs);

  const answer: SessionAnswerRecord = {
    questionId: input.questionId,
    correctAnimeId: input.correctAnimeId,
    correctTitle: input.correctTitle,
    selectedAnimeId: input.selectedAnimeId,
    selectedTitle: input.selectedTitle,
    isCorrect,
    elapsedMs,
  };

  const nextRecent = [...state.recentAnswers, answer].slice(
    -Math.max(1, recentLimit)
  );

  return {
    score: state.score + (isCorrect ? 1 : 0),
    streak: nextStreak,
    maxStreak: Math.max(state.maxStreak, nextStreak),
    answered: state.answered + 1,
    correct: state.correct + (isCorrect ? 1 : 0),
    totalAnswerMs: state.totalAnswerMs + elapsedMs,
    recentAnswers: nextRecent,
  };
}

export function computeAccuracyPercent(correct: number, answered: number): number {
  if (answered <= 0) return 0;
  return Math.round((correct / answered) * 100);
}

export function computeAverageAnswerMs(
  totalAnswerMs: number,
  answered: number
): number {
  if (answered <= 0) return 0;
  return Math.round(totalAnswerMs / answered);
}

export function finalizeSessionStats(
  state: SessionStatsState,
  sessionLength: number | null,
  endedBy: SessionEndReason
): SessionResult {
  const wrong = Math.max(0, state.answered - state.correct);
  return {
    score: state.score,
    streak: state.streak,
    maxStreak: state.maxStreak,
    answered: state.answered,
    correct: state.correct,
    wrong,
    accuracy: computeAccuracyPercent(state.correct, state.answered),
    averageAnswerMs: computeAverageAnswerMs(state.totalAnswerMs, state.answered),
    totalAnswerMs: state.totalAnswerMs,
    sessionLength,
    endedBy,
    recentAnswers: state.recentAnswers.slice(),
  };
}
