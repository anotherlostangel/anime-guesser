import { useEffect, useMemo, useState } from "react";
import { loadDataset, type Dataset } from "./lib/data";
import Home from "./components/Home";
import Menu from "./components/Menu";
import Game, { type SessionResult } from "./components/Game";
import Results from "./components/Results";
import RoutePlaceholder from "./components/RoutePlaceholder";
import { createSessionStatsState, finalizeSessionStats } from "./lib/session-stats";
import {
  clearLastSummary,
  clearSession,
  clearSeenIds,
  loadLastSummary,
  loadSession,
  loadSeenIds,
  loadSettings,
  saveLastSummary,
  saveSettings,
  type StoredSession,
} from "./lib/storage";
import { normalizeRoute, type AppRoute } from "./lib/routes";
import {
  filterDatasetByAnimeIds,
  getPlayableAnime,
  sanitizeSelectedAnimeIds,
} from "./lib/title-pools";

const DEFAULT_SESSION_LENGTH = 20;

type FrameViewState = "menu" | "game" | "results";

type StartConfig = {
  length: number | null;
  selectedAnimeIds: string[];
};

function readInitialRoute(): AppRoute {
  if (typeof window === "undefined") return "/";
  return normalizeRoute(window.location.pathname || "/");
}

export default function App() {
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [routePath, setRoutePath] = useState<AppRoute>(readInitialRoute);
  const [frameView, setFrameView] = useState<FrameViewState>("menu");
  const [resumeSession, setResumeSession] = useState<StoredSession | null>(null);
  const [results, setResults] = useState<SessionResult | null>(null);

  const [sessionLength, setSessionLength] = useState<number | null>(() => {
    return loadSettings()?.sessionLength ?? DEFAULT_SESSION_LENGTH;
  });
  const [selectedAnimeIds, setSelectedAnimeIds] = useState<string[]>(() => {
    return loadSettings()?.selectedAnimeIds ?? [];
  });

  useEffect(() => {
    const handler = () => {
      setRoutePath(readInitialRoute());
    };
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);

  useEffect(() => {
    loadDataset()
      .then((data) => {
        if (!data.anime.length || !data.questions.length) {
          throw new Error("Датасет пуст. Проверьте /public/data.");
        }

        const seenIds = new Set(loadSeenIds());
        let effectiveQuestions = data.questions;
        if (seenIds.size > 0) {
          const filtered = data.questions.filter((question) => !seenIds.has(question.id));
          if (filtered.length > 0) {
            effectiveQuestions = filtered;
          } else {
            clearSeenIds();
            effectiveQuestions = data.questions;
          }
        }

        const prepared = { ...data, questions: effectiveQuestions };
        setDataset(prepared);

        const playableIds = getPlayableAnime(prepared).map((item) => item.id);
        const baseSelected = sanitizeSelectedAnimeIds(playableIds, selectedAnimeIds);
        setSelectedAnimeIds(baseSelected);

        if (routePath === "/game/frame") {
          const stored = loadSession();
          if (stored?.active) {
            const storedSelected = sanitizeSelectedAnimeIds(
              playableIds,
              stored.selectedAnimeIds
            );
            const filteredForSession = filterDatasetByAnimeIds(prepared, storedSelected);
            if (
              filteredForSession.questions.length > 0 &&
              stored.questionsCount === filteredForSession.questions.length
            ) {
              setSelectedAnimeIds(storedSelected);
              setSessionLength(stored.sessionLength ?? sessionLength);
              setResumeSession(stored);
              setFrameView("game");
              const summary = loadLastSummary();
              if (summary) clearLastSummary();
            } else {
              clearSession();
              const summary = loadLastSummary();
              if (summary) {
                setResults(summary);
                setFrameView("results");
                clearLastSummary();
              } else {
                setFrameView("menu");
              }
            }
          } else {
            const summary = loadLastSummary();
            if (summary) {
              setResults(summary);
              setFrameView("results");
              clearLastSummary();
            } else {
              setFrameView("menu");
            }
          }
        }

        setIsLoading(false);
      })
      .catch((err) => {
        setErrorMessage(err instanceof Error ? err.message : String(err));
        setIsLoading(false);
      });
  }, []);

  const playableAnime = useMemo(() => {
    if (!dataset) return [];
    return getPlayableAnime(dataset);
  }, [dataset]);

  const playableAnimeIds = useMemo(
    () => playableAnime.map((item) => item.id),
    [playableAnime]
  );

  const effectiveSelectedAnimeIds = useMemo(
    () => sanitizeSelectedAnimeIds(playableAnimeIds, selectedAnimeIds),
    [playableAnimeIds, selectedAnimeIds]
  );

  const filteredDataset = useMemo(() => {
    if (!dataset) return null;
    return filterDatasetByAnimeIds(dataset, effectiveSelectedAnimeIds);
  }, [dataset, effectiveSelectedAnimeIds]);

  useEffect(() => {
    if (routePath === "/game/frame") return;
    if (frameView !== "game") return;

    const stored = loadSession();
    if (stored?.active) {
      const summary = finalizeSessionStats(
        createSessionStatsState({
          score: stored.score,
          streak: stored.streak,
          answered: stored.answered,
          correct: stored.correct,
          maxStreak: stored.maxStreak ?? stored.streak ?? 0,
          totalAnswerMs: stored.totalAnswerMs ?? 0,
          recentAnswers: stored.recentAnswers ?? [],
        }),
        stored.sessionLength,
        "exit"
      );
      clearSession();
      saveLastSummary(summary);
      setResults(summary);
      setFrameView("results");
      setResumeSession(null);
    }
  }, [routePath, frameView]);

  if (isLoading) {
    return (
      <div className="app">
        <section className="panel">
          <div className="title">Загрузка…</div>
        </section>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="app">
        <section className="panel">
          <h1 className="title">Не удалось загрузить датасет</h1>
          <p>{errorMessage}</p>
          <p>
            Проверьте файлы <code>/public/data/anime.json</code> и{" "}
            <code>/public/data/questions.json</code>. Также смотрите README.md.
          </p>
        </section>
      </div>
    );
  }

  if (!dataset || !filteredDataset) {
    return null;
  }

  return (
    <div className="app">
      {routePath === "/" && (
        <Home
          onOpenFrameMode={() => {
            setFrameView("menu");
            navigate("/game/frame");
          }}
          onOpenOpeningMode={() => navigate("/game/opening")}
          onOpenTierList={() => navigate("/tier-list")}
        />
      )}

      {routePath === "/game/frame" && (
        <>
          {frameView === "menu" && (
            <Menu
              defaultLength={sessionLength}
              defaultSelectedAnimeIds={effectiveSelectedAnimeIds}
              titles={playableAnime}
              onBack={() => navigate("/")}
              onStart={handleStart}
            />
          )}

          {frameView === "game" && (
            <>
              {filteredDataset.questions.length > 0 ? (
                <Game
                  anime={filteredDataset.anime}
                  questions={filteredDataset.questions}
                  sessionLength={sessionLength}
                  selectedAnimeIds={effectiveSelectedAnimeIds}
                  resumeSession={resumeSession}
                  onComplete={handleComplete}
                  onExit={handleExit}
                />
              ) : (
                <section className="panel">
                  <h1 className="title">Нет вопросов для выбранного набора</h1>
                  <p>
                    Измените фильтр произведений или сбросьте выбор, чтобы
                    начать игру.
                  </p>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => setFrameView("menu")}
                  >
                    К настройкам
                  </button>
                </section>
              )}
            </>
          )}

          {frameView === "results" && results && (
            <Results
              score={results.score}
              streak={results.streak}
              maxStreak={results.maxStreak}
              answered={results.answered}
              correct={results.correct}
              wrong={results.wrong}
              accuracy={results.accuracy}
              averageAnswerMs={results.averageAnswerMs}
              recentAnswers={results.recentAnswers}
              endedBy={results.endedBy}
              onMenu={handleMenu}
              onReplay={() =>
                handleStart({
                  length: results.sessionLength,
                  selectedAnimeIds: effectiveSelectedAnimeIds,
                })
              }
            />
          )}
        </>
      )}

      {routePath === "/game/opening" && (
        <RoutePlaceholder
          badge="Режим: опенинг"
          title="Угадай аниме по опенингу"
          description="Маршрут добавлен. Игровая логика и обработка аудио будут подключены в следующей итерации."
          onBack={() => navigate("/")}
          actionLabel="К режиму по кадру"
          onAction={() => {
            setFrameView("menu");
            navigate("/game/frame");
          }}
        />
      )}

      {routePath === "/tier-list" && (
        <RoutePlaceholder
          badge="Раздел: тир-лист"
          title="Тир-лист"
          description="Страница добавлена как заглушка. Здесь появится управление тир-листом и сохраненными списками."
          onBack={() => navigate("/")}
          actionLabel="К режимам игры"
          onAction={() => navigate("/")}
        />
      )}
    </div>
  );

  function handleStart(config: StartConfig) {
    const sanitizedSelected = sanitizeSelectedAnimeIds(
      playableAnimeIds,
      config.selectedAnimeIds
    );
    setSelectedAnimeIds(sanitizedSelected);
    setSessionLength(config.length);
    saveSettings({
      sessionLength: config.length,
      selectedAnimeIds: sanitizedSelected,
    });
    clearLastSummary();
    setResumeSession(null);
    setResults(null);
    setFrameView("game");
    if (routePath !== "/game/frame") {
      navigate("/game/frame");
    }
  }

  function handleComplete(result: SessionResult) {
    clearSession();
    saveLastSummary(result);
    setResumeSession(null);
    setResults(result);
    setFrameView("results");
    if (routePath !== "/game/frame") {
      navigate("/game/frame", true);
    }
  }

  function handleExit(result: SessionResult) {
    clearSession();
    saveLastSummary(result);
    setResumeSession(null);
    setResults(result);
    setFrameView("results");
    if (routePath !== "/game/frame") {
      navigate("/game/frame", true);
    }
  }

  function handleMenu() {
    clearSession();
    clearLastSummary();
    setResults(null);
    setResumeSession(null);
    setFrameView("menu");
    navigate("/");
  }

  function navigate(path: AppRoute, replace = false) {
    if (typeof window === "undefined") return;
    if (window.location.pathname === path) return;
    if (replace) {
      window.history.replaceState({}, "", path);
    } else {
      window.history.pushState({}, "", path);
    }
    setRoutePath(normalizeRoute(path));
  }
}

