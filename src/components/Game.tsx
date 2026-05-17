import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Anime, Question } from "../lib/data";
import Header from "./Header";
import OptionButtons from "./OptionButtons";
import {
  addSeenId,
  clearSession,
  saveSession,
  type StoredSession,
} from "../lib/storage";
import { makeDeck, makeSeed, pickOptions } from "../lib/game";
import {
  buildFrameRequestUrl,
  frameDebugLog,
  isAbortError,
  isFrameDebugEnabled,
  probeFrameNetwork,
} from "../lib/frame-loader";
import {
  applySessionAnswer,
  computeAccuracyPercent,
  createSessionStatsState,
  finalizeSessionStats,
  type SessionResult,
  type SessionStatsState,
} from "../lib/session-stats";
import { isCorrectAnswerId } from "../lib/answer-check";
import {
  type FrameLoadStatus,
} from "../lib/round-timer";
import { getQuickFrameHideDelayMs } from "../lib/quick-frame-mode";
import { i18n } from "../lib/i18n";

type GameProps = {
  anime: Anime[];
  questions: Question[];
  sessionLength: number | null;
  selectedAnimeIds: string[];
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
  resumeSession: StoredSession | null;
  onComplete: (result: SessionResult) => void;
  onExit: (result: SessionResult) => void;
};
export type { SessionResult } from "../lib/session-stats";

const MAX_FRAME_AUTO_RETRIES = 1;
const FRAME_RETRY_DELAY_MS = 220;

export default function Game({
  anime,
  questions,
  sessionLength,
  selectedAnimeIds,
  quickFrameMode,
  quickFrameDurationMs,
  resumeSession,
  onComplete,
  onExit,
}: GameProps) {
  const t = i18n.game;
  const questionCount = questions.length;
  const [deckSeed, setDeckSeed] = useState<number>(
    resumeSession?.deckSeed ?? makeSeed()
  );
  const [deckPos, setDeckPos] = useState<number>(resumeSession?.deckPos ?? 0);
  const [stats, setStats] = useState<SessionStatsState>(() =>
    createSessionStatsState({
      score: resumeSession?.score ?? 0,
      streak: resumeSession?.streak ?? 0,
      answered: resumeSession?.answered ?? 0,
      correct: resumeSession?.correct ?? 0,
      maxStreak: resumeSession?.maxStreak ?? resumeSession?.streak ?? 0,
      totalAnswerMs: resumeSession?.totalAnswerMs ?? 0,
      recentAnswers: resumeSession?.recentAnswers ?? [],
    })
  );
  const activeSessionLength = resumeSession?.sessionLength ?? sessionLength;
  const activeQuickFrameDurationMs =
    resumeSession?.quickFrameDurationMs ?? quickFrameDurationMs;
  const animeIds = useMemo(() => anime.map((item) => item.id), [anime]);
  const questionAnimeIds = useMemo(
    () => questions.map((item) => item.correctAnimeId),
    [questions]
  );
  const lastCorrectOptionIndexRef = useRef<number | null>(null);

  const deck = useMemo(
    () =>
      makeDeck(questionCount, deckSeed, {
        getKey: (index) => questionAnimeIds[index] ?? "",
      }),
    [questionCount, deckSeed, questionAnimeIds]
  );

  useEffect(() => {
    if (deck.length > 0 && deckPos >= deck.length) {
      setDeckSeed(makeSeed());
      setDeckPos(0);
    }
  }, [deck.length, deckPos]);

  const safeDeckPos = deckPos >= deck.length ? 0 : deckPos;
  const questionIndex = deck[safeDeckPos] ?? 0;
  const question = questions[questionIndex];

  const animeById = useMemo(() => {
    const map = new Map<string, Anime>();
    anime.forEach((item) => map.set(item.id, item));
    return map;
  }, [anime]);

  const [options, setOptions] = useState<Anime[]>([]);
  const [showOptions, setShowOptions] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showResult, setShowResult] = useState(false);
  const [frameStatus, setFrameStatus] = useState<FrameLoadStatus>("loading");
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [isFrameHidden, setIsFrameHidden] = useState(false);
  const [frameRetryTick, setFrameRetryTick] = useState(0);
  const [frameError, setFrameError] = useState<string | null>(null);

  const frameContainerRef = useRef<HTMLDivElement | null>(null);
  const frameLoadSeqRef = useRef(0);
  const frameHideTimerRef = useRef<number | null>(null);
  const frameHideRafRef = useRef<number | null>(null);
  const questionShownAtRef = useRef<number>(performance.now());
  const debugFrames = useMemo(() => isFrameDebugEnabled(), []);
  const hideDelayMs = useMemo(
    () => getQuickFrameHideDelayMs(quickFrameMode, activeQuickFrameDurationMs),
    [activeQuickFrameDurationMs, quickFrameMode]
  );

  const clearFrameAutoHide = useCallback(() => {
    if (frameHideRafRef.current !== null) {
      window.cancelAnimationFrame(frameHideRafRef.current);
      frameHideRafRef.current = null;
    }
    if (frameHideTimerRef.current !== null) {
      window.clearTimeout(frameHideTimerRef.current);
      frameHideTimerRef.current = null;
    }
  }, []);

  const score = stats.score;
  const streak = stats.streak;
  const answered = stats.answered;
  const correct = stats.correct;
  const accuracy = computeAccuracyPercent(correct, answered);
  const selectedIsCorrect =
    showResult && selectedId !== null && question
      ? isCorrectAnswerId(selectedId, question.correctAnimeId)
      : null;
  const revealCorrectId =
    showResult && selectedIsCorrect === false && question
      ? question.correctAnimeId
      : null;

  const finalizeAnswer = useCallback(
    (animeId: string) => {
      if (showResult || !question) return;
      setShowOptions(true);
      setSelectedId(animeId);
      setShowResult(true);

      if (quickFrameMode && frameStatus === "ready" && frameSrc !== null) {
        clearFrameAutoHide();
        setIsFrameHidden(false);
      }

      if (isCorrectAnswerId(animeId, question.correctAnimeId)) {
        addSeenId(question.id);
      }

      const elapsedMs = Math.max(
        0,
        Math.round(performance.now() - questionShownAtRef.current)
      );
      const selectedTitle = animeById.get(animeId)?.titleRu ?? animeId;
      const correctTitle =
        animeById.get(question.correctAnimeId)?.titleRu ?? question.correctAnimeId;

      setStats((prev) =>
        applySessionAnswer(prev, {
          questionId: question.id,
          correctAnimeId: question.correctAnimeId,
          correctTitle,
          selectedAnimeId: animeId,
          selectedTitle,
          elapsedMs,
        })
      );
    },
    [animeById, clearFrameAutoHide, frameSrc, frameStatus, question, quickFrameMode, showResult]
  );

  const handleSelect = useCallback(
    (animeId: string) => {
      finalizeAnswer(animeId);
    },
    [finalizeAnswer]
  );

  useEffect(() => {
    if (!question) return;
    const optionIds = pickOptions(
      question.correctAnimeId,
      animeIds,
      {
        previousCorrectIndex: lastCorrectOptionIndexRef.current,
      }
    );
    lastCorrectOptionIndexRef.current = optionIds.indexOf(question.correctAnimeId);
    const optionItems = optionIds
      .map((id) => animeById.get(id))
      .filter((item): item is Anime => Boolean(item));
    setOptions(optionItems);
    setShowOptions(false);
    setSelectedId(null);
    setShowResult(false);
  }, [question?.id, animeIds, animeById]);

  useEffect(() => {
    setIsFrameHidden(false);
    clearFrameAutoHide();
  }, [clearFrameAutoHide, question?.id]);

  useEffect(() => {
    if (!question) return;

    const startedAt = performance.now();
    const sequenceId = frameLoadSeqRef.current + 1;
    frameLoadSeqRef.current = sequenceId;
    let active = true;
    let retryTimerId: number | null = null;
    let probeController: AbortController | null = null;
    let image: HTMLImageElement | null = null;

    setFrameStatus("loading");
    setFrameSrc(null);
    setIsFrameHidden(false);
    setFrameError(null);

    const disposeImage = () => {
      if (!image) return;
      image.onload = null;
      image.onerror = null;
      image.onabort = null;
      image.src = "";
      image = null;
    };

    const loadWithAttempt = (attempt: number) => {
      if (!active || frameLoadSeqRef.current !== sequenceId) return;
      clearFrameAutoHide();
      const requestUrl = buildFrameRequestUrl(question.image, attempt);
      frameDebugLog(debugFrames, "request", {
        questionId: question.id,
        requestUrl,
        sequenceId,
        attempt,
      });

      probeController?.abort();
      probeController = new AbortController();
      if (debugFrames) {
        void probeFrameNetwork(requestUrl, probeController.signal)
          .then((probe) => {
            if (!active || frameLoadSeqRef.current !== sequenceId) return;
            frameDebugLog(debugFrames, "network", {
              questionId: question.id,
              requestUrl,
              sequenceId,
              attempt,
              ...probe,
            });
          })
          .catch((error) => {
            if (!active || frameLoadSeqRef.current !== sequenceId) return;
            if (isAbortError(error)) return;
            frameDebugLog(debugFrames, "network_error", {
              questionId: question.id,
              requestUrl,
              sequenceId,
              attempt,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      }

      disposeImage();
      image = new Image();
      image.decoding = "async";
      image.onload = () => {
        if (!active || frameLoadSeqRef.current !== sequenceId || !image) return;
        const elapsedMs = Math.round(performance.now() - startedAt);
        const container = frameContainerRef.current;
        setFrameSrc(requestUrl);
        setFrameStatus("ready");
        setIsFrameHidden(false);
        setFrameError(null);
        questionShownAtRef.current = performance.now();

        if (hideDelayMs !== null) {
          const scheduleHide = () => {
            if (!active || frameLoadSeqRef.current !== sequenceId) return;
            frameHideTimerRef.current = window.setTimeout(() => {
              if (!active || frameLoadSeqRef.current !== sequenceId) return;
              setIsFrameHidden(true);
              frameHideTimerRef.current = null;
            }, hideDelayMs);
          };

          if (typeof window.requestAnimationFrame === "function") {
            frameHideRafRef.current = window.requestAnimationFrame(() => {
              frameHideRafRef.current = null;
              scheduleHide();
            });
          } else {
            scheduleHide();
          }
        }

        frameDebugLog(debugFrames, "onload", {
          questionId: question.id,
          requestUrl,
          sequenceId,
          attempt,
          elapsedMs,
          imageWidth: image.naturalWidth,
          imageHeight: image.naturalHeight,
          frameWidth: container?.clientWidth ?? 0,
          frameHeight: container?.clientHeight ?? 0,
        });
      };

      image.onerror = () => {
        if (!active || frameLoadSeqRef.current !== sequenceId) return;
        const elapsedMs = Math.round(performance.now() - startedAt);
        const container = frameContainerRef.current;
        frameDebugLog(debugFrames, "onerror", {
          questionId: question.id,
          requestUrl,
          sequenceId,
          attempt,
          elapsedMs,
          frameWidth: container?.clientWidth ?? 0,
          frameHeight: container?.clientHeight ?? 0,
        });
        if (attempt < MAX_FRAME_AUTO_RETRIES) {
          retryTimerId = window.setTimeout(() => {
            loadWithAttempt(attempt + 1);
          }, FRAME_RETRY_DELAY_MS);
          return;
        }
        setFrameStatus("error");
        setFrameSrc(null);
        setIsFrameHidden(false);
        setFrameError(t.frameLoadError);
      };

      image.onabort = () => {
        if (!active || frameLoadSeqRef.current !== sequenceId) return;
        frameDebugLog(debugFrames, "abort", {
          questionId: question.id,
          requestUrl,
          sequenceId,
          attempt,
        });
      };

      image.src = requestUrl;
    };

    loadWithAttempt(0);

    return () => {
      active = false;
      probeController?.abort();
      clearFrameAutoHide();
      if (retryTimerId !== null) {
        window.clearTimeout(retryTimerId);
      }
      disposeImage();
      frameDebugLog(debugFrames, "cleanup", {
        questionId: question.id,
        sequenceId,
      });
    };
  }, [clearFrameAutoHide, debugFrames, frameRetryTick, hideDelayMs, question?.id]);

  useEffect(() => {
    saveSession({
      active: true,
      deckSeed,
      deckPos: safeDeckPos,
      answered,
      correct,
      score,
      streak,
      maxStreak: stats.maxStreak,
      totalAnswerMs: stats.totalAnswerMs,
      recentAnswers: stats.recentAnswers,
      sessionLength: activeSessionLength,
      selectedAnimeIds,
      quickFrameMode,
      quickFrameDurationMs: activeQuickFrameDurationMs,
      questionsCount: questionCount,
    });
  }, [
    deckSeed,
    safeDeckPos,
    answered,
    correct,
    score,
    streak,
    stats.maxStreak,
    stats.totalAnswerMs,
    stats.recentAnswers,
    activeSessionLength,
    selectedAnimeIds,
    quickFrameMode,
    activeQuickFrameDurationMs,
    questionCount,
  ]);

  useEffect(() => {
    if (!question) return;
    for (let lookahead = 1; lookahead <= 2; lookahead += 1) {
      const pos = safeDeckPos + lookahead;
      if (pos >= deck.length) break;
      const nextIndex = deck[pos];
      const nextQuestion = questions[nextIndex];
      if (!nextQuestion) continue;
      const img = new Image();
      img.src = nextQuestion.image;
    }
  }, [question?.id, safeDeckPos, deck, questions]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
      if (!question) return;

      if (event.code === "Space") {
        event.preventDefault();
        if (showResult) {
          handleNext();
        } else if (!showOptions && frameStatus === "ready") {
          setShowOptions(true);
        }
      }

      if (!showResult && showOptions) {
        if (event.key >= "1" && event.key <= "4") {
          const index = Number(event.key) - 1;
          const option = options[index];
          if (option) {
            handleSelect(option.id);
          }
        }
      }

      if (showResult && event.key === "Enter") {
        handleNext();
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  if (!question) {
    return (
      <section className="panel">
        <h2 className="title">{t.noQuestionsTitle}</h2>
        <p>{t.noQuestionsHint}</p>
        <button type="button" className="btn" onClick={() => clearSession()}>
          {t.resetSession}
        </button>
      </section>
    );
  }

  function handleNext() {
    if (!showResult) return;
    if (activeSessionLength && answered >= activeSessionLength) {
      onComplete(
        finalizeSessionStats(stats, activeSessionLength, "completed")
      );
      return;
    }

    if (safeDeckPos + 1 >= deck.length) {
      setDeckSeed(makeSeed());
      setDeckPos(0);
    } else {
      setDeckPos(safeDeckPos + 1);
    }
  }

  function handleRetryFrame() {
    setFrameRetryTick((prev) => prev + 1);
  }

  function handleExitSession() {
    onExit(finalizeSessionStats(stats, activeSessionLength, "exit"));
  }

  return (
    <section className="game">
      <div className="game__layout">
        <aside className="game__sidebar">
          <Header
            score={score}
            answered={answered}
            accuracy={accuracy}
            sessionLength={activeSessionLength}
            streak={streak}
          />
          <button
            type="button"
            className="btn btn--ghost game__exit"
            onClick={handleExitSession}
          >
            {t.exitButton}
          </button>
        </aside>

        <div className="game__main">
          <div className="game__frame" aria-live="polite" ref={frameContainerRef}>
            {frameStatus === "ready" && frameSrc && !isFrameHidden ? (
              <img src={frameSrc} alt={t.frameAlt} loading="eager" />
            ) : null}
            {frameStatus === "ready" && frameSrc && isFrameHidden && (
              <div className="game__frame-hidden" role="status">
                {t.frameHidden}
              </div>
            )}
            {frameStatus === "error" && (
              <div className="game__frame-error" role="status">
                <p>{frameError ?? t.frameLoadError}</p>
                <button type="button" className="btn" onClick={handleRetryFrame}>
                  {t.retryButton}
                </button>
              </div>
            )}
          </div>

          <div className="game__answers">
            {!showOptions && !showResult && (
              <button
                type="button"
                className="btn btn--primary btn--reveal"
                onClick={() => setShowOptions(true)}
                disabled={frameStatus !== "ready"}
              >
                {t.revealOptions}
              </button>
            )}

            {showOptions && (
              <OptionButtons
                options={options}
                onSelect={handleSelect}
                disabled={showResult}
                selectedId={selectedId}
                selectedIsCorrect={selectedIsCorrect}
                revealCorrectId={revealCorrectId}
                showResult={showResult}
              />
            )}

          </div>
        </div>
        <div className="game__next-rail">
          <button
            type="button"
            className="game__next-button"
            onClick={handleNext}
            disabled={!showResult}
            aria-label={t.nextAria}
          >
            &gt;
          </button>
        </div>
      </div>
    </section>
  );
}

