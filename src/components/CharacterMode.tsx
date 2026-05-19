import { useEffect, useMemo, useRef, useState } from "react";
import Header from "./Header";
import OptionButtons from "./OptionButtons";
import {
  applySessionAnswer,
  computeAccuracyPercent,
  createSessionStatsState,
  finalizeSessionStats,
  type SessionResult,
  type SessionStatsState,
} from "../lib/session-stats";
import { isCorrectAnswerId } from "../lib/answer-check";
import { makeDeck, makeSeed, pickOptions } from "../lib/game";
import {
  loadCharacterDataset,
  type Anime,
  type CharacterDataset,
  type CharacterQuestion,
} from "../lib/data";

type CharacterModeProps = {
  onBack: () => void;
};

const DEFAULT_SESSION_LENGTH = 20;
const DEFAULT_TOP_N = 30;

export default function CharacterMode({ onBack }: CharacterModeProps) {
  const [dataset, setDataset] = useState<CharacterDataset | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [view, setView] = useState<"menu" | "game" | "results">("menu");

  const [sessionLength, setSessionLength] = useState<number | null>(
    DEFAULT_SESSION_LENGTH
  );
  const [topNLimit, setTopNLimit] = useState<number | null>(DEFAULT_TOP_N);
  const [showImageImmediately, setShowImageImmediately] = useState(false);

  const [deckSeed, setDeckSeed] = useState(makeSeed());
  const [deckPos, setDeckPos] = useState(0);
  const [stats, setStats] = useState<SessionStatsState>(() =>
    createSessionStatsState({ score: 0, streak: 0, answered: 0, correct: 0, maxStreak: 0, totalAnswerMs: 0, recentAnswers: [] })
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showResult, setShowResult] = useState(false);
  const [showImage, setShowImage] = useState(false);
  const [results, setResults] = useState<SessionResult | null>(null);

  const lastCorrectOptionIndexRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    loadCharacterDataset()
      .then((data) => {
        if (cancelled) return;
        setDataset(data);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredQuestions = useMemo<CharacterQuestion[]>(() => {
    if (!dataset) return [];
    if (topNLimit === null) return dataset.questions;
    return dataset.questions.filter((q) => q.position < topNLimit);
  }, [dataset, topNLimit]);

  const animeById = useMemo(() => {
    const map = new Map<string, Anime>();
    (dataset?.anime ?? []).forEach((a) => map.set(a.id, a));
    return map;
  }, [dataset]);

  const animeIdsInPool = useMemo(() => {
    const ids = new Set<string>();
    for (const q of filteredQuestions) ids.add(q.correctAnimeId);
    return Array.from(ids);
  }, [filteredQuestions]);

  const deck = useMemo(
    () =>
      makeDeck(filteredQuestions.length, deckSeed, {
        getKey: (idx) => filteredQuestions[idx]?.correctAnimeId ?? "",
      }),
    [filteredQuestions, deckSeed]
  );

  const safeDeckPos = deckPos >= deck.length ? 0 : deckPos;
  const questionIndex = deck[safeDeckPos] ?? 0;
  const question = filteredQuestions[questionIndex] ?? null;

  const [options, setOptions] = useState<Anime[]>([]);
  useEffect(() => {
    if (!question) {
      setOptions([]);
      return;
    }
    const optionIds = pickOptions(question.correctAnimeId, animeIdsInPool, {
      previousCorrectIndex: lastCorrectOptionIndexRef.current,
    });
    lastCorrectOptionIndexRef.current = optionIds.indexOf(question.correctAnimeId);
    const items = optionIds
      .map((id) => animeById.get(id))
      .filter((x): x is Anime => Boolean(x));
    setOptions(items);
    setSelectedId(null);
    setShowResult(false);
    setShowImage(showImageImmediately);
  }, [question?.id, animeById, animeIdsInPool, showImageImmediately]);

  const score = stats.score;
  const streak = stats.streak;
  const answered = stats.answered;
  const correct = stats.correct;
  const accuracy = computeAccuracyPercent(correct, answered);

  function startGame() {
    setStats(
      createSessionStatsState({
        score: 0,
        streak: 0,
        answered: 0,
        correct: 0,
        maxStreak: 0,
        totalAnswerMs: 0,
        recentAnswers: [],
      })
    );
    setDeckSeed(makeSeed());
    setDeckPos(0);
    setShowResult(false);
    setSelectedId(null);
    setView("game");
  }

  function handleSelect(animeId: string) {
    if (!question || showResult) return;
    setSelectedId(animeId);
    setShowResult(true);
    setShowImage(true);
    const selectedTitle = animeById.get(animeId)?.titleRu ?? "";
    const correctTitle = animeById.get(question.correctAnimeId)?.titleRu ?? "";
    setStats((prev) =>
      applySessionAnswer(prev, {
        questionId: question.id,
        correctAnimeId: question.correctAnimeId,
        correctTitle,
        selectedAnimeId: animeId,
        selectedTitle,
        elapsedMs: 0,
      })
    );
  }

  function handleNext() {
    if (!question) return;
    const nextAnswered = answered + 1;
    if (sessionLength && nextAnswered >= sessionLength) {
      const finalized = finalizeSessionStats(
        stats,
        sessionLength,
        "completed"
      );
      setResults(finalized);
      setView("results");
      return;
    }
    setDeckPos((p) => p + 1);
  }

  useEffect(() => {
    if (view !== "game") return;
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (!question) return;
      if (event.code === "Space" && showResult) {
        event.preventDefault();
        handleNext();
        return;
      }
      if (!showResult && event.key >= "1" && event.key <= "4") {
        const idx = Number(event.key) - 1;
        const option = options[idx];
        if (option) handleSelect(option.id);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  if (isLoading) {
    return (
      <section className="panel">
        <h1 className="title">Загрузка…</h1>
      </section>
    );
  }

  if (error || !dataset) {
    return (
      <section className="panel">
        <h1 className="title">Не удалось загрузить датасет персонажей.</h1>
        <p className="menu__hint">{error ?? "Попробуйте позже."}</p>
        <button type="button" className="btn" onClick={onBack}>
          Назад
        </button>
      </section>
    );
  }

  if (dataset.questions.length === 0) {
    return (
      <section className="panel">
        <h1 className="title">Датасет персонажей пока пуст.</h1>
        <p className="menu__hint">
          Запустите <code>npm run ch:build</code>, чтобы скачать персонажей и собрать датасет.
        </p>
        <button type="button" className="btn" onClick={onBack}>
          Назад
        </button>
      </section>
    );
  }

  if (view === "menu") {
    return (
      <section className="panel">
        <div className="menu__badge">Режим: персонаж</div>
        <h1 className="title">Угадай аниме по персонажу</h1>

        <div className="menu__row">
          <label className="menu__field">
            <span>Сколько раундов</span>
            <input
              type="number"
              className="menu__input"
              min={5}
              max={100}
              value={sessionLength ?? 20}
              onChange={(e) => setSessionLength(Math.max(1, Number(e.target.value) || 20))}
            />
          </label>

          <label className="menu__field">
            <span>Каких персонажей</span>
            <select
              className="menu__input"
              value={topNLimit ?? "all"}
              onChange={(e) =>
                setTopNLimit(e.target.value === "all" ? null : Number(e.target.value))
              }
            >
              <option value="30">Топ-30 на аниме</option>
              <option value="50">Топ-50 на аниме</option>
              <option value="all">Все</option>
            </select>
          </label>
        </div>

        <label className="menu__title-item">
          <input
            type="checkbox"
            checked={showImageImmediately}
            onChange={(e) => setShowImageImmediately(e.target.checked)}
          />
          <span>Показывать картинку персонажа сразу</span>
        </label>

        <p className="menu__hint">
          В пуле {filteredQuestions.length} персонажей из {animeIdsInPool.length} аниме.
        </p>

        <div className="menu__actions">
          <button type="button" className="btn" onClick={onBack}>
            Назад
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={startGame}
            disabled={filteredQuestions.length < 4}
          >
            Начать игру
          </button>
        </div>
      </section>
    );
  }

  if (view === "results" && results) {
    return (
      <section className="panel">
        <h1 className="title">Игра окончена</h1>
        <p>
          Счёт: <strong>{results.score}</strong> / {results.answered}
          {" · "}Точность: <strong>{results.accuracy}%</strong>
          {" · "}Максимальный стрик: <strong>{results.maxStreak}</strong>
        </p>
        <div className="menu__actions">
          <button type="button" className="btn" onClick={() => setView("menu")}>
            Назад
          </button>
          <button type="button" className="btn btn--primary" onClick={startGame}>
            Сыграть ещё
          </button>
        </div>
      </section>
    );
  }

  if (!question) return null;

  const selectedIsCorrect =
    showResult && selectedId !== null
      ? isCorrectAnswerId(selectedId, question.correctAnimeId)
      : null;
  const revealCorrectId = showResult && selectedIsCorrect === false ? question.correctAnimeId : null;

  return (
    <section className="game">
      <div className="game__layout">
        <aside className="game__sidebar">
          <Header
            score={score}
            answered={answered}
            accuracy={accuracy}
            sessionLength={sessionLength}
            streak={streak}
          />
          <button type="button" className="btn btn--ghost game__exit" onClick={() => setView("menu")}>
            Выйти
          </button>
        </aside>

        <div className="game__main">
          <div className="character-stage">
            <div className="character-stage__name">{question.name}</div>
            {showImage && (
              <img
                className="character-stage__image"
                src={question.image}
                alt={question.name}
                loading="eager"
              />
            )}
          </div>

          <div className="game__answers">
            <OptionButtons
              options={options}
              onSelect={handleSelect}
              disabled={showResult}
              selectedId={selectedId}
              selectedIsCorrect={selectedIsCorrect}
              revealCorrectId={revealCorrectId}
              showResult={showResult}
            />

            {/* Кнопка «Дальше» всегда занимает место — иначе варианты
                сверху начинали менять размер после ответа. */}
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleNext}
              style={{ visibility: showResult ? "visible" : "hidden" }}
              aria-hidden={!showResult}
              tabIndex={showResult ? 0 : -1}
            >
              Дальше
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
