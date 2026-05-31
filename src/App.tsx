import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import AuthGate from "./components/AuthGate";
import type { SessionResult } from "./components/Game";
import Home from "./components/Home";
import Menu from "./components/Menu";
import ProfileMenu from "./components/ProfileMenu";
import Results from "./components/Results";
import AvatarImage from "./components/AvatarImage";

const Game = lazy(() => import("./components/Game"));
const Multiplayer = lazy(() => import("./components/Multiplayer"));
const TierList = lazy(() => import("./components/TierList"));
const OpeningMode = lazy(() => import("./components/OpeningMode"));
const CharacterMode = lazy(() => import("./components/CharacterMode"));
const AdminPanel = lazy(() => import("./components/AdminPanel"));
import { logoutSession, restoreAuthSession, type AuthSession, type AuthUser } from "./lib/auth";
import { loadDataset, loadOpeningDataset, type Anime, type Dataset } from "./lib/data";
import {
  leaveCurrentLobby,
  resetMultiplayerClient,
  subscribeMultiplayerState,
} from "./lib/multiplayer";
import { normalizeRoute, type AppRoute } from "./lib/routes";
import {
  createSessionStatsState,
  finalizeSessionStats,
} from "./lib/session-stats";
import {
  clearLastSummary,
  clearSeenIds,
  clearSession,
  loadLastSummary,
  loadSeenIds,
  loadSession,
  loadSettings,
  saveLastSummary,
  saveSettings,
  type StoredSession,
} from "./lib/storage";
import {
  filterDatasetByAnimeIds,
  getPlayableAnime,
  sanitizeSelectedAnimeIds,
} from "./lib/title-pools";
import { i18n } from "./lib/i18n";
import {
  QUICK_FRAME_DEFAULT_DURATION_MS,
  clampQuickFrameDurationMs,
} from "./lib/quick-frame-mode";
import { clearOpeningLastSummary } from "./lib/opening-storage";

const DEFAULT_SESSION_LENGTH = 20;

type FrameViewState = "menu" | "game" | "results";

type StartConfig = {
  length: number | null;
  selectedAnimeIds: string[];
  quickFrameMode: boolean;
  quickFrameDurationMs: number;
};

function readInitialRoute(): AppRoute {
  if (typeof window === "undefined") return "/";
  return normalizeRoute(window.location.pathname || "/");
}

export default function App() {
  const t = i18n.app;
  const common = i18n.common;
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [routePath, setRoutePath] = useState<AppRoute>(readInitialRoute);
  const [openingMultiplayerAnime, setOpeningMultiplayerAnime] = useState<Anime[] | null>(
    null
  );
  const [openingMultiplayerError, setOpeningMultiplayerError] = useState<string | null>(
    null
  );
  const [frameView, setFrameView] = useState<FrameViewState>("menu");
  const [resumeSession, setResumeSession] = useState<StoredSession | null>(null);
  const [results, setResults] = useState<SessionResult | null>(null);
  const previousRouteRef = useRef<AppRoute>(readInitialRoute());

  const [sessionLength, setSessionLength] = useState<number | null>(() => {
    return loadSettings()?.sessionLength ?? DEFAULT_SESSION_LENGTH;
  });
  const [selectedAnimeIds, setSelectedAnimeIds] = useState<string[]>(() => {
    return loadSettings()?.selectedAnimeIds ?? [];
  });
  const [quickFrameMode, setQuickFrameMode] = useState<boolean>(() => {
    return loadSettings()?.quickFrameMode ?? false;
  });
  const [quickFrameDurationMs, setQuickFrameDurationMs] = useState<number>(() => {
    return clampQuickFrameDurationMs(
      loadSettings()?.quickFrameDurationMs,
      QUICK_FRAME_DEFAULT_DURATION_MS
    );
  });

  useEffect(() => {
    const handler = () => {
      setRoutePath(readInitialRoute());
    };
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);

  useEffect(() => {
    void restoreAuthSession()
      .then((session) => {
        setAuthSession(session);
      })
      .catch(() => {
        setAuthSession(null);
      })
      .finally(() => {
        setIsAuthLoading(false);
      });
  }, []);

  useEffect(() => {
    loadDataset()
      .then((data) => {
        if (!data.anime.length || !data.questions.length) {
          throw new Error(t.datasetEmptyError);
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
              setQuickFrameMode(stored.quickFrameMode ?? false);
              setQuickFrameDurationMs(
                clampQuickFrameDurationMs(
                  stored.quickFrameDurationMs,
                  QUICK_FRAME_DEFAULT_DURATION_MS
                )
              );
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

  useEffect(() => {
    const previousRoute = previousRouteRef.current;
    previousRouteRef.current = routePath;

    if (previousRoute === "/game/opening" && routePath !== "/game/opening") {
      clearOpeningLastSummary();
    }

    const wasMultiplayerRoute =
      previousRoute === "/multiplayer" || previousRoute === "/multiplayer/opening";
    const isMultiplayerRoute =
      routePath === "/multiplayer" || routePath === "/multiplayer/opening";
    if (!wasMultiplayerRoute || isMultiplayerRoute) {
      return;
    }

    if (!authSession) {
      return;
    }

    if (authSession.user.isGuest) {
      void leaveCurrentLobby().finally(() => {
        resetMultiplayerClient();
        setAuthSession(null);
      });
      return;
    }

    void leaveCurrentLobby();
  }, [routePath, authSession]);

  useEffect(() => {
    if (
      !authSession ||
      routePath === "/multiplayer" ||
      routePath === "/multiplayer/opening"
    ) {
      return;
    }
    const unsubscribe = subscribeMultiplayerState(() => {});
    return () => unsubscribe();
  }, [authSession?.user.id, routePath]);

  useEffect(() => {
    if (routePath !== "/multiplayer" && routePath !== "/multiplayer/opening") {
      return;
    }
    if (openingMultiplayerAnime || openingMultiplayerError) return;
    void loadOpeningDataset()
      .then((payload) => {
        setOpeningMultiplayerAnime(payload.anime);
      })
      .catch((error) => {
        setOpeningMultiplayerError(
          error instanceof Error ? error.message : String(error)
        );
      });
  }, [openingMultiplayerAnime, openingMultiplayerError, routePath]);

  if (isLoading || isAuthLoading) {
    return (
      <div className="app">
        <section className="panel">
          <div className="title">{t.loading}</div>
        </section>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="app">
        <section className="panel">
          <h1 className="title">{t.failedDatasetTitle}</h1>
          <p>{errorMessage}</p>
          <p>{t.failedDatasetHint}</p>
        </section>
      </div>
    );
  }

  if (!dataset || !filteredDataset) {
    return null;
  }

  if (!authSession) {
    return (
      <div className="app">
        <AuthGate onAuthenticated={setAuthSession} />
      </div>
    );
  }

  const lazyFallback = (
    <section className="panel" aria-busy="true">
      <h1 className="title">{t.loading}</h1>
    </section>
  );

  return (
    <div className="app">
      {routePath !== "/multiplayer" &&
        routePath !== "/multiplayer/opening" &&
        routePath !== "/game/frame" &&
        routePath !== "/game/opening" && (
        <header className="account">
          <button
            type="button"
            className="btn btn--ghost account__home"
            onClick={() => navigate("/")}
          >
            {common.home}
          </button>
          <div className="account__main">
            <AvatarImage
              className="account__avatar"
              avatarId={authSession.user.avatarId}
            />
            <div className="account__meta">
              <strong>{authSession.user.login ?? authSession.user.nickname}</strong>
              <span>
                {authSession.user.isGuest
                  ? common.guestAccount
                  : common.registeredAccount}
              </span>
            </div>
          </div>
          <div className="account__actions">
            <ProfileMenu
              user={authSession.user}
              onUpdated={handleUserUpdated}
              onOpenAdmin={() => navigate("/admin")}
            />
            <button type="button" className="btn" onClick={handleLogout}>
              {common.logout}
            </button>
          </div>
        </header>
      )}

      {routePath === "/" && (
        <Home
          onOpenFrameMode={() => {
            setFrameView("menu");
            navigate("/game/frame");
          }}
          onOpenOpeningMode={() => navigate("/game/opening")}
          onOpenCharacterMode={() => navigate("/game/character")}
          onOpenTierList={() => navigate("/tier-list")}
          onOpenMultiplayer={() => navigate("/multiplayer")}
        />
      )}

      {routePath === "/game/frame" && (
        <>
          {frameView === "menu" && (
            <Menu
              defaultLength={sessionLength}
              defaultSelectedAnimeIds={effectiveSelectedAnimeIds}
              defaultQuickFrameMode={quickFrameMode}
              defaultQuickFrameDurationMs={quickFrameDurationMs}
              titles={playableAnime}
              onBack={() => navigate("/")}
              onStart={handleStart}
            />
          )}

          {frameView === "game" && (
            <>
              {filteredDataset.questions.length > 0 ? (
                <Suspense fallback={lazyFallback}>
                  <Game
                    anime={filteredDataset.anime}
                    questions={filteredDataset.questions}
                    sessionLength={sessionLength}
                    selectedAnimeIds={effectiveSelectedAnimeIds}
                    quickFrameMode={quickFrameMode}
                    quickFrameDurationMs={quickFrameDurationMs}
                    resumeSession={resumeSession}
                    onComplete={handleComplete}
                    onExit={handleExit}
                  />
                </Suspense>
              ) : (
                <section className="panel">
                  <h1 className="title">{t.noQuestionsForPoolTitle}</h1>
                  <p>{t.noQuestionsForPoolDescription}</p>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => setFrameView("menu")}
                  >
                    {t.backToSettings}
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
                  quickFrameMode,
                  quickFrameDurationMs,
                })
              }
            />
          )}
        </>
      )}

      {(routePath === "/multiplayer" || routePath === "/multiplayer/opening") && (
        <>
          {!openingMultiplayerAnime && !openingMultiplayerError && (
            <section className="panel">
              <h1 className="title">{t.loading}</h1>
            </section>
          )}
          {openingMultiplayerError && (
            <section className="panel">
              <h1 className="title">{t.failedDatasetTitle}</h1>
              <p>{openingMultiplayerError}</p>
            </section>
          )}
          {openingMultiplayerAnime && (
            <Suspense fallback={lazyFallback}>
              <Multiplayer
                user={authSession.user}
                frameAnime={dataset.anime}
                openingAnime={openingMultiplayerAnime}
                onBack={() => navigate("/")}
                onLogout={handleLogout}
                onUserUpdated={handleUserUpdated}
              />
            </Suspense>
          )}
        </>
      )}

      {routePath === "/game/opening" && (
        <Suspense fallback={lazyFallback}>
          <OpeningMode onBack={() => navigate("/")} />
        </Suspense>
      )}

      {routePath === "/game/character" && (
        <Suspense fallback={lazyFallback}>
          <CharacterMode onBack={() => navigate("/")} />
        </Suspense>
      )}

      {routePath === "/tier-list" && (
        <Suspense fallback={lazyFallback}>
          <TierList />
        </Suspense>
      )}

      {routePath === "/admin" && (
        <Suspense fallback={lazyFallback}>
          <AdminPanel onBack={() => navigate("/")} />
        </Suspense>
      )}
    </div>
  );

  function handleStart(config: StartConfig) {
    const sanitizedSelected = sanitizeSelectedAnimeIds(
      playableAnimeIds,
      config.selectedAnimeIds
    );
    const clampedQuickFrameDurationMs = clampQuickFrameDurationMs(
      config.quickFrameDurationMs,
      QUICK_FRAME_DEFAULT_DURATION_MS
    );
    setSelectedAnimeIds(sanitizedSelected);
    setSessionLength(config.length);
    setQuickFrameMode(config.quickFrameMode);
    setQuickFrameDurationMs(clampedQuickFrameDurationMs);
    saveSettings({
      sessionLength: config.length,
      selectedAnimeIds: sanitizedSelected,
      quickFrameMode: config.quickFrameMode,
      quickFrameDurationMs: clampedQuickFrameDurationMs,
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

  function handleLogout() {
    logoutSession();
    resetMultiplayerClient();
    setAuthSession(null);
    clearSession();
    clearLastSummary();
    setResumeSession(null);
    setResults(null);
    setFrameView("menu");
    navigate("/");
  }

  function handleUserUpdated(updatedUser: AuthUser) {
    setAuthSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        user: updatedUser,
      };
    });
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
