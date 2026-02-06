import { useEffect, useMemo, useState } from "react";
import type { Anime, Question } from "../lib/data";
import Header from "./Header";
import OptionButtons from "./OptionButtons";
import {
  addSeenId,
  clearSession,
  saveSession,
  type StoredSession,
} from "../lib/storage";
import { createRng, makeDeck, makeSeed, pickOptions } from "../lib/game";

type GameProps = {
  anime: Anime[];
  questions: Question[];
  sessionLength: number | null;
  resumeSession: StoredSession | null;
  onComplete: (result: SessionResult) => void;
  onMenu: () => void;
};

export type SessionResult = {
  score: number;
  streak: number;
  answered: number;
  correct: number;
  accuracy: number;
  sessionLength: number | null;
};

export default function Game({
  anime,
  questions,
  sessionLength,
  resumeSession,
  onComplete,
  onMenu,
}: GameProps) {
  const questionCount = questions.length;
  const [deckSeed, setDeckSeed] = useState<number>(
    resumeSession?.deckSeed ?? makeSeed()
  );
  const [deckPos, setDeckPos] = useState<number>(resumeSession?.deckPos ?? 0);
  const [score, setScore] = useState<number>(resumeSession?.score ?? 0);
  const [streak, setStreak] = useState<number>(resumeSession?.streak ?? 0);
  const [answered, setAnswered] = useState<number>(resumeSession?.answered ?? 0);
  const [correct, setCorrect] = useState<number>(resumeSession?.correct ?? 0);
  const activeSessionLength = resumeSession?.sessionLength ?? sessionLength;

  const deck = useMemo(
    () => makeDeck(questionCount, deckSeed),
    [questionCount, deckSeed]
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

  const accuracy = answered === 0 ? 0 : Math.round((correct / answered) * 100);

  useEffect(() => {
    if (!question) return;
    const rng = createRng((deckSeed + safeDeckPos + 1) >>> 0);
    const optionIds = pickOptions(
      question.correctAnimeId,
      anime.map((item) => item.id),
      rng
    );
    const optionItems = optionIds
      .map((id) => animeById.get(id))
      .filter((item): item is Anime => Boolean(item));
    setOptions(optionItems);
    setShowOptions(false);
    setSelectedId(null);
    setShowResult(false);
  }, [question?.id, anime, animeById, deckSeed, safeDeckPos]);

  useEffect(() => {
    saveSession({
      active: true,
      deckSeed,
      deckPos: safeDeckPos,
      answered,
      correct,
      score,
      streak,
      sessionLength: activeSessionLength,
      questionsCount: questionCount,
    });
  }, [
    deckSeed,
    safeDeckPos,
    answered,
    correct,
    score,
    streak,
    activeSessionLength,
    questionCount,
  ]);

  useEffect(() => {
    if (!question) return;
    const nextPos = safeDeckPos + 1;
    if (nextPos >= deck.length) return;
    const nextIndex = deck[nextPos];
    const nextQuestion = questions[nextIndex];
    if (!nextQuestion) return;
    const img = new Image();
    img.src = nextQuestion.image;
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
        } else if (!showOptions) {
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
        <h2 className="title">Нет вопросов</h2>
        <p>Проверьте, что /public/data/questions.json заполнен.</p>
        <button type="button" className="btn" onClick={() => clearSession()}>
          Сбросить сессию
        </button>
      </section>
    );
  }

  const correctAnime = animeById.get(question.correctAnimeId);

  function handleSelect(animeId: string) {
    if (showResult) return;
    setSelectedId(animeId);
    setShowResult(true);
    const isCorrect = animeId === question.correctAnimeId;
    if (isCorrect) {
      addSeenId(question.id);
    }

    setAnswered((prev) => prev + 1);
    setCorrect((prev) => prev + (isCorrect ? 1 : 0));
    setScore((prev) => prev + (isCorrect ? 1 : 0));
    setStreak((prev) => (isCorrect ? prev + 1 : 0));
  }

  function handleNext() {
    if (!showResult) return;
    const nextAnswered = answered;
    if (activeSessionLength && nextAnswered >= activeSessionLength) {
      onComplete({
        score,
        streak,
        answered: nextAnswered,
        correct,
        accuracy,
        sessionLength: activeSessionLength,
      });
      return;
    }

    if (safeDeckPos + 1 >= deck.length) {
      setDeckSeed(makeSeed());
      setDeckPos(0);
    } else {
      setDeckPos(safeDeckPos + 1);
    }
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
          />
          <button
            type="button"
            className="btn btn--ghost game__exit"
            onClick={onMenu}
          >
            Выйти
          </button>
        </aside>

        <div className="game__main">
          <div className="game__frame" aria-live="polite">
            <img src={question.image} alt="Кадр из аниме" loading="eager" />
          </div>

          <div className="game__answers">
            {!showOptions && !showResult && (
              <button
                type="button"
                className="btn btn--primary btn--reveal"
                onClick={() => setShowOptions(true)}
              >
                Показать варианты
              </button>
            )}

            {showOptions && (
              <OptionButtons
                options={options}
                onSelect={handleSelect}
                disabled={showResult}
                selectedId={selectedId}
                correctId={question.correctAnimeId}
                showResult={showResult}
              />
            )}

            {showResult && selectedId !== question.correctAnimeId && null}

          </div>
        </div>
        <div className="game__next-rail">
          <button
            type="button"
            className="game__next-button"
            onClick={handleNext}
            disabled={!showResult}
            aria-label="Следующий"
          >
            &gt;
          </button>
        </div>
        <div className="game__spacer-right" aria-hidden="true" />
      </div>
    </section>
  );
}
