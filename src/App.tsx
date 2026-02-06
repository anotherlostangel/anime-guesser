import { useEffect, useState } from "react";
import { loadDataset, type Dataset } from "./lib/data";
import Menu from "./components/Menu";
import Game, { type SessionResult } from "./components/Game";
import Results from "./components/Results";
import {
  clearSession,
  clearSeenIds,
  loadSession,
  loadSeenIds,
  loadSettings,
  saveSettings,
  type StoredSession,
} from "./lib/storage";

const DEFAULT_SESSION_LENGTH = 20;

type ViewState = "loading" | "error" | "menu" | "game" | "results";

export default function App() {
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [view, setView] = useState<ViewState>("loading");
  const [routePath, setRoutePath] = useState<string>(() => {
    if (typeof window === "undefined") return "/";
    return window.location.pathname || "/";
  });
  const [resumeSession, setResumeSession] = useState<StoredSession | null>(null);
  const [results, setResults] = useState<SessionResult | null>(null);

  const [sessionLength, setSessionLength] = useState<number | null>(() => {
    return loadSettings()?.sessionLength ?? DEFAULT_SESSION_LENGTH;
  });

  useEffect(() => {
    loadDataset()
      .then((data) => {
        if (!data.anime.length || !data.questions.length) {
          throw new Error("Датасет пуст. Проверьте /public/data.");
        }
        const seenIds = new Set(loadSeenIds());
        let effectiveQuestions = data.questions;
        if (seenIds.size > 0) {
          const filtered = data.questions.filter(
            (question) => !seenIds.has(question.id)
          );
          if (filtered.length > 0) {
            effectiveQuestions = filtered;
          } else {
            clearSeenIds();
            effectiveQuestions = data.questions;
          }
        }

        const prepared = { ...data, questions: effectiveQuestions };
        setDataset(prepared);

        const stored = loadSession();
        const isPlayRoute = routePath.startsWith("/play");
        if (
          stored &&
          stored.active &&
          stored.questionsCount === prepared.questions.length &&
          isPlayRoute
        ) {
          setResumeSession(stored);
          setSessionLength(stored.sessionLength ?? sessionLength);
          setView("game");
        } else if (isPlayRoute) {
          clearSession();
          setView("game");
        } else {
          setView("menu");
          navigate("/", true);
        }
      })
      .catch((err) => {
        setErrorMessage(err instanceof Error ? err.message : String(err));
        setView("error");
      });
  }, []);

  useEffect(() => {
    const handler = () => {
      setRoutePath(window.location.pathname || "/");
    };
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);

  useEffect(() => {
    if (!dataset) return;
    const isPlayRoute = routePath.startsWith("/play");
    if (!isPlayRoute && view !== "menu" && view !== "loading") {
      setView("menu");
    }
    if (isPlayRoute && view === "menu") {
      setView("game");
    }
  }, [routePath, dataset, view]);

  function handleStart(length: number | null) {
    setSessionLength(length);
    saveSettings({ sessionLength: length });
    setResumeSession(null);
    setResults(null);
    setView("game");
    navigate("/play");
  }

  function handleComplete(result: SessionResult) {
    clearSession();
    setResults(result);
    setView("results");
  }

  if (view === "loading") {
    return (
      <div className="app">
        <section className="panel">
          <div className="title">Загрузка…</div>
        </section>
      </div>
    );
  }

  if (view === "error") {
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

  if (!dataset) {
    return null;
  }

  return (
    <div className="app">
      {view === "menu" && (
        <Menu defaultLength={sessionLength} onStart={handleStart} />
      )}

      {view === "game" && (
        <Game
          anime={dataset.anime}
          questions={dataset.questions}
          sessionLength={sessionLength}
          resumeSession={resumeSession}
          onComplete={handleComplete}
          onMenu={handleMenu}
        />
      )}

      {view === "results" && results && (
        <Results
          score={results.score}
          streak={results.streak}
          answered={results.answered}
          correct={results.correct}
          accuracy={results.accuracy}
          onMenu={handleMenu}
          onReplay={() => handleStart(results.sessionLength)}
        />
      )}
    </div>
  );

  function handleMenu() {
    clearSession();
    setResults(null);
    setResumeSession(null);
    setView("menu");
    navigate("/");
  }

  function navigate(path: string, replace = false) {
    if (typeof window === "undefined") return;
    if (window.location.pathname === path) return;
    if (replace) {
      window.history.replaceState({}, "", path);
    } else {
      window.history.pushState({}, "", path);
    }
    setRoutePath(path);
  }
}
