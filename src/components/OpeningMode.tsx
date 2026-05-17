import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Header from "./Header";
import OptionButtons from "./OptionButtons";
import Results from "./Results";
import { type Anime, type OpeningQuestion, loadOpeningDataset } from "../lib/data";
import { makeDeck, makeSeed, pickOptions } from "../lib/game";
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
  type ClipStartMode,
  clearOpeningLastSummary,
  loadOpeningLastSummary,
  loadOpeningSettings,
  loadOpeningVolumePercent,
  saveOpeningLastSummary,
  saveOpeningSettings,
  saveOpeningVolumePercent,
} from "../lib/opening-storage";
import { sanitizeSelectedAnimeIds } from "../lib/title-pools";
import { clearSession } from "../lib/storage";
import { i18n } from "../lib/i18n";

type OpeningModeProps = {
  onBack: () => void;
};

type OpeningView = "menu" | "game" | "results";

type OpeningConfig = {
  sessionLength: number | null;
  selectedAnimeIds: string[];
  withVideo: boolean;
  clipStartMode: ClipStartMode;
  clipDurationSec: number;
  videoSound: boolean;
};

const DEFAULT_SESSION_LENGTH = 20;
const DEFAULT_CLIP_DURATION_SEC = 5;
const OPENING_LENGTH_PRESETS = [50, 100];

export default function OpeningMode({ onBack }: OpeningModeProps) {
  const [dataset, setDataset] = useState<{ anime: Anime[]; questions: OpeningQuestion[] } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const settings = loadOpeningSettings();
  const [sessionLength, setSessionLength] = useState<number | null>(
    settings?.sessionLength ?? DEFAULT_SESSION_LENGTH
  );
  const [selectedAnimeIds, setSelectedAnimeIds] = useState<string[]>(
    settings?.selectedAnimeIds ?? []
  );
  const [withVideo, setWithVideo] = useState<boolean>(settings?.withVideo ?? false);
  const [clipStartMode, setClipStartMode] = useState<ClipStartMode>(
    settings?.clipStartMode ?? "from_start"
  );
  const [clipDurationSec, setClipDurationSec] = useState<number>(
    Math.max(1, Math.min(60, settings?.clipDurationSec ?? DEFAULT_CLIP_DURATION_SEC))
  );
  const [videoSound, setVideoSound] = useState<boolean>(settings?.videoSound ?? true);
  const [volumePercent, setVolumePercent] = useState<number>(() => loadOpeningVolumePercent());

  const [view, setView] = useState<OpeningView>("menu");
  const [result, setResult] = useState<SessionResult | null>(null);

  useEffect(() => {
    loadOpeningDataset()
      .then((payload) => {
        setDataset(payload);
        setIsLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        setIsLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!dataset) return;
    const allIds = dataset.anime.map((item) => item.id);
    setSelectedAnimeIds((current) => sanitizeSelectedAnimeIds(allIds, current));
  }, [dataset]);

  useEffect(() => {
    const summary = loadOpeningLastSummary();
    if (!summary) return;
    setResult(summary);
    setView("results");
    clearOpeningLastSummary();
  }, []);

  useEffect(() => {
    saveOpeningVolumePercent(volumePercent);
  }, [volumePercent]);

  const filteredDataset = useMemo(() => {
    if (!dataset) return null;
    const selected = new Set(selectedAnimeIds);
    const anime = dataset.anime.filter((item) => selected.has(item.id));
    const animeSet = new Set(anime.map((item) => item.id));
    const questions = dataset.questions.filter((item) => animeSet.has(item.correctAnimeId));
    return { anime, questions };
  }, [dataset, selectedAnimeIds]);

  if (isLoading) {
    return (
      <section className="panel">
        <h1 className="title">Загрузка режима опенингов...</h1>
      </section>
    );
  }

  if (error || !dataset || !filteredDataset) {
    return (
      <section className="panel">
        <h1 className="title">Не удалось загрузить режим опенингов</h1>
        <p>{error ?? "Нет данных"}</p>
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          {i18n.common.home}
        </button>
      </section>
    );
  }

  const handleStart = (config: OpeningConfig) => {
    clearSession();
    clearOpeningLastSummary();
    saveOpeningSettings({
      sessionLength: config.sessionLength,
      selectedAnimeIds: config.selectedAnimeIds,
      withVideo: config.withVideo,
      clipStartMode: config.clipStartMode,
      clipDurationSec: config.clipDurationSec,
      videoSound: config.videoSound,
    });
    setSessionLength(config.sessionLength);
    setSelectedAnimeIds(config.selectedAnimeIds);
    setWithVideo(config.withVideo);
    setClipStartMode(config.clipStartMode);
    setClipDurationSec(config.clipDurationSec);
    setVideoSound(config.videoSound);
    setResult(null);
    setView("game");
  };

  const handleComplete = (summary: SessionResult) => {
    saveOpeningLastSummary(summary);
    setResult(summary);
    setView("results");
  };

  const handleExit = (summary: SessionResult) => {
    saveOpeningLastSummary(summary);
    setResult(summary);
    setView("results");
  };

  const handleResultsHome = () => {
    clearOpeningLastSummary();
    setResult(null);
    onBack();
  };

  if (view === "menu") {
    return (
      <OpeningMenu
        anime={dataset.anime}
        selectedAnimeIds={selectedAnimeIds}
        sessionLength={sessionLength}
        withVideo={withVideo}
        clipStartMode={clipStartMode}
        clipDurationSec={clipDurationSec}
        videoSound={videoSound}
        onBack={onBack}
        onStart={handleStart}
      />
    );
  }

  if (view === "results" && result) {
    return (
      <Results
        score={result.score}
        streak={result.streak}
        maxStreak={result.maxStreak}
        answered={result.answered}
        correct={result.correct}
        wrong={result.wrong}
        accuracy={result.accuracy}
        averageAnswerMs={result.averageAnswerMs}
        recentAnswers={result.recentAnswers}
        endedBy={result.endedBy}
        onMenu={handleResultsHome}
        onReplay={() =>
          handleStart({
            sessionLength,
            selectedAnimeIds,
            withVideo,
            clipStartMode,
            clipDurationSec,
            videoSound,
          })
        }
      />
    );
  }

  if (filteredDataset.questions.length === 0) {
    return (
      <section className="panel">
        <h1 className="title">Нет вопросов для выбранных тайтлов</h1>
        <button type="button" className="btn btn--ghost" onClick={() => setView("menu")}>
          Назад к настройкам
        </button>
      </section>
    );
  }

  return (
    <OpeningGame
      anime={filteredDataset.anime}
      questions={filteredDataset.questions}
      sessionLength={sessionLength}
      selectedAnimeIds={selectedAnimeIds}
      withVideo={withVideo}
      clipStartMode={clipStartMode}
      clipDurationSec={clipDurationSec}
      videoSound={videoSound}
      volumePercent={volumePercent}
      onVolumeChange={setVolumePercent}
      onComplete={handleComplete}
      onExit={handleExit}
    />
  );
}

type OpeningMenuProps = {
  anime: Anime[];
  selectedAnimeIds: string[];
  sessionLength: number | null;
  withVideo: boolean;
  clipStartMode: ClipStartMode;
  clipDurationSec: number;
  videoSound: boolean;
  onBack: () => void;
  onStart: (config: OpeningConfig) => void;
};

function OpeningMenu({
  anime,
  selectedAnimeIds,
  sessionLength,
  withVideo,
  clipStartMode,
  clipDurationSec,
  videoSound,
  onBack,
  onStart,
}: OpeningMenuProps) {
  const menuT = i18n.menu;
  const [length, setLength] = useState<number | null>(sessionLength);
  const [customInput, setCustomInput] = useState<string>(
    sessionLength && !OPENING_LENGTH_PRESETS.includes(sessionLength)
      ? String(sessionLength)
      : ""
  );
  const [selected, setSelected] = useState<string[]>(selectedAnimeIds);
  const [videoEnabled, setVideoEnabled] = useState<boolean>(withVideo);
  const [startMode, setStartMode] = useState<ClipStartMode>(clipStartMode);
  const [durationSec, setDurationSec] = useState<number>(clipDurationSec);
  const [videoHasSound, setVideoHasSound] = useState<boolean>(videoSound);

  useEffect(() => setSelected(selectedAnimeIds), [selectedAnimeIds]);
  useEffect(() => {
    setLength(sessionLength);
    setCustomInput(
      sessionLength && !OPENING_LENGTH_PRESETS.includes(sessionLength)
        ? String(sessionLength)
        : ""
    );
  }, [sessionLength]);

  const parsedCustom = useMemo(() => {
    const num = Number.parseInt(customInput, 10);
    return Number.isFinite(num) && num > 0 ? num : null;
  }, [customInput]);

  const sortedAnime = useMemo(
    () =>
      anime
        .slice()
        .sort((left, right) =>
          left.titleRu.localeCompare(right.titleRu, "ru", { sensitivity: "base" })
        ),
    [anime]
  );
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const canStart = selected.length > 0 && (length === null || length > 0);

  function handlePreset(value: number) {
    setLength(value);
    setCustomInput("");
  }

  function handleCustomChange(value: string) {
    setCustomInput(value);
    if (value.trim().length === 0) return;
    const next = Number.parseInt(value, 10);
    if (Number.isFinite(next) && next > 0) {
      setLength(next);
    }
  }

  function handleUnlimited() {
    setLength(null);
    setCustomInput("");
  }

  const toggleTitle = (animeId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(animeId)) {
        next.delete(animeId);
      } else {
        next.add(animeId);
      }
      return Array.from(next);
    });
  };

  return (
    <section className="panel menu">
      <div className="menu__badge">Режим: опенинг</div>
      <h1 className="title">Настройки игры по опенингам</h1>

      <div className="menu__section">
        <div className="menu__label">{menuT.cardsCountLabel}</div>
        <div className="menu__presets">
          <div className="menu__input-wrap">
            <input
              id="opening-custom-count"
              className="menu__input menu__input--inline"
              inputMode="numeric"
              placeholder="30"
              value={customInput}
              onChange={(event) => handleCustomChange(event.target.value)}
              aria-label={menuT.customCountAria}
            />
          </div>
          {OPENING_LENGTH_PRESETS.map((preset) => (
            <button
              key={`opening-length-${preset}`}
              type="button"
              className={length === preset ? "chip chip--active" : "chip"}
              onClick={() => handlePreset(preset)}
            >
              {preset}
            </button>
          ))}
          <button
            type="button"
            className={length === null ? "chip chip--active" : "chip"}
            onClick={handleUnlimited}
          >
            {menuT.unlimited}
          </button>
        </div>
        {customInput.length > 0 && !parsedCustom && (
          <div className="menu__hint">{menuT.customValueInvalid}</div>
        )}
      </div>

      <div className="menu__section">
        <div className="menu__label">Режим фрагмента</div>
        <label className="menu__title-item">
          <input
            type="checkbox"
            checked={videoEnabled}
            onChange={(event) => setVideoEnabled(event.target.checked)}
          />
          <span>С видео</span>
        </label>
        <label className="menu__title-item">
          <input
            type="checkbox"
            checked={videoHasSound}
            disabled={!videoEnabled}
            onChange={(event) => setVideoHasSound(event.target.checked)}
          />
          <span>Звук видео</span>
        </label>
        <div className="menu__presets">
          <button
            type="button"
            className={startMode === "from_start" ? "chip chip--active" : "chip"}
            onClick={() => setStartMode("from_start")}
          >
            Старт с начала
          </button>
          <button
            type="button"
            className={startMode === "random" ? "chip chip--active" : "chip"}
            onClick={() => setStartMode("random")}
          >
            Случайный отрезок
          </button>
        </div>
        <div className="menu__presets">
          {[3, 5, 10].map((preset) => (
            <button
              key={`opening-duration-${preset}`}
              type="button"
              className={durationSec === preset ? "chip chip--active" : "chip"}
              onClick={() => setDurationSec(preset)}
            >
              {preset} сек
            </button>
          ))}
          <input
            className="menu__input menu__input--inline"
            type="number"
            min={1}
            max={60}
            value={durationSec}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (!Number.isFinite(parsed)) return;
              setDurationSec(Math.max(1, Math.min(60, Math.round(parsed))));
            }}
          />
        </div>
      </div>

      <div className="menu__section">
        <div className="menu__label">Набор тайтлов</div>
        <div className="menu__presets">
          <button type="button" className="chip" onClick={() => setSelected(sortedAnime.map((item) => item.id))}>
            Выбрать все
          </button>
          <button type="button" className="chip" onClick={() => setSelected([])}>
            Снять все
          </button>
        </div>
        <div className="menu__titles">
          {sortedAnime.map((item) => (
            <label key={item.id} className="menu__title-item">
              <input
                type="checkbox"
                checked={selectedSet.has(item.id)}
                onChange={() => toggleTitle(item.id)}
              />
              <span>{item.titleRu}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="menu__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          {i18n.common.home}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={!canStart}
          onClick={() =>
            onStart({
              sessionLength: length,
              selectedAnimeIds: selected,
              withVideo: videoEnabled,
              clipStartMode: startMode,
              clipDurationSec: durationSec,
              videoSound: videoHasSound,
            })
          }
        >
          Начать
        </button>
      </div>
    </section>
  );
}

type OpeningGameProps = {
  anime: Anime[];
  questions: OpeningQuestion[];
  sessionLength: number | null;
  selectedAnimeIds: string[];
  withVideo: boolean;
  clipStartMode: ClipStartMode;
  clipDurationSec: number;
  videoSound: boolean;
  volumePercent: number;
  onVolumeChange: (value: number) => void;
  onComplete: (result: SessionResult) => void;
  onExit: (result: SessionResult) => void;
};

function OpeningGame({
  anime,
  questions,
  sessionLength,
  withVideo,
  clipStartMode,
  clipDurationSec,
  volumePercent,
  onVolumeChange,
  onComplete,
  onExit,
  videoSound,
}: OpeningGameProps) {
  const [deckSeed, setDeckSeed] = useState<number>(makeSeed());
  const [deckPos, setDeckPos] = useState<number>(0);
  const [stats, setStats] = useState<SessionStatsState>(() =>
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
  const [options, setOptions] = useState<Anime[]>([]);
  const [showOptions, setShowOptions] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showResult, setShowResult] = useState(false);
  const [mediaStatus, setMediaStatus] = useState<"loading" | "ready" | "error">("loading");
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [mediaRetryTick, setMediaRetryTick] = useState(0);
  const [isMediaPaused, setIsMediaPaused] = useState(false);
  const [mediaProgress, setMediaProgress] = useState(0);
  const normalizedVolume = Math.max(0, Math.min(100, volumePercent)) / 100;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const clipStopTimerRef = useRef<number | null>(null);
  const clipStartSecRef = useRef<number>(0);
  const questionShownAtRef = useRef<number>(performance.now());
  const lastCorrectOptionIndexRef = useRef<number | null>(null);

  const questionCount = questions.length;
  const questionAnimeIds = useMemo(
    () => questions.map((item) => item.correctAnimeId),
    [questions]
  );
  const animeIds = useMemo(() => anime.map((item) => item.id), [anime]);
  const animeById = useMemo(() => {
    const map = new Map<string, Anime>();
    for (const item of anime) {
      map.set(item.id, item);
    }
    return map;
  }, [anime]);

  const deck = useMemo(
    () =>
      makeDeck(questionCount, deckSeed, {
        getKey: (index) => questionAnimeIds[index] ?? "",
      }),
    [deckSeed, questionAnimeIds, questionCount]
  );
  const safeDeckPos = deckPos >= deck.length ? 0 : deckPos;
  const questionIndex = deck[safeDeckPos] ?? 0;
  const question = questions[questionIndex];

  const selectedIsCorrect =
    showResult && selectedId !== null && question
      ? isCorrectAnswerId(selectedId, question.correctAnimeId)
      : null;
  const revealCorrectId =
    showResult && selectedIsCorrect === false && question
      ? question.correctAnimeId
      : null;

  const clearClipStopTimer = useCallback(() => {
    if (clipStopTimerRef.current !== null) {
      window.clearTimeout(clipStopTimerRef.current);
      clipStopTimerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    clearClipStopTimer();
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute("src");
      videoRef.current.load();
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
    }
  }, [clearClipStopTimer]);

  const toggleMediaPlayback = useCallback(() => {
    if (mediaStatus !== "ready") return;
    const useVideo = withVideo && Boolean(question?.video);
    const mediaEl = useVideo ? videoRef.current : audioRef.current;
    if (!mediaEl) return;
    if (mediaEl.paused || mediaEl.ended) {
      const playPromise = mediaEl.play();
      if (playPromise && typeof playPromise.then === "function") {
        void playPromise.catch(() => {});
      }
    } else {
      // Пользователь поставил паузу — отменяем авто-стоп клипа,
      // чтобы при возобновлении плеер не дёрнулся pause() мгновенно.
      clearClipStopTimer();
      mediaEl.pause();
    }
  }, [clearClipStopTimer, mediaStatus, question, withVideo]);

  const replayClip = useCallback(() => {
    if (!question) return;
    const useVideo = withVideo && Boolean(question.video);
    const mediaEl = useVideo ? videoRef.current : audioRef.current;
    if (!mediaEl) return;

    const clipSeconds = Math.max(1, Math.min(60, clipDurationSec));
    mediaEl.pause();
    try {
      mediaEl.currentTime = clipStartSecRef.current;
    } catch {
      mediaEl.currentTime = 0;
    }
    const playPromise = mediaEl.play();
    if (playPromise && typeof playPromise.then === "function") {
      void playPromise.catch(() => {});
    }
    clearClipStopTimer();
    clipStopTimerRef.current = window.setTimeout(() => {
      mediaEl.pause();
    }, clipSeconds * 1000);
  }, [clearClipStopTimer, clipDurationSec, question, withVideo]);

  useEffect(() => {
    return () => {
      stopPlayback();
    };
  }, [stopPlayback]);

  useEffect(() => {
    if (mediaStatus !== "ready" || !question) return;
    let frameId = 0;
    const useVideo = withVideo && Boolean(question.video);
    const clipSeconds = Math.max(1, Math.min(60, clipDurationSec));
    const tick = () => {
      const mediaEl = useVideo ? videoRef.current : audioRef.current;
      if (mediaEl) {
        const elapsed = mediaEl.currentTime - clipStartSecRef.current;
        const ratio = Math.max(0, Math.min(1, elapsed / clipSeconds));
        setMediaProgress(ratio);
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [mediaStatus, question?.id, withVideo, clipDurationSec]);

  // Prefetch следующего опенинга: создаём в памяти media-элемент с тем же
  // url, что Player откроет на следующем раунде. Браузер начнёт качать в
  // HTTP-кэш — когда придёт время играть, данные уже есть.
  useEffect(() => {
    if (!question) return;
    const nextPos = safeDeckPos + 1;
    if (nextPos >= deck.length) return;
    const nextIndex = deck[nextPos];
    const nextQuestion = questions[nextIndex];
    if (!nextQuestion) return;
    const useVideo = withVideo && Boolean(nextQuestion.video);
    const src = useVideo ? nextQuestion.video : nextQuestion.audio;
    if (!src) return;
    const el = useVideo
      ? document.createElement("video")
      : document.createElement("audio");
    el.preload = useVideo ? "metadata" : "auto";
    el.muted = true;
    el.src = src;
    el.load();
    return () => {
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        // ignore
      }
    };
  }, [question?.id, safeDeckPos, deck, questions, withVideo]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = normalizedVolume;
    }
    if (audioRef.current) {
      audioRef.current.volume = normalizedVolume;
    }
  }, [normalizedVolume]);

  useEffect(() => {
    if (!question) return;
    const optionIds = pickOptions(question.correctAnimeId, animeIds, {
      previousCorrectIndex: lastCorrectOptionIndexRef.current,
    });
    lastCorrectOptionIndexRef.current = optionIds.indexOf(question.correctAnimeId);
    const optionItems = optionIds
      .map((id) => animeById.get(id))
      .filter((item): item is Anime => Boolean(item));
    setOptions(optionItems);
    setShowOptions(false);
    setSelectedId(null);
    setShowResult(false);
  }, [animeById, animeIds, question?.id]);

  useEffect(() => {
    if (!question) return;
    stopPlayback();

    const useVideo = withVideo && Boolean(question.video);
    const mediaEl = useVideo ? videoRef.current : audioRef.current;
    const mediaSrc = useVideo ? question.video : question.audio;
    if (!mediaEl || !mediaSrc) {
      setMediaStatus("error");
      setMediaError("Не удалось загрузить фрагмент.");
      return;
    }

    let active = true;
    setMediaStatus("loading");
    setMediaError(null);
    setIsMediaPaused(false);
    setMediaProgress(0);
    mediaEl.currentTime = 0;
    mediaEl.src = mediaSrc;
    mediaEl.preload = "auto";
    mediaEl.volume = normalizedVolume;
    mediaEl.muted = useVideo ? !videoSound : false;

    const onLoaded = () => {
      if (!active) return;
      const duration = Number.isFinite(mediaEl.duration)
        ? mediaEl.duration
        : Number(question.durationSec || 0);
      const clipSeconds = Math.max(1, Math.min(60, clipDurationSec));
      const maxStart = Math.max(0, duration - clipSeconds);
      const start =
        clipStartMode === "random" && maxStart > 0
          ? Math.random() * maxStart
          : 0;
      clipStartSecRef.current = start;

      try {
        mediaEl.currentTime = start;
      } catch {
        mediaEl.currentTime = 0;
      }

      const playPromise = mediaEl.play();
      if (playPromise && typeof playPromise.then === "function") {
        void playPromise.catch(() => {});
      }

      questionShownAtRef.current = performance.now();
      setMediaStatus("ready");
      clearClipStopTimer();
      clipStopTimerRef.current = window.setTimeout(() => {
        mediaEl.pause();
      }, clipSeconds * 1000);
    };

    const onError = () => {
      if (!active) return;
      setMediaStatus("error");
      setMediaError("Не удалось воспроизвести фрагмент.");
    };

    const onPlay = () => {
      if (!active) return;
      setIsMediaPaused(false);
    };
    const onPause = () => {
      if (!active) return;
      setIsMediaPaused(true);
    };

    mediaEl.addEventListener("loadedmetadata", onLoaded);
    mediaEl.addEventListener("error", onError);
    mediaEl.addEventListener("play", onPlay);
    mediaEl.addEventListener("pause", onPause);
    mediaEl.load();

    return () => {
      active = false;
      mediaEl.removeEventListener("loadedmetadata", onLoaded);
      mediaEl.removeEventListener("error", onError);
      mediaEl.removeEventListener("play", onPlay);
      mediaEl.removeEventListener("pause", onPause);
      mediaEl.pause();
      clearClipStopTimer();
    };
  }, [
    clearClipStopTimer,
    clipDurationSec,
    clipStartMode,
    mediaRetryTick,
    question?.id,
    question?.audio,
    question?.video,
    question?.durationSec,
    stopPlayback,
    videoSound,
    withVideo,
  ]);

  const finalizeAnswer = useCallback(
    (animeId: string) => {
      if (showResult || !question) return;
      setShowOptions(true);
      setSelectedId(animeId);
      setShowResult(true);

      const elapsedMs = Math.max(0, Math.round(performance.now() - questionShownAtRef.current));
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
    [animeById, question, showResult]
  );

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
      if (!question) return;

      if (event.code === "Space") {
        event.preventDefault();
        if (showResult) {
          handleNext();
        } else if (!showOptions && mediaStatus === "ready") {
          setShowOptions(true);
        }
      }

      if (!showResult && showOptions && event.key >= "1" && event.key <= "4") {
        const index = Number(event.key) - 1;
        const option = options[index];
        if (option) {
          finalizeAnswer(option.id);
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
      </section>
    );
  }

  const score = stats.score;
  const answered = stats.answered;
  const correct = stats.correct;
  const accuracy = computeAccuracyPercent(correct, answered);

  function handleNext() {
    if (!showResult) return;
    if (sessionLength && answered >= sessionLength) {
      onComplete(finalizeSessionStats(stats, sessionLength, "completed"));
      return;
    }

    if (safeDeckPos + 1 >= deck.length) {
      setDeckSeed(makeSeed());
      setDeckPos(0);
    } else {
      setDeckPos(safeDeckPos + 1);
    }
  }

  function handleExit() {
    onExit(finalizeSessionStats(stats, sessionLength, "exit"));
  }

  const showVideo = withVideo && Boolean(question.video);

  return (
    <section className="game game--opening">
      <div className="game__layout">
        <aside className="game__sidebar">
          <Header
            score={score}
            answered={answered}
            accuracy={accuracy}
            sessionLength={sessionLength}
            streak={stats.streak}
          />
          <div className="game__volume" aria-label="Громкость воспроизведения">
            <label htmlFor="opening-volume" className="game__volume-label">
              Громкость
            </label>
            <div className="game__volume-row">
              <input
                id="opening-volume"
                className="game__volume-range"
                type="range"
                min={0}
                max={100}
                step={1}
                value={volumePercent}
                onChange={(event) => onVolumeChange(Number(event.target.value))}
              />
              <span className="game__volume-value">{volumePercent}%</span>
            </div>
          </div>
          <button
            type="button"
            className="btn game__replay"
            onClick={replayClip}
            disabled={mediaStatus !== "ready"}
          >
            Повторить фрагмент
          </button>
          <button type="button" className="btn btn--ghost game__exit" onClick={handleExit}>
            Выйти
          </button>
        </aside>

        <div className="game__main">
          <div
            className={`game__frame${
              mediaStatus === "ready" ? " game__frame--clickable" : ""
            }`}
            aria-live="polite"
            onClick={mediaStatus === "ready" ? toggleMediaPlayback : undefined}
            role={mediaStatus === "ready" ? "button" : undefined}
            tabIndex={mediaStatus === "ready" ? 0 : undefined}
            onKeyDown={
              mediaStatus === "ready"
                ? (event) => {
                    if (event.code === "Space" || event.key === "Enter") {
                      event.preventDefault();
                      toggleMediaPlayback();
                    }
                  }
                : undefined
            }
            aria-label={
              mediaStatus === "ready"
                ? isMediaPaused
                  ? "Возобновить воспроизведение"
                  : "Поставить на паузу"
                : undefined
            }
          >
            {showVideo && (
              <video
                ref={videoRef}
                style={{ display: mediaStatus === "ready" ? "block" : "none" }}
                playsInline
                controls={false}
              />
            )}
            <audio ref={audioRef} style={{ display: "none" }} />
            {!showVideo && (
              <div className="game__frame-hidden" role="status">
                Аудио-фрагмент опенинга
              </div>
            )}
            {mediaStatus === "ready" && isMediaPaused && (
              <div className="game__frame-pause-overlay" aria-hidden="true">
                <span className="game__frame-pause-icon">▶</span>
              </div>
            )}
            {mediaStatus === "ready" && (
              <div
                className="game__frame-progress"
                aria-hidden="true"
                style={{ transform: `scaleX(${mediaProgress})` }}
              />
            )}
            {mediaStatus === "error" && (
              <div className="game__frame-error" role="status">
                <p>{mediaError ?? "Ошибка воспроизведения."}</p>
                <button type="button" className="btn" onClick={() => setMediaRetryTick((value) => value + 1)}>
                  Повторить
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
                disabled={mediaStatus !== "ready"}
              >
                Показать варианты
              </button>
            )}

            {showOptions && (
              <OptionButtons
                options={options}
                onSelect={finalizeAnswer}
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
            aria-label="Следующий вопрос"
          >
            &gt;
          </button>
        </div>
      </div>
    </section>
  );
}
