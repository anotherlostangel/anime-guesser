import { useEffect, useMemo, useRef, useState } from "react";
import type { AuthUser } from "../lib/auth";
import type { Anime } from "../lib/data";
import Header from "./Header";
import AvatarImage from "./AvatarImage";
import ProfileMenu from "./ProfileMenu";
import RoundTimer from "./RoundTimer";
import { i18n, interpolate } from "../lib/i18n";
import { findFirstCorrectLeaders } from "../lib/multiplayer-stats";
import { calcRoundSecondsLeft } from "../lib/round-timer";
import {
  QUICK_FRAME_DEFAULT_DURATION_MS,
  QUICK_FRAME_MAX_DURATION_MS,
  QUICK_FRAME_MIN_DURATION_MS,
} from "../lib/quick-frame-mode";
import {
  buildMultiplayerFeedbackScopeKey,
  clearStaleMultiplayerFeedback,
  type MultiplayerFeedback,
} from "../lib/multiplayer-feedback";
import {
  type ActionResult,
  buildInvitePath,
  createRoom,
  deleteRoom,
  findMyRoom,
  getServerSyncedNowMs,
  getServerTimeOffsetMs,
  getMultiplayerState,
  invitePlayerDirect,
  joinRoomByDirectInvite,
  joinRoomByInvite,
  kickPlayer,
  leaveRoom,
  listInvitedRooms,
  parseInviteSearch,
  regenerateInviteLink,
  forceRefreshMultiplayerState,
  reportMultiplayerFrameLoaded,
  reportMultiplayerOpeningLoaded,
  resetFinishedRoomToLobby,
  searchOnlinePlayers,
  startRoomGame,
  submitRoomAnswer,
  subscribeMultiplayerState,
  transferRoomOwnership,
  updateRoomTimers,
  type OnlinePlayer,
  type MultiplayerPlayer,
  type MultiplayerRoom,
  type MultiplayerState,
} from "../lib/multiplayer";
import { loadOpeningVolumePercent, saveOpeningVolumePercent } from "../lib/opening-storage";
import type { MultiplayerGameMode } from "../lib/multiplayer-snapshot";

type MultiplayerProps = {
  user: AuthUser;
  frameAnime: Anime[];
  openingAnime: Anime[];
  onBack: () => void;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
};

const DEFAULT_ANSWER_TIMER = 15;
const DEFAULT_REVEAL_TIMER = 6;
const DEFAULT_QUESTION_LIMIT = 20;
const MULTIPLAYER_TIMER_TICK_MS = 50;
const OPENING_SYNC_AUDIO_SEEK_THRESHOLD_SEC = 0.35;
const OPENING_SYNC_VIDEO_SEEK_THRESHOLD_SEC = 0.55;
const OPENING_SYNC_RESYNC_INTERVAL_MS = 250;
const OPENING_SYNC_SETTLE_RESYNC_INTERVAL_MS = 200;
const OPENING_SYNC_SETTLE_WINDOW_MS = 2500;
const OPENING_SYNC_SETTLE_SEEK_THRESHOLD_SEC = 0.18;
const OPENING_SYNC_PENDING_REFRESH_INTERVAL_MS = 250;
const OPENING_SYNC_PENDING_LOADED_REPORT_INTERVAL_MS = 400;
const MULTIPLAYER_QUICK_FRAME_HIDE_GRACE_MS = 120;
const ONLINE_SEARCH_POLL_MS = 2000;
const MULTIPLAYER_SYNC_DEBUG_STORAGE_KEY = "anime-frame-guesser:multiplayer-sync-debug";
const MULTIPLAYER_SYNC_DEBUG_QUERY_KEYS = ["syncDebug", "mpSyncDebug", "sync_debug"] as const;
const DEBUG_DRIFT_REFERENCE_FPS = 24;

function displayLogin(user: { login: string | null; nickname: string }): string {
  const login = user.login?.trim() ?? "";
  if (login.length > 0) return login;
  const nickname = user.nickname.trim();
  if (nickname.length > 0) return nickname;
  return i18n.multiplayer.loginFallback;
}

type OpeningVideoFrameStats = {
  totalFrames: number | null;
  droppedFrames: number | null;
  decodedFps: number | null;
  droppedFps: number | null;
};

function parseDebugFlagValue(raw: string | null): boolean | null {
  if (raw === null) return null;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(value)) return true;
  if (["0", "false", "off", "no"].includes(value)) return false;
  return null;
}

function loadMultiplayerSyncDebugEnabled(): boolean {
  if (typeof window === "undefined") return false;

  try {
    const search = new URLSearchParams(window.location.search);
    for (const key of MULTIPLAYER_SYNC_DEBUG_QUERY_KEYS) {
      const parsed = parseDebugFlagValue(search.get(key));
      if (parsed !== null) {
        window.localStorage.setItem(
          MULTIPLAYER_SYNC_DEBUG_STORAGE_KEY,
          parsed ? "1" : "0"
        );
        return parsed;
      }
    }

    const stored = parseDebugFlagValue(
      window.localStorage.getItem(MULTIPLAYER_SYNC_DEBUG_STORAGE_KEY)
    );
    return stored ?? false;
  } catch {
    return false;
  }
}

function formatDebugMs(valueMs: number | null): string {
  if (valueMs === null || !Number.isFinite(valueMs)) return "--";
  const rounded = Math.round(valueMs);
  const prefix = rounded > 0 ? "+" : "";
  return `${prefix}${rounded} ms`;
}

function formatDebugSeconds(valueSec: number | null): string {
  if (valueSec === null || !Number.isFinite(valueSec)) return "--";
  return `${valueSec.toFixed(3)} s`;
}

function formatDebugFrames(valueMs: number | null): string {
  if (valueMs === null || !Number.isFinite(valueMs)) return "--";
  const frames = (valueMs / 1000) * DEBUG_DRIFT_REFERENCE_FPS;
  const prefix = frames > 0 ? "+" : "";
  return `${prefix}${frames.toFixed(1)} fr`;
}

function formatDebugRate(value: number | null, suffix: string): string {
  if (value === null || !Number.isFinite(value)) return "--";
  return `${value.toFixed(2)} ${suffix}`;
}

function formatDebugMediaState(state: {
  paused: boolean | null;
  readyState: number | null;
} | null): string {
  if (!state) return "--";
  const play =
    state.paused === null ? "paused=?" : state.paused ? "paused" : "playing";
  const ready =
    state.readyState === null || !Number.isFinite(state.readyState)
      ? "rs=?"
      : `rs=${Math.round(state.readyState)}`;
  return `${play}, ${ready}`;
}

export default function Multiplayer({
  user,
  frameAnime,
  openingAnime,
  onBack,
  onLogout,
  onUserUpdated,
}: MultiplayerProps) {
  const t = i18n.multiplayer;
  const common = i18n.common;
  const [snapshot, setSnapshot] = useState<MultiplayerState>(() =>
    getMultiplayerState()
  );
  const [feedback, setFeedback] = useState<MultiplayerFeedback | null>(null);

  const [joinInviteCode, setJoinInviteCode] = useState("");
  const [showJoinForm, setShowJoinForm] = useState(false);
  const [playerSearch, setPlayerSearch] = useState("");
  const [onlinePlayers, setOnlinePlayers] = useState<OnlinePlayer[]>([]);
  const inviteQueryHandledRef = useRef(false);
  const myRoom = useMemo(() => findMyRoom(snapshot, user.id), [snapshot, user.id]);
  const effectiveMode: MultiplayerGameMode = myRoom?.settings.gameMode ?? "frame";
  const activeAnime = effectiveMode === "opening" ? openingAnime : frameAnime;

  const animeById = useMemo(() => {
    const map = new Map<string, Anime>();
    activeAnime.forEach((item) => map.set(item.id, item));
    return map;
  }, [activeAnime]);
  const feedbackScopeKey = useMemo(
    () => buildMultiplayerFeedbackScopeKey(myRoom),
    [
      myRoom?.id,
      myRoom?.status,
      myRoom?.game?.currentRound,
      myRoom?.game?.phase,
    ]
  );
  const invitedRooms = useMemo(
    () => listInvitedRooms(snapshot, user.id),
    [snapshot, user.id]
  );

  useEffect(() => subscribeMultiplayerState(setSnapshot), []);

  useEffect(() => {
    setFeedback((prev) => clearStaleMultiplayerFeedback(prev, feedbackScopeKey));
  }, [feedbackScopeKey]);

  useEffect(() => {
    if (!myRoom || myRoom.status !== "lobby" || myRoom.ownerUserId !== user.id) {
      setOnlinePlayers([]);
      return;
    }

    let cancelled = false;
    const runSearch = async () => {
      try {
        const players = await searchOnlinePlayers(playerSearch);
        if (cancelled) return;
        setOnlinePlayers(players);
      } catch (error) {
        if (cancelled) return;
        setFeedback({
          tone: "error",
          text: error instanceof Error ? error.message : String(error),
          scopeKey: feedbackScopeKey,
        });
      }
    };

    void runSearch();
    const interval = window.setInterval(() => {
      void runSearch();
    }, ONLINE_SEARCH_POLL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    myRoom?.id,
    myRoom?.status,
    myRoom?.ownerUserId,
    feedbackScopeKey,
    playerSearch,
    user.id,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (inviteQueryHandledRef.current) return;
    inviteQueryHandledRef.current = true;

    if (myRoom) return;
    const parsed = parseInviteSearch(window.location.search);
    if (!parsed) return;

    void (async () => {
      const result = await joinRoomByInvite({
        roomId: parsed.roomId ?? undefined,
        inviteCode: parsed.inviteCode,
        user,
      });
      if (result.ok) {
        setFeedback({
          tone: "info",
          text: t.connectedByInvite,
          scopeKey: feedbackScopeKey,
        });
      } else {
        setFeedback({
          tone: "error",
          text: result.error,
          scopeKey: feedbackScopeKey,
        });
      }
    })();

    window.history.replaceState({}, "", "/multiplayer");
  }, [feedbackScopeKey, myRoom, user]);

  const sortedPlayers = useMemo(() => {
    if (!myRoom) return [];
    return myRoom.players
      .slice()
      .sort(
        (left, right) =>
          right.score - left.score ||
          right.correct - left.correct ||
          left.joinedAt - right.joinedAt
      );
  }, [myRoom]);

  const currentRound = useMemo(() => {
    if (!myRoom?.game) return null;
    return myRoom.game.rounds[myRoom.game.currentRound] ?? null;
  }, [myRoom?.game]);

  const isOwner = myRoom ? myRoom.ownerUserId === user.id : false;
  const myAnswerAnimeId = myRoom?.game
    ? myRoom.game.responses[user.id]?.animeId ??
      myRoom.game.revealResponses[user.id]?.animeId ??
      null
    : null;

  function setError(errorText: string) {
    setFeedback({ tone: "error", text: errorText, scopeKey: feedbackScopeKey });
  }

  function setInfo(text: string) {
    setFeedback({ tone: "info", text, scopeKey: feedbackScopeKey });
  }

  async function runAction<T>(
    action: () => Promise<ActionResult<T>>,
    successText?: string
  ): Promise<ActionResult<T>> {
    const result = await action();
    if (!result.ok) {
      setError(result.error);
      return result;
    }
    if (successText) {
      setInfo(successText);
    }
    return result;
  }

  async function handleCreateRoom() {
    const result = await runAction(() =>
      createRoom({
        owner: user,
        answerTimerSec: DEFAULT_ANSWER_TIMER,
        revealTimerSec: DEFAULT_REVEAL_TIMER,
        gameMode: "frame",
        quickFrameMode: false,
        quickFrameDurationMs: QUICK_FRAME_DEFAULT_DURATION_MS,
        withVideo: false,
        videoSound: true,
        clipStartMode: "from_start",
        clipDurationSec: 5,
        questionLimit: DEFAULT_QUESTION_LIMIT,
      })
    );
    if (!result.ok) {
      return;
    }
    setFeedback(null);
  }

  function handleRoomModeChange(room: MultiplayerRoom, gameMode: MultiplayerGameMode) {
    if (room.settings.gameMode === gameMode) return;
    void runAction(() =>
      updateRoomTimers({
        roomId: room.id,
        ownerUserId: user.id,
        answerTimerSec: room.settings.answerTimerSec,
        revealTimerSec: room.settings.revealTimerSec,
        gameMode,
        quickFrameMode: room.settings.quickFrameMode,
        quickFrameDurationMs: room.settings.quickFrameDurationMs,
        withVideo: room.settings.withVideo,
        videoSound: room.settings.videoSound,
        clipStartMode: room.settings.clipStartMode,
        clipDurationSec: room.settings.clipDurationSec,
        characterShowImageFromStart: room.settings.characterShowImageFromStart,
        characterPositionLimit: room.settings.characterPositionLimit,
        questionLimit: room.settings.questionLimit,
        // selectedAnimeIds сознательно НЕ передаём: бэк, увидев смену gameMode,
        // сам сбрасывает выбор на весь пул нового режима.
      })
    );
  }

  function handleCharacterSettingsChange(
    room: MultiplayerRoom,
    updates: { characterShowImageFromStart?: boolean; characterPositionLimit?: number | null }
  ) {
    void runAction(() =>
      updateRoomTimers({
        roomId: room.id,
        ownerUserId: user.id,
        answerTimerSec: room.settings.answerTimerSec,
        revealTimerSec: room.settings.revealTimerSec,
        gameMode: room.settings.gameMode,
        quickFrameMode: room.settings.quickFrameMode,
        quickFrameDurationMs: room.settings.quickFrameDurationMs,
        withVideo: room.settings.withVideo,
        videoSound: room.settings.videoSound,
        clipStartMode: room.settings.clipStartMode,
        clipDurationSec: room.settings.clipDurationSec,
        characterShowImageFromStart:
          updates.characterShowImageFromStart ?? room.settings.characterShowImageFromStart,
        characterPositionLimit:
          "characterPositionLimit" in updates
            ? updates.characterPositionLimit ?? null
            : room.settings.characterPositionLimit,
        questionLimit: room.settings.questionLimit,
        selectedAnimeIds: room.settings.selectedAnimeIds,
      })
    );
  }

  async function handleJoinByCode() {
    if (!joinInviteCode.trim()) {
      setError(t.roomCodeRequired);
      return;
    }

    const result = await runAction(() =>
      joinRoomByInvite({
        inviteCode: joinInviteCode.trim(),
        user,
      })
    );
    if (!result.ok) {
      return;
    }
    setJoinInviteCode("");
    setShowJoinForm(false);
    setInfo(t.joinedRoom);
  }

  async function handleDirectJoin(roomId: string) {
    const result = await runAction(() =>
      joinRoomByDirectInvite({
        roomId,
        user,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo(t.directInviteAccepted);
  }

  async function handleLeaveRoom(room: MultiplayerRoom) {
    const result = await runAction(() =>
      leaveRoom({ roomId: room.id, userId: user.id })
    );
    if (!result.ok) {
      return;
    }
    setFeedback(null);
  }

  async function handleDeleteRoom(room: MultiplayerRoom) {
    const result = await runAction(() =>
      deleteRoom({ roomId: room.id, ownerUserId: user.id })
    );
    if (!result.ok) {
      return;
    }
    setInfo(t.roomDeleted);
  }

  async function handleRegenerateInvite(room: MultiplayerRoom) {
    const result = await runAction(() =>
      regenerateInviteLink({
        roomId: room.id,
        ownerUserId: user.id,
      })
    );
    if (!result.ok) {
      return;
    }
    setFeedback(null);
  }

  async function handleInvitePlayer(
    room: MultiplayerRoom,
    targetUserId: string
  ): Promise<boolean> {
    const result = await runAction(() =>
      invitePlayerDirect({
        roomId: room.id,
        ownerUserId: user.id,
        targetUserId,
      })
    );
    if (!result.ok) {
      return false;
    }
    setInfo(t.playerAddedToDirectInvites);
    return true;
  }

  async function handleKick(room: MultiplayerRoom, targetUserId: string) {
    const result = await runAction(() =>
      kickPlayer({
        roomId: room.id,
        ownerUserId: user.id,
        targetUserId,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo(t.playerKicked);
  }

  async function handleTransferOwner(room: MultiplayerRoom, targetUserId: string) {
    const result = await runAction(() =>
      transferRoomOwnership({
        roomId: room.id,
        ownerUserId: user.id,
        targetUserId,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo(t.ownershipTransferred);
  }

  async function handleStartGame(room: MultiplayerRoom) {
    const result = await runAction(() =>
      startRoomGame({
        roomId: room.id,
        ownerUserId: user.id,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo(t.gameStarted);
  }

  function handleSubmitAnswer(room: MultiplayerRoom, animeId: string) {
    void runAction(() =>
      submitRoomAnswer({
        roomId: room.id,
        userId: user.id,
        animeId,
      })
    );
  }

  async function handleResetRoom(room: MultiplayerRoom) {
    const result = await runAction(() =>
      resetFinishedRoomToLobby({
        roomId: room.id,
      })
    );
    if (!result.ok) {
      return;
    }
    if (result.value.status === "lobby") {
      setInfo(t.roomMovedBackToLobby);
      return;
    }
    const pending = result.value.lobbyResetRequest;
    if (!pending) {
      setInfo(t.roomMovedBackToLobby);
      return;
    }
    if (pending.requestedByUserId === user.id) {
      setInfo(t.backToLobbyRequested);
      return;
    }

    const requestedBy = result.value.players.find(
      (player) => player.userId === pending.requestedByUserId
    );
    const requestedByName = requestedBy ? displayLogin(requestedBy) : t.loginFallback;
    setInfo(
      interpolate(t.backToLobbyRequestedBy, {
        nickname: requestedByName,
      })
    );
  }

  async function copyInvite(room: MultiplayerRoom) {
    if (typeof window === "undefined") return;
    if (!room.invite) {
      setError(t.inviteLinkCopyError);
      return;
    }
    const fullUrl = `${window.location.origin}${buildInvitePath(room)}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setInfo(t.inviteLinkCopied);
    } catch {
      setError(t.inviteLinkCopyError);
    }
  }

  function handleRoomSettingsChange(
    room: MultiplayerRoom,
    answerTimerSec: number,
    revealTimerSec: number,
    quickFrameMode: boolean,
    quickFrameDurationMs: number,
    questionLimit: number,
    selectedAnimeIds: string[],
    withVideo = room.settings.withVideo,
    videoSound = room.settings.videoSound,
    clipStartMode = room.settings.clipStartMode,
    clipDurationSec = room.settings.clipDurationSec
  ) {
    void runAction(() =>
      updateRoomTimers({
        roomId: room.id,
        ownerUserId: user.id,
        answerTimerSec,
        revealTimerSec,
        gameMode: room.settings.gameMode,
        quickFrameMode,
        quickFrameDurationMs,
        withVideo,
        videoSound,
        clipStartMode,
        clipDurationSec,
        questionLimit,
        selectedAnimeIds,
      })
    );
  }

  if (myRoom && myRoom.status === "playing" && myRoom.game && currentRound) {
    return (
      <GameView
        room={myRoom}
        user={user}
        userId={user.id}
        currentRound={currentRound}
        animeById={animeById}
        myAnswerAnimeId={myAnswerAnimeId}
        onSelect={(animeId) => handleSubmitAnswer(myRoom, animeId)}
        onBack={onBack}
        onLeave={() => handleLeaveRoom(myRoom)}
        onLogout={onLogout}
        onUserUpdated={onUserUpdated}
      />
    );
  }

  return (
    <>
      <header className="account">
        <button
          type="button"
          className="btn btn--ghost account__home"
          onClick={onBack}
        >
          {common.home}
        </button>
        <div className="account__main">
          <AvatarImage
            className="account__avatar"
            avatarId={user.avatarId}
          />
          <div className="account__meta">
            <strong>{displayLogin(user)}</strong>
            <span>{user.isGuest ? common.guestAccount : common.registeredAccount}</span>
          </div>
        </div>
        <div className="account__actions">
          <ProfileMenu user={user} onUpdated={onUserUpdated} />
          <button type="button" className="btn" onClick={onLogout}>
            {common.logout}
          </button>
        </div>
      </header>

      <section className="panel multiplayer">
        <div className="menu__badge">{t.badge}</div>
        <h1 className="title">{t.title}</h1>

        {feedback && (
          <div
            className={
              feedback.tone === "error"
                ? "multiplayer__feedback multiplayer__feedback--error"
                : "multiplayer__feedback"
            }
          >
            {feedback.text}
          </div>
        )}

        {!myRoom && (
          <>
            <div className="multiplayer__entry">
              <h2 className="multiplayer__title">{t.roomActionsTitle}</h2>
              <div className="multiplayer__entry-actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={handleCreateRoom}
                >
                  {t.createRoomButton}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setShowJoinForm((current) => !current);
                    setFeedback(null);
                  }}
                >
                  {t.joinRoomButton}
                </button>
              </div>

              {showJoinForm && (
                <div className="multiplayer__entry-join">
                  <input
                    className="menu__input"
                    placeholder={t.roomCodePlaceholder}
                    value={joinInviteCode}
                    onChange={(event) => setJoinInviteCode(event.target.value)}
                  />
                  <div className="multiplayer__actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={handleJoinByCode}
                    >
                      {t.joinButton}
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => {
                        setShowJoinForm(false);
                        setJoinInviteCode("");
                      }}
                    >
                      {i18n.common.cancel}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {invitedRooms.length > 0 && (
              <div className="multiplayer__invites">
                <div className="menu__label">{t.directInvitesLabel}</div>
                <div className="multiplayer__invite-list">
                  {invitedRooms.map((room) => (
                    <div key={room.id} className="multiplayer__invite-row">
                      <span>
                        {t.roomLabel} <code>{room.id}</code>
                      </span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => handleDirectJoin(room.id)}
                      >
                        {t.acceptButton}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {myRoom && myRoom.status === "lobby" && (
          <LobbyView
            room={myRoom}
            user={user}
            isOwner={isOwner}
            onBack={onBack}
            onLeave={() => handleLeaveRoom(myRoom)}
            onDelete={() => handleDeleteRoom(myRoom)}
            onStart={() => handleStartGame(myRoom)}
            onRegenerateInvite={() => handleRegenerateInvite(myRoom)}
            onCopyInvite={() => void copyInvite(myRoom)}
            onKick={(targetUserId) => handleKick(myRoom, targetUserId)}
            onTransferOwner={(targetUserId) =>
              handleTransferOwner(myRoom, targetUserId)
            }
            onInvitePlayer={(targetUserId) => handleInvitePlayer(myRoom, targetUserId)}
            onSettingsChange={(
              answerTimerSec,
              revealTimerSec,
              quickFrameMode,
              quickFrameDurationMs,
              questionLimit,
              selectedAnimeIds,
              withVideo,
              videoSound,
              clipStartMode,
              clipDurationSec
            ) =>
              handleRoomSettingsChange(
                myRoom,
                answerTimerSec,
                revealTimerSec,
                quickFrameMode,
                quickFrameDurationMs,
                questionLimit,
                selectedAnimeIds,
                withVideo,
                videoSound,
                clipStartMode,
                clipDurationSec
              )
            }
            onModeChange={(gameMode) => handleRoomModeChange(myRoom, gameMode)}
            onCharacterSettingsChange={(updates) =>
              handleCharacterSettingsChange(myRoom, updates)
            }
            knownProfiles={onlinePlayers}
            playerSearch={playerSearch}
            setPlayerSearch={setPlayerSearch}
            allAnime={activeAnime}
          />
        )}

        {myRoom && myRoom.status === "finished" && (
          <FinishedView
            room={myRoom}
            user={user}
            sortedPlayers={sortedPlayers}
            onBack={onBack}
            onLeave={() => handleLeaveRoom(myRoom)}
            onDelete={() => handleDeleteRoom(myRoom)}
            onReset={() => handleResetRoom(myRoom)}
          />
        )}
      </section>
    </>
  );
}

type LobbyViewProps = {
  room: MultiplayerRoom;
  user: AuthUser;
  isOwner: boolean;
  knownProfiles: OnlinePlayer[];
  allAnime: Anime[];
  playerSearch: string;
  setPlayerSearch: (value: string) => void;
  onBack: () => void;
  onLeave: () => void;
  onDelete: () => void;
  onStart: () => void;
  onRegenerateInvite: () => void;
  onCopyInvite: () => void;
  onKick: (targetUserId: string) => void;
  onTransferOwner: (targetUserId: string) => void;
  onInvitePlayer: (targetUserId: string) => Promise<boolean>;
  onSettingsChange: (
    answerTimerSec: number,
    revealTimerSec: number,
    quickFrameMode: boolean,
    quickFrameDurationMs: number,
    questionLimit: number,
    selectedAnimeIds: string[],
    withVideo?: boolean,
    videoSound?: boolean,
    clipStartMode?: "from_start" | "random",
    clipDurationSec?: number
  ) => void;
  onModeChange: (gameMode: MultiplayerGameMode) => void;
  onCharacterSettingsChange: (updates: {
    characterShowImageFromStart?: boolean;
    characterPositionLimit?: number | null;
  }) => void;
};

function LobbyView({
  room,
  user,
  isOwner,
  knownProfiles,
  allAnime,
  playerSearch,
  setPlayerSearch,
  onBack,
  onLeave,
  onDelete,
  onStart,
  onRegenerateInvite,
  onCopyInvite,
  onKick,
  onTransferOwner,
  onInvitePlayer,
  onSettingsChange,
  onModeChange,
  onCharacterSettingsChange,
}: LobbyViewProps) {
  const invitePath = isOwner && room.invite ? buildInvitePath(room) : null;

  const memberSet = useMemo(
    () => new Set(room.players.map((player) => player.userId)),
    [room.players]
  );

  const search = playerSearch.trim().toLowerCase();
  const inviteCandidates = knownProfiles.filter((profile) => {
    if (profile.isGuest) return false;
    if (memberSet.has(profile.userId)) return false;
    if (profile.userId === user.id) return false;
    if (!search) return true;
    const value = `${displayLogin(profile)} ${profile.nickname}`.toLowerCase();
    return value.includes(search);
  });
  const [animeFilter, setAnimeFilter] = useState("");
  const [invitePulseUserId, setInvitePulseUserId] = useState<string | null>(null);
  const [inviteConfirmedUserId, setInviteConfirmedUserId] = useState<string | null>(null);
  const inviteResetTimerRef = useRef<number | null>(null);
  const visibleAnime = useMemo(() => {
    const filter = animeFilter.trim().toLowerCase();
    const sorted = allAnime
      .slice()
      .sort((left, right) =>
        left.titleRu.localeCompare(right.titleRu, "ru", { sensitivity: "base" })
      );
    if (!filter) return sorted;
    return sorted.filter((item) => item.titleRu.toLowerCase().includes(filter));
  }, [allAnime, animeFilter]);

  useEffect(() => {
    return () => {
      if (inviteResetTimerRef.current !== null) {
        window.clearTimeout(inviteResetTimerRef.current);
      }
    };
  }, []);

  async function handleInviteClick(targetUserId: string): Promise<void> {
    const invited = await onInvitePlayer(targetUserId);
    if (!invited) return;

    setInvitePulseUserId(targetUserId);
    setInviteConfirmedUserId(targetUserId);
    if (inviteResetTimerRef.current !== null) {
      window.clearTimeout(inviteResetTimerRef.current);
    }
    inviteResetTimerRef.current = window.setTimeout(() => {
      setInvitePulseUserId((current) =>
        current === targetUserId ? null : current
      );
      setInviteConfirmedUserId((current) =>
        current === targetUserId ? null : current
      );
      inviteResetTimerRef.current = null;
    }, 520);
  }

  function clampNumberInput(
    rawValue: string,
    min: number,
    max: number,
    fallback: number
  ): number {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.round(parsed)));
  }

  function toggleAnimeInRoom(animeId: string) {
    if (!isOwner) return;
    const current = room.settings.selectedAnimeIds;
    if (current.includes(animeId)) {
      const next = current.filter((item) => item !== animeId);
      if (next.length === 0) return;
      onSettingsChange(
        room.settings.answerTimerSec,
        room.settings.revealTimerSec,
        room.settings.quickFrameMode,
        room.settings.quickFrameDurationMs,
        room.settings.questionLimit,
        next
      );
      return;
    }

    onSettingsChange(
      room.settings.answerTimerSec,
      room.settings.revealTimerSec,
      room.settings.quickFrameMode,
      room.settings.quickFrameDurationMs,
      room.settings.questionLimit,
      [...current, animeId]
    );
  }

  function selectAllAnimeInRoom() {
    if (!isOwner) return;
    onSettingsChange(
      room.settings.answerTimerSec,
      room.settings.revealTimerSec,
      room.settings.quickFrameMode,
      room.settings.quickFrameDurationMs,
      room.settings.questionLimit,
      allAnime.map((item) => item.id)
    );
  }

  function deselectAllAnimeInRoom() {
    if (!isOwner) return;
    onSettingsChange(
      room.settings.answerTimerSec,
      room.settings.revealTimerSec,
      room.settings.quickFrameMode,
      room.settings.quickFrameDurationMs,
      room.settings.questionLimit,
      []
    );
  }

  return (
    <div className="multiplayer__room">
      {isOwner && room.invite && invitePath && (
        <div className="multiplayer__card">
          <div className="menu__label">{i18n.multiplayer.inviteLinkLabel}</div>
          <div className="multiplayer__invite-url">
            <code>{invitePath}</code>
          </div>
          <div className="multiplayer__actions">
            <button type="button" className="btn" onClick={onCopyInvite}>
              {i18n.common.copy}
            </button>
            <button type="button" className="btn" onClick={onRegenerateInvite}>
              {i18n.multiplayer.regenerateButton}
            </button>
          </div>
        </div>
      )}

      <div className="multiplayer__row">
        {isOwner && room.invite && (
          <span>
            {i18n.multiplayer.inviteCodeLabel}: <code>{room.invite.code}</code>
          </span>
        )}
        <span>
          {i18n.multiplayer.ownerLabel}:{" "}
          <strong>
            {displayLogin(
              room.players.find((player) => player.userId === room.ownerUserId) ?? {
                login: null,
                nickname: i18n.multiplayer.unknownOwner,
              }
            )}
          </strong>
        </span>
      </div>

      <div className="multiplayer__card">
        <div className="menu__label">{i18n.multiplayer.roomTimersLabel}</div>
        <div className="multiplayer__timer-grid">
          <div className="multiplayer__timer-item">
            <span className="multiplayer__timer-label">Режим игры</span>
            <div className="multiplayer__actions">
              <button
                type="button"
                className={
                  room.settings.gameMode === "frame" ? "chip chip--active" : "chip"
                }
                onClick={() => onModeChange("frame")}
                disabled={!isOwner || room.settings.gameMode === "frame"}
              >
                Кадры
              </button>
              <button
                type="button"
                className={
                  room.settings.gameMode === "opening" ? "chip chip--active" : "chip"
                }
                onClick={() => onModeChange("opening")}
                disabled={!isOwner || room.settings.gameMode === "opening"}
              >
                Опенинги
              </button>
              <button
                type="button"
                className={
                  room.settings.gameMode === "character" ? "chip chip--active" : "chip"
                }
                onClick={() => onModeChange("character")}
                disabled={!isOwner || room.settings.gameMode === "character"}
              >
                Персонажи
              </button>
            </div>
          </div>

          <div className="multiplayer__timer-item">
            <label className="multiplayer__timer-label">
              <span>{i18n.multiplayer.answerTimerLabel}</span>
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                className="menu__input multiplayer__timer-input"
                value={room.settings.answerTimerSec}
                onChange={(event) =>
                  onSettingsChange(
                    clampNumberInput(
                      event.target.value,
                      1,
                      60,
                      room.settings.answerTimerSec
                    ),
                    room.settings.revealTimerSec,
                    room.settings.quickFrameMode,
                    room.settings.quickFrameDurationMs,
                    room.settings.questionLimit,
                    room.settings.selectedAnimeIds
                  )
                }
                disabled={!isOwner}
              />
            </label>
            <div className="multiplayer__presets">
              {[10, 15, 30].map((preset) => (
                <button
                  key={`answer-${preset}`}
                  type="button"
                  className="chip"
                  onClick={() =>
                    onSettingsChange(
                      preset,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds
                    )
                  }
                  disabled={!isOwner}
                >
                  {`${preset}${i18n.roundTimer.suffixSec}`}
                </button>
              ))}
            </div>
          </div>

          <div className="multiplayer__timer-item">
            <label className="multiplayer__timer-label">
              <span>{i18n.multiplayer.revealTimerLabel}</span>
              <input
                type="number"
                min={1}
                max={60}
                step={1}
                className="menu__input multiplayer__timer-input"
                value={room.settings.revealTimerSec}
                onChange={(event) =>
                  onSettingsChange(
                    room.settings.answerTimerSec,
                    clampNumberInput(
                      event.target.value,
                      1,
                      60,
                      room.settings.revealTimerSec
                    ),
                    room.settings.quickFrameMode,
                    room.settings.quickFrameDurationMs,
                    room.settings.questionLimit,
                    room.settings.selectedAnimeIds
                  )
                }
                disabled={!isOwner}
              />
            </label>
            <div className="multiplayer__presets">
              {[3, 6, 10].map((preset) => (
                <button
                  key={`reveal-${preset}`}
                  type="button"
                  className="chip"
                  onClick={() =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      preset,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds
                    )
                  }
                  disabled={!isOwner}
                >
                  {`${preset}${i18n.roundTimer.suffixSec}`}
                </button>
              ))}
            </div>
          </div>

          <div className="multiplayer__timer-item">
            <label className="multiplayer__timer-label">
              <span>{i18n.multiplayer.roundsLabel}</span>
              <input
                type="number"
                min={1}
                max={200}
                step={1}
                className="menu__input multiplayer__timer-input"
                value={room.settings.questionLimit}
                onChange={(event) =>
                  onSettingsChange(
                    room.settings.answerTimerSec,
                    room.settings.revealTimerSec,
                    room.settings.quickFrameMode,
                    room.settings.quickFrameDurationMs,
                    clampNumberInput(
                      event.target.value,
                      1,
                      200,
                      room.settings.questionLimit
                    ),
                    room.settings.selectedAnimeIds
                  )
                }
                disabled={!isOwner}
              />
            </label>
            <div className="multiplayer__presets">
              {[10, 20, 40].map((preset) => (
                <button
                  key={`rounds-${preset}`}
                  type="button"
                  className="chip"
                  onClick={() =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      preset,
                      room.settings.selectedAnimeIds
                    )
                  }
                  disabled={!isOwner}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {room.settings.gameMode === "frame" && (
            <div className="multiplayer__timer-item">
              <label className="multiplayer__timer-label multiplayer__timer-label--inline">
                <span>{i18n.multiplayer.quickFrameModeLabel}</span>
                <input
                  type="checkbox"
                  checked={room.settings.quickFrameMode}
                  onChange={(event) =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      event.target.checked,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds
                    )
                  }
                  disabled={!isOwner}
                />
              </label>
              <label className="multiplayer__timer-label">
                <span>{i18n.multiplayer.quickFrameDurationLabel}</span>
                <input
                  type="number"
                  min={QUICK_FRAME_MIN_DURATION_MS}
                  max={QUICK_FRAME_MAX_DURATION_MS}
                  step={10}
                  className="menu__input multiplayer__timer-input"
                  value={room.settings.quickFrameDurationMs}
                  onChange={(event) =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      clampNumberInput(
                        event.target.value,
                        QUICK_FRAME_MIN_DURATION_MS,
                        QUICK_FRAME_MAX_DURATION_MS,
                        room.settings.quickFrameDurationMs
                      ),
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds
                    )
                  }
                  disabled={!isOwner || !room.settings.quickFrameMode}
                />
              </label>
              <div className="multiplayer__presets">
                {[250, 350, 500].map((preset) => (
                  <button
                    key={`quick-frame-${preset}`}
                    type="button"
                    className="chip"
                    onClick={() =>
                      onSettingsChange(
                        room.settings.answerTimerSec,
                        room.settings.revealTimerSec,
                        room.settings.quickFrameMode,
                        preset,
                        room.settings.questionLimit,
                        room.settings.selectedAnimeIds
                      )
                    }
                    disabled={!isOwner || !room.settings.quickFrameMode}
                  >
                    {`${preset}${i18n.multiplayer.quickFrameDurationSuffix}`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {room.settings.gameMode === "opening" && (
            <div className="multiplayer__timer-item">
              <div className="menu__label">Режим фрагмента</div>
              <label className="menu__title-item">
                <input
                  type="checkbox"
                  checked={room.settings.withVideo}
                  onChange={(event) =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds,
                      event.target.checked,
                      room.settings.videoSound,
                      room.settings.clipStartMode,
                      room.settings.clipDurationSec
                    )
                  }
                  disabled={!isOwner}
                />
                <span>С видео</span>
              </label>
              <label className="menu__title-item">
                <input
                  type="checkbox"
                  checked={room.settings.videoSound}
                  disabled={!isOwner || !room.settings.withVideo}
                  onChange={(event) =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds,
                      room.settings.withVideo,
                      event.target.checked,
                      room.settings.clipStartMode,
                      room.settings.clipDurationSec
                    )
                  }
                />
                <span>Звук видео</span>
              </label>

              <div className="multiplayer__presets">
                <button
                  type="button"
                  className={
                    room.settings.clipStartMode === "from_start"
                      ? "chip chip--active"
                      : "chip"
                  }
                  onClick={() =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds,
                      room.settings.withVideo,
                      room.settings.videoSound,
                      "from_start",
                      room.settings.clipDurationSec
                    )
                  }
                  disabled={!isOwner}
                >
                  Старт с начала
                </button>
                <button
                  type="button"
                  className={
                    room.settings.clipStartMode === "random"
                      ? "chip chip--active"
                      : "chip"
                  }
                  onClick={() =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds,
                      room.settings.withVideo,
                      room.settings.videoSound,
                      "random",
                      room.settings.clipDurationSec
                    )
                  }
                  disabled={!isOwner}
                >
                  Случайный отрезок
                </button>
              </div>

              <div className="multiplayer__presets">
                {[3, 5, 10].map((preset) => (
                  <button
                    key={`opening-clip-${preset}`}
                    type="button"
                    className={
                      room.settings.clipDurationSec === preset
                        ? "chip chip--active"
                        : "chip"
                    }
                    onClick={() =>
                      onSettingsChange(
                        room.settings.answerTimerSec,
                        room.settings.revealTimerSec,
                        room.settings.quickFrameMode,
                        room.settings.quickFrameDurationMs,
                        room.settings.questionLimit,
                        room.settings.selectedAnimeIds,
                        room.settings.withVideo,
                        room.settings.videoSound,
                        room.settings.clipStartMode,
                        preset
                      )
                    }
                    disabled={!isOwner}
                  >
                    {preset} сек
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={60}
                  step={1}
                  className="menu__input multiplayer__timer-input"
                  value={room.settings.clipDurationSec}
                  onChange={(event) =>
                    onSettingsChange(
                      room.settings.answerTimerSec,
                      room.settings.revealTimerSec,
                      room.settings.quickFrameMode,
                      room.settings.quickFrameDurationMs,
                      room.settings.questionLimit,
                      room.settings.selectedAnimeIds,
                      room.settings.withVideo,
                      room.settings.videoSound,
                      room.settings.clipStartMode,
                      clampNumberInput(
                        event.target.value,
                        1,
                        60,
                        room.settings.clipDurationSec
                      )
                    )
                  }
                  disabled={!isOwner}
                />
              </div>
            </div>
          )}

          {room.settings.gameMode === "character" && (
            <div className="multiplayer__timer-item">
              <div className="menu__label">Персонажи</div>
              <label className="menu__title-item">
                <input
                  type="checkbox"
                  checked={room.settings.characterShowImageFromStart}
                  onChange={(event) =>
                    onCharacterSettingsChange({
                      characterShowImageFromStart: event.target.checked,
                    })
                  }
                  disabled={!isOwner}
                />
                <span>Показывать картинку сразу</span>
              </label>

              <div className="multiplayer__presets">
                {[30, 50, null].map((preset) => {
                  const key = preset === null ? "all" : String(preset);
                  const label = preset === null ? "Все" : `Топ-${preset}`;
                  const active = (room.settings.characterPositionLimit ?? null) === preset;
                  return (
                    <button
                      key={`character-pool-${key}`}
                      type="button"
                      className={active ? "chip chip--active" : "chip"}
                      onClick={() =>
                        onCharacterSettingsChange({ characterPositionLimit: preset })
                      }
                      disabled={!isOwner || active}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <div className="multiplayer__actions">
          {isOwner && (
            <>
              <button type="button" className="chip" onClick={selectAllAnimeInRoom}>
                {i18n.multiplayer.selectAllButton}
              </button>
              <button type="button" className="chip" onClick={deselectAllAnimeInRoom}>
                {i18n.multiplayer.deselectAllButton}
              </button>
            </>
          )}
        </div>
        <input
          className="menu__input menu__input--search"
          placeholder={i18n.menu.searchPlaceholder}
          value={animeFilter}
          onChange={(event) => setAnimeFilter(event.target.value)}
        />
        <div className="multiplayer__search-results">
          {visibleAnime.map((item) => (
            <label key={item.id} className="multiplayer__search-row">
              <span>{item.titleRu}</span>
              <input
                type="checkbox"
                checked={room.settings.selectedAnimeIds.includes(item.id)}
                onChange={() => toggleAnimeInRoom(item.id)}
                disabled={!isOwner}
              />
            </label>
          ))}
          {visibleAnime.length === 0 && (
            <div className="menu__hint">{i18n.menu.nothingFound}</div>
          )}
        </div>
        {isOwner && (
          <button type="button" className="btn btn--primary" onClick={onStart}>
            {i18n.multiplayer.startGameButton}
          </button>
        )}
      </div>

      <div className="multiplayer__card">
        <div className="menu__label">{interpolate(i18n.multiplayer.playersLabel, { count: room.players.length })}</div>
        <div className="multiplayer__players">
          {room.players.map((player) => (
            <PlayerRow
              key={player.userId}
              player={player}
              isOwner={room.ownerUserId === player.userId}
              canModerate={isOwner && player.userId !== user.id}
              onKick={() => onKick(player.userId)}
              onTransfer={() => onTransferOwner(player.userId)}
            />
          ))}
        </div>
      </div>

      {isOwner && (
        <div className="multiplayer__card">
          <div className="menu__label">{i18n.multiplayer.inviteSearchLabel}</div>
          <input
            className="menu__input menu__input--search"
            value={playerSearch}
            onChange={(event) => setPlayerSearch(event.target.value)}
            placeholder={i18n.multiplayer.loginPlaceholder}
          />
          <div className="multiplayer__search-results">
            {inviteCandidates.slice(0, 12).map((profile) => (
              <div key={profile.userId} className="multiplayer__search-row">
                <div className="multiplayer__search-user">
                  <AvatarImage avatarId={profile.avatarId} />
                  <span>{displayLogin(profile)}</span>
                </div>
                <button
                  type="button"
                  className={
                    profile.userId === invitePulseUserId
                      ? "btn multiplayer__invite-btn multiplayer__invite-btn--pulse"
                      : "btn multiplayer__invite-btn"
                  }
                  onClick={() => {
                    void handleInviteClick(profile.userId);
                  }}
                >
                  {profile.userId === inviteConfirmedUserId
                    ? i18n.multiplayer.inviteSentButton
                    : i18n.multiplayer.inviteButton}
                </button>
              </div>
            ))}
            {inviteCandidates.length === 0 && (
              <div className="menu__hint multiplayer__search-empty">
                {i18n.multiplayer.noMatchingUsers}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="multiplayer__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          {i18n.common.home}
        </button>
        {isOwner ? (
          <button type="button" className="btn" onClick={onDelete}>
            {i18n.multiplayer.deleteRoomButton}
          </button>
        ) : (
          <button type="button" className="btn" onClick={onLeave}>
            {i18n.multiplayer.leaveRoomButton}
          </button>
        )}
      </div>
    </div>
  );
}

type PlayerRowProps = {
  player: MultiplayerPlayer;
  isOwner: boolean;
  canModerate: boolean;
  onKick: () => void;
  onTransfer: () => void;
};

function PlayerRow({
  player,
  isOwner,
  canModerate,
  onKick,
  onTransfer,
}: PlayerRowProps) {
  return (
    <div className="multiplayer__player-row">
      <div className="multiplayer__player-main">
        <AvatarImage avatarId={player.avatarId} />
        <div>
          <div className="multiplayer__player-name">
            {displayLogin(player)}
            {isOwner && <span className="multiplayer__owner-tag">{i18n.multiplayer.ownerTag}</span>}
          </div>
          <div className="menu__hint">{player.login ? i18n.multiplayer.registered : i18n.multiplayer.guest}</div>
        </div>
      </div>
      {canModerate && (
        <div className="multiplayer__row-actions">
          <button type="button" className="chip" onClick={onTransfer}>
            {i18n.multiplayer.transferOwnerButton}
          </button>
          <button type="button" className="chip" onClick={onKick}>
            {i18n.multiplayer.kickButton}
          </button>
        </div>
      )}
    </div>
  );
}

type GameViewProps = {
  room: MultiplayerRoom;
  user: AuthUser;
  userId: string;
  currentRound: NonNullable<MultiplayerRoom["game"]>["rounds"][number];
  animeById: Map<string, Anime>;
  myAnswerAnimeId: string | null;
  onSelect: (animeId: string) => void;
  onBack: () => void;
  onLeave: () => void;
  onLogout: () => void;
  onUserUpdated: (user: AuthUser) => void;
};

function GameView({
  room,
  user,
  userId,
  currentRound,
  animeById,
  myAnswerAnimeId,
  onSelect,
  onBack,
  onLeave,
  onLogout,
  onUserUpdated,
}: GameViewProps) {
  const game = room.game;
  if (!game) return null;
  const isOpeningMode = game.gameMode === "opening";
  const isCharacterMode = game.gameMode === "character";
  const syncDebugEnabled = useMemo(() => loadMultiplayerSyncDebugEnabled(), []);
  const [nowMs, setNowMs] = useState(() => getServerSyncedNowMs());
  const [frameStatus, setFrameStatus] = useState<"loading" | "ready" | "error">("loading");
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [volumePercent, setVolumePercent] = useState<number>(() =>
    loadOpeningVolumePercent()
  );
  const [openingAudioReady, setOpeningAudioReady] = useState(false);
  const [openingVideoReady, setOpeningVideoReady] = useState(false);
  // Видео-метрики через `requestVideoFrameCallback` ещё не подключены;
  // оставлен только источник для дебаг-блока (выводит "--", не падая).
  const openingVideoFrameStats = null as OpeningVideoFrameStats | null;
  const openingStartedRoundRef = useRef<string | null>(null);
  const openingPreparedRoundRef = useRef<string | null>(null);
  const openingStopTimerRef = useRef<number | null>(null);
  const openingLastResyncAtRef = useRef<number>(0);
  const openingAudioRef = useRef<HTMLAudioElement | null>(null);
  const openingVideoRef = useRef<HTMLVideoElement | null>(null);
  const openingPrefetchKeyRef = useRef<string | null>(null);
  const hasOpeningVideo = isOpeningMode && currentRound.questionVideo.trim().length > 0;
  const openingAudioEnabled =
    isOpeningMode &&
    !(hasOpeningVideo && room.settings.withVideo && !room.settings.videoSound);
  const openingVideoSrc = isOpeningMode ? currentRound.questionVideo.trim() : "";
  const openingAudioSrc = isOpeningMode
    ? openingAudioEnabled
      ? currentRound.questionAudio || currentRound.questionVideo || ""
      : ""
    : "";
  const useVideoElementAudio =
    isOpeningMode &&
    hasOpeningVideo &&
    room.settings.withVideo &&
    room.settings.videoSound &&
    openingAudioSrc.trim().length > 0 &&
    openingAudioSrc.trim() === openingVideoSrc;
  const needsOpeningAudio =
    isOpeningMode &&
    !useVideoElementAudio &&
    openingAudioSrc.trim().length > 0;
  const openingMediaReady =
    !isOpeningMode ||
    ((!needsOpeningAudio || openingAudioReady) &&
      (!hasOpeningVideo || openingVideoReady));

  useEffect(() => {
    const timerId = window.setInterval(() => {
      setNowMs(getServerSyncedNowMs());
    }, MULTIPLAYER_TIMER_TICK_MS);
    return () => window.clearInterval(timerId);
  }, []);

  useEffect(() => {
    setNowMs(getServerSyncedNowMs());
  }, [
    game.phase,
    game.answerDeadlineAt,
    game.frameShowAt,
    game.frameHideAt,
    currentRound.mediaStartAt,
  ]);

  useEffect(() => {
    if (isOpeningMode) return;
    if (!currentRound.questionImage) {
      setFrameStatus("error");
      setFrameSrc(null);
      return;
    }

    let active = true;
    const image = new Image();
    setFrameStatus("loading");
    setFrameSrc(null);
    image.decoding = "async";
    image.onload = () => {
      if (!active) return;
      setFrameStatus("ready");
      setFrameSrc(currentRound.questionImage);
      reportMultiplayerFrameLoaded({
        roomId: room.id,
        questionId: currentRound.questionId,
      });
    };
    image.onerror = () => {
      if (!active) return;
      setFrameStatus("error");
      setFrameSrc(null);
    };
    image.src = currentRound.questionImage;

    return () => {
      active = false;
      image.onload = null;
      image.onerror = null;
      image.src = "";
    };
  }, [currentRound.questionId, currentRound.questionImage, isOpeningMode, room.id]);

  useEffect(() => {
    if (!isOpeningMode) return;
    setOpeningAudioReady(!needsOpeningAudio);
    setOpeningVideoReady(!hasOpeningVideo);
    openingStartedRoundRef.current = null;
    openingPreparedRoundRef.current = null;
    openingLastResyncAtRef.current = 0;
    if (openingStopTimerRef.current !== null) {
      window.clearTimeout(openingStopTimerRef.current);
      openingStopTimerRef.current = null;
    }
    const audio = openingAudioRef.current;
    const video = openingVideoRef.current;
    if (audio) {
      audio?.pause();
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore browsers that block seeking until metadata is ready.
      }
    }
    if (video) {
      video.pause();
      try {
        video.currentTime = 0;
      } catch {
        // Ignore browsers that block seeking until metadata is ready.
      }
    }
  }, [currentRound.questionId, hasOpeningVideo, isOpeningMode, needsOpeningAudio]);


  useEffect(() => {
    if (!isOpeningMode) return;
    if (!openingMediaReady) return;
    if (game.phase !== "answering" || game.isPaused) return;
    if (typeof currentRound.mediaStartAt === "number") return;

    const baseSec = Number.isFinite(currentRound.mediaClipStartSec)
      ? currentRound.mediaClipStartSec
      : 0;
    const prepareAndMaybeEmitLoaded = () => {
      const audio = openingAudioRef.current;
      const video = openingVideoRef.current;

      if (needsOpeningAudio && audio) {
        const audioDrift = Math.abs(audio.currentTime - baseSec);
        if (audioDrift >= OPENING_SYNC_AUDIO_SEEK_THRESHOLD_SEC) {
          try {
            audio.currentTime = baseSec;
          } catch {
            // Ignore browsers that block seeking until metadata is ready.
          }
        }
      }
      if (video) {
        const videoDrift = Math.abs(video.currentTime - baseSec);
        if (videoDrift >= OPENING_SYNC_VIDEO_SEEK_THRESHOLD_SEC) {
          try {
            video.currentTime = baseSec;
          } catch {
            // Ignore browsers that block seeking until metadata is ready.
          }
        }
      }

      const audioReadyAtStart =
        !needsOpeningAudio ||
        (audio !== null && audio.readyState >= 2 && Math.abs(audio.currentTime - baseSec) < 0.2);
      const videoReadyAtStart =
        !hasOpeningVideo ||
        (video !== null && video.readyState >= 2 && Math.abs(video.currentTime - baseSec) < 0.25);
      if (!audioReadyAtStart || !videoReadyAtStart) return;

      reportMultiplayerOpeningLoaded({
        roomId: room.id,
        questionId: currentRound.questionId,
      });
    };

    prepareAndMaybeEmitLoaded();
    const timerId = window.setInterval(
      prepareAndMaybeEmitLoaded,
      OPENING_SYNC_PENDING_LOADED_REPORT_INTERVAL_MS
    );
    return () => window.clearInterval(timerId);
  }, [
    currentRound.mediaClipStartSec,
    currentRound.mediaStartAt,
    currentRound.questionId,
    game.isPaused,
    game.phase,
    hasOpeningVideo,
    isOpeningMode,
    needsOpeningAudio,
    openingMediaReady,
    room.id,
  ]);

  useEffect(() => {
    if (!isOpeningMode) return;
    if (!openingMediaReady) return;
    if (game.phase !== "answering" || game.isPaused) return;
    if (typeof currentRound.mediaStartAt === "number") return;

    const refreshSyncState = () => {
      void forceRefreshMultiplayerState().catch(() => {
        // Keep retrying while waiting for media start sync.
      });
    };

    refreshSyncState();
    const timerId = window.setInterval(
      refreshSyncState,
      OPENING_SYNC_PENDING_REFRESH_INTERVAL_MS
    );
    return () => window.clearInterval(timerId);
  }, [
    currentRound.mediaStartAt,
    game.isPaused,
    game.phase,
    isOpeningMode,
    openingMediaReady,
  ]);

  useEffect(() => {
    if (!isOpeningMode) return;
    saveOpeningVolumePercent(volumePercent);
  }, [isOpeningMode, volumePercent]);

  useEffect(() => {
    if (!isOpeningMode) return;
    if (!openingMediaReady) return;
    if (game.phase !== "answering" || game.isPaused) return;

    const baseSec = Number.isFinite(currentRound.mediaClipStartSec)
      ? currentRound.mediaClipStartSec
      : 0;
    const roundKey = `${room.id}:${currentRound.questionId}:${baseSec}`;
    if (openingPreparedRoundRef.current === roundKey) return;
    openingPreparedRoundRef.current = roundKey;

    const audio = openingAudioRef.current;
    const video = openingVideoRef.current;
    if (needsOpeningAudio && audio) {
      try {
        audio.currentTime = baseSec;
      } catch {
        // Ignore browsers that block seeking until metadata is ready.
      }
    }
    if (video) {
      try {
        video.currentTime = baseSec;
      } catch {
        // Ignore browsers that block seeking until metadata is ready.
      }
    }
  }, [
    currentRound.mediaClipStartSec,
    currentRound.questionId,
    game.isPaused,
    game.phase,
    isOpeningMode,
    needsOpeningAudio,
    openingMediaReady,
    room.id,
  ]);


  useEffect(() => {
    if (!isOpeningMode) return;
    const volume = Math.max(0, Math.min(1, volumePercent / 100));
    if (needsOpeningAudio) {
      const audio = openingAudioRef.current;
      if (!audio) return;
      audio.volume = volume;
      return;
    }
    if (useVideoElementAudio) {
      const video = openingVideoRef.current;
      if (!video) return;
      video.volume = volume;
    }
  }, [
    currentRound.questionId,
    isOpeningMode,
    needsOpeningAudio,
    useVideoElementAudio,
    volumePercent,
  ]);

  useEffect(() => {
    if (!isOpeningMode) return;
    const audio = openingAudioRef.current;
    const video = openingVideoRef.current;
    if (needsOpeningAudio && !audio) return;
    if (!needsOpeningAudio && !video) return;

    const clearStopTimer = () => {
      if (openingStopTimerRef.current !== null) {
        window.clearTimeout(openingStopTimerRef.current);
        openingStopTimerRef.current = null;
      }
    };

    if (game.phase !== "answering" || game.isPaused) {
      clearStopTimer();
      audio?.pause();
      video?.pause();
      return;
    }
    if (typeof currentRound.mediaStartAt !== "number") {
      clearStopTimer();
      openingStartedRoundRef.current = null;
      openingLastResyncAtRef.current = 0;
      audio?.pause();
      video?.pause();
      return;
    }
    if (!openingMediaReady) return;

    const now = getServerSyncedNowMs();
    if (now < currentRound.mediaStartAt) return;

    const elapsedSec = Math.max(0, (now - currentRound.mediaStartAt) / 1000);
    const baseSec = Number.isFinite(currentRound.mediaClipStartSec)
      ? currentRound.mediaClipStartSec
      : 0;
    const clipDurationSec = Number.isFinite(currentRound.mediaClipDurationSec)
      ? currentRound.mediaClipDurationSec
      : room.settings.clipDurationSec;
    const clipEndSec = Math.max(baseSec, baseSec + clipDurationSec);
    const targetSec = Math.min(clipEndSec, Math.max(0, baseSec + elapsedSec));
    const remainingMs = Math.max(0, Math.round(clipDurationSec * 1000 - elapsedSec * 1000));
    const roundKey = `${room.id}:${currentRound.questionId}:${currentRound.mediaStartAt}:${baseSec}`;

    if (remainingMs <= 0) {
      clearStopTimer();
      audio?.pause();
      video?.pause();
      return;
    }

    const syncMediaPosition = (force: boolean): void => {
      const audioDriftSec = needsOpeningAudio && audio
        ? Math.abs(audio.currentTime - targetSec)
        : 0;
      const videoDriftSec = video ? Math.abs(video.currentTime - targetSec) : 0;
      const elapsedSinceStartMs = now - (currentRound.mediaStartAt ?? now);
      const isSettleWindow =
        elapsedSinceStartMs >= 0 && elapsedSinceStartMs <= OPENING_SYNC_SETTLE_WINDOW_MS;
      const audioSeekThresholdSec = isSettleWindow
        ? Math.min(OPENING_SYNC_AUDIO_SEEK_THRESHOLD_SEC, OPENING_SYNC_SETTLE_SEEK_THRESHOLD_SEC)
        : OPENING_SYNC_AUDIO_SEEK_THRESHOLD_SEC;
      const videoSeekThresholdSec = isSettleWindow
        ? Math.min(OPENING_SYNC_VIDEO_SEEK_THRESHOLD_SEC, OPENING_SYNC_SETTLE_SEEK_THRESHOLD_SEC)
        : OPENING_SYNC_VIDEO_SEEK_THRESHOLD_SEC;
      const hasLargeDrift = audioDriftSec >= 1.2 || videoDriftSec >= 1.2;
      const hasSeekableDrift =
        audioDriftSec >= audioSeekThresholdSec || videoDriftSec >= videoSeekThresholdSec;
      const resyncIntervalMs = isSettleWindow
        ? OPENING_SYNC_SETTLE_RESYNC_INTERVAL_MS
        : OPENING_SYNC_RESYNC_INTERVAL_MS;
      const shouldResyncBySeek = force || hasLargeDrift || hasSeekableDrift;
      if (!shouldResyncBySeek) return;
      if (!force && now - openingLastResyncAtRef.current < resyncIntervalMs) return;
      openingLastResyncAtRef.current = now;

      if (needsOpeningAudio && audio && (force || audioDriftSec >= audioSeekThresholdSec)) {
        try {
          audio.currentTime = targetSec;
        } catch {
          // Ignore browsers that block seeking until metadata is ready.
        }
      }

      if (video && (force || videoDriftSec >= videoSeekThresholdSec)) {
        try {
          video.currentTime = targetSec;
        } catch {
          // Ignore browsers that block seeking until metadata is ready.
        }
      }
    };

    if (openingStartedRoundRef.current !== roundKey) {
      openingStartedRoundRef.current = roundKey;
      openingPreparedRoundRef.current = roundKey;
      openingLastResyncAtRef.current = 0;
      syncMediaPosition(true);

      clearStopTimer();
      openingStopTimerRef.current = window.setTimeout(() => {
        openingAudioRef.current?.pause();
        openingVideoRef.current?.pause();
        openingStopTimerRef.current = null;
      }, remainingMs);
    } else {
      syncMediaPosition(false);
    }

    if (video && video.paused) {
      void video.play().catch(() => {
        // Autoplay can be blocked on some clients.
      });
    }
    if (needsOpeningAudio && audio && audio.paused) {
      void audio.play().catch(() => {
        // Autoplay can be blocked on some clients.
      });
    }
  }, [
    currentRound.mediaClipDurationSec,
    currentRound.mediaClipStartSec,
    currentRound.mediaStartAt,
    currentRound.questionId,
    game.isPaused,
    game.phase,
    isOpeningMode,
    needsOpeningAudio,
    nowMs,
    openingMediaReady,
    room.settings.clipDurationSec,
    room.id,
  ]);

  // Prefetch следующего опенинга, чтобы переход к новому раунду был быстрым.
  // Бэк раскрывает только URL без correctAnimeId, синхронизацию это не меняет —
  // mediaStartAt по-прежнему диктует сервер.
  useEffect(() => {
    if (!isOpeningMode || !game.nextRoundPrefetch) return;
    const useVideo = room.settings.withVideo;
    const src = useVideo
      ? game.nextRoundPrefetch.questionVideo
      : game.nextRoundPrefetch.questionAudio || game.nextRoundPrefetch.questionVideo;
    if (!src) return;
    const key = `${room.id}:${game.currentRound + 1}:${useVideo ? "v" : "a"}:${src}`;
    if (openingPrefetchKeyRef.current === key) return;
    openingPrefetchKeyRef.current = key;

    const el = useVideo
      ? document.createElement("video")
      : document.createElement("audio");
    // Видео тяжёлое — preload metadata (начало файла). Аудио — full preload.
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
  }, [
    isOpeningMode,
    game.nextRoundPrefetch?.questionAudio,
    game.nextRoundPrefetch?.questionVideo,
    game.currentRound,
    room.id,
    room.settings.withVideo,
  ]);

  useEffect(() => {
    return () => {
      if (openingStopTimerRef.current !== null) {
        window.clearTimeout(openingStopTimerRef.current);
        openingStopTimerRef.current = null;
      }
      openingAudioRef.current?.pause();
      openingVideoRef.current?.pause();
    };
  }, []);

  const answeredCount = room.players.reduce(
    (count, player) => count + (game.responses[player.userId] ? 1 : 0),
    0
  );

  const revealVotes =
    game.phase === "reveal" || game.phase === "finished"
      ? buildVotesByOption(room.players, game.revealResponses)
      : new Map<string, MultiplayerPlayer[]>();

  const currentPlayer =
    room.players.find((player) => player.userId === userId) ?? null;
  const myScore = currentPlayer?.score ?? 0;
  const myAnswered = currentPlayer?.answered ?? 0;
  const myCorrect = currentPlayer?.correct ?? 0;
  const myStreak = currentPlayer?.streak ?? 0;
  const myAccuracy =
    myAnswered > 0 ? Math.round((myCorrect / myAnswered) * 100) : 0;
  const pauseSecondsLeft =
    game.isPaused && game.pauseUntilAt
      ? Math.max(0, Math.ceil((game.pauseUntilAt - nowMs) / 1000))
      : 0;
  const answerTimerPhase =
    game.phase !== "answering"
      ? "result"
      : game.answerDeadlineAt === null
        ? "loading"
        : "answering";
  const answerSecondsLeft =
    game.phase !== "answering"
      ? 0
      : game.answerDeadlineAt === null
      ? room.settings.answerTimerSec
      : calcRoundSecondsLeft(game.answerDeadlineAt, nowMs);
  const myRevealAnswer = game.revealResponses[userId] ?? null;
  const revealedCorrectId =
    game.phase === "answering" ? null : currentRound.correctAnimeId ?? null;
  const quickFrameVisible =
    game.gameMode !== "frame" ||
    !game.quickFrameMode ||
    (game.frameShowAt !== null &&
      nowMs >= game.frameShowAt &&
      (game.frameHideAt === null ||
        nowMs < game.frameHideAt + MULTIPLAYER_QUICK_FRAME_HIDE_GRACE_MS));
  const hasQuickFrameStarted =
    game.gameMode !== "frame" ||
    !game.quickFrameMode ||
    (game.frameShowAt !== null && nowMs >= game.frameShowAt);
  const hasOpeningMediaStarted =
    game.gameMode !== "opening" ||
    (typeof currentRound.mediaStartAt === "number" &&
      nowMs >= currentRound.mediaStartAt);
  const hasQuestionMediaStarted = hasQuickFrameStarted && hasOpeningMediaStarted;
  const revealFrameVisible =
    game.gameMode === "frame" && (game.phase === "reveal" || game.phase === "finished");
  const showFrame =
    frameStatus === "ready" &&
    frameSrc !== null &&
    (quickFrameVisible || revealFrameVisible);
  const showOpeningVideo =
    isOpeningMode &&
    hasOpeningVideo &&
    openingMediaReady &&
    typeof currentRound.mediaStartAt === "number" &&
    nowMs >= currentRound.mediaStartAt;
  const debugServerOffsetMs = Math.round(getServerTimeOffsetMs());
  const debugAnswerDeadlineInMs =
    game.answerDeadlineAt === null ? null : game.answerDeadlineAt - nowMs;
  const debugRevealDeadlineInMs =
    game.revealUntilAt === null ? null : game.revealUntilAt - nowMs;
  const debugFrameShowInMs =
    game.frameShowAt === null ? null : game.frameShowAt - nowMs;
  const debugFrameHideInMs =
    game.frameHideAt === null ? null : game.frameHideAt - nowMs;
  const openingDebugBaseSec = Number.isFinite(currentRound.mediaClipStartSec)
    ? currentRound.mediaClipStartSec
    : 0;
  const openingDebugDurationSec = Number.isFinite(currentRound.mediaClipDurationSec)
    ? currentRound.mediaClipDurationSec
    : room.settings.clipDurationSec;
  const openingDebugClipEndSec = Math.max(
    openingDebugBaseSec,
    openingDebugBaseSec + openingDebugDurationSec
  );
  const openingDebugStartInMs =
    typeof currentRound.mediaStartAt === "number"
      ? currentRound.mediaStartAt - nowMs
      : null;
  const openingDebugTargetSec =
    typeof currentRound.mediaStartAt === "number"
      ? Math.min(
          openingDebugClipEndSec,
          Math.max(
            0,
            openingDebugBaseSec +
              Math.max(0, (nowMs - currentRound.mediaStartAt) / 1000)
          )
        )
      : null;
  const openingDebugAudioSec = needsOpeningAudio
    ? openingAudioRef.current?.currentTime ?? null
    : null;
  const openingDebugVideoSec = hasOpeningVideo
    ? openingVideoRef.current?.currentTime ?? null
    : null;
  const openingDebugAudioDriftMs =
    openingDebugTargetSec === null || openingDebugAudioSec === null
      ? null
      : (openingDebugAudioSec - openingDebugTargetSec) * 1000;
  const openingDebugVideoDriftMs =
    openingDebugTargetSec === null || openingDebugVideoSec === null
      ? null
      : (openingDebugVideoSec - openingDebugTargetSec) * 1000;
  const openingDebugAudioState = needsOpeningAudio
    ? {
        paused: openingAudioRef.current?.paused ?? null,
        readyState: openingAudioRef.current?.readyState ?? null,
      }
    : null;
  const openingDebugVideoState = hasOpeningVideo
    ? {
        paused: openingVideoRef.current?.paused ?? null,
        readyState: openingVideoRef.current?.readyState ?? null,
      }
    : null;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
      if (game.phase !== "answering") return;
      if (game.isPaused) return;
      if (!hasQuestionMediaStarted) return;
      if (myAnswerAnimeId !== null) return;

      let index = -1;
      if (
        event.key === "1" ||
        event.code === "Digit1" ||
        event.code === "Numpad1"
      ) {
        index = 0;
      } else if (
        event.key === "2" ||
        event.code === "Digit2" ||
        event.code === "Numpad2"
      ) {
        index = 1;
      } else if (
        event.key === "3" ||
        event.code === "Digit3" ||
        event.code === "Numpad3"
      ) {
        index = 2;
      } else if (
        event.key === "4" ||
        event.code === "Digit4" ||
        event.code === "Numpad4"
      ) {
        index = 3;
      }

      if (index < 0) return;
      const optionAnimeId = currentRound.optionAnimeIds[index];
      if (!optionAnimeId) return;
      event.preventDefault();
      onSelect(optionAnimeId);
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    game.phase,
    game.isPaused,
    hasQuestionMediaStarted,
    myAnswerAnimeId,
    currentRound.optionAnimeIds,
    onSelect,
  ]);

  return (
    <section className="game multiplayer-game">
      <div className="game__layout">
        <aside className="game__sidebar">
          <Header
            score={myScore}
            answered={myAnswered}
            accuracy={myAccuracy}
            sessionLength={game.rounds.length}
            streak={myStreak}
          />
          <div className="multiplayer-game__round">
            <div>{interpolate(i18n.multiplayer.roundLabel, { round: game.currentRound + 1 })}</div>
            <div className="menu__hint">
              {interpolate(i18n.multiplayer.answersLabel, { answered: answeredCount, total: room.players.length })}
            </div>
            {game.isPaused && (
              <div className="menu__hint">
                {interpolate(i18n.multiplayer.pausedOwnerReconnect, { seconds: pauseSecondsLeft })}
              </div>
            )}
          </div>
          {isOpeningMode && (
            <div className="game__volume">
              <label htmlFor="multiplayer-opening-volume" className="game__volume-label">
                  Громкость
              </label>
              <div className="game__volume-row">
                <input
                  id="multiplayer-opening-volume"
                  className="game__volume-range"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={volumePercent}
                  onChange={(event) => {
                    const parsed = Number(event.target.value);
                    if (!Number.isFinite(parsed)) return;
                    setVolumePercent(Math.max(0, Math.min(100, Math.round(parsed))));
                  }}
                />
                <span className="game__volume-value">{volumePercent}%</span>
              </div>
            </div>
          )}
          <button type="button" className="btn game__exit" onClick={onLeave}>
            {i18n.multiplayer.leaveRoomButton}
          </button>
        </aside>

        <div className="game__main">
          {isCharacterMode ? (
            <div className="character-stage" aria-live="polite">
              <div className="character-stage__name">
                {currentRound.characterName ?? ""}
              </div>
              {(room.settings.characterShowImageFromStart ||
                game.phase !== "answering") && currentRound.characterImage && (
                <img
                  className="character-stage__image"
                  src={currentRound.characterImage}
                  alt={currentRound.characterName ?? "character"}
                  loading="eager"
                />
              )}
            </div>
          ) : (
          <div className="game__frame" aria-live="polite">
            {!isOpeningMode && (
              <>
                {showFrame ? (
                  <img src={frameSrc} alt={i18n.multiplayer.frameAlt} loading="eager" />
                ) : null}
                {frameStatus === "error" && (
                  <div className="game__frame-loader">{i18n.multiplayer.frameNotFound}</div>
                )}
                {frameStatus === "ready" && !showFrame && (
                  <div className="game__frame-hidden" aria-hidden="true" />
                )}
              </>
            )}
            {isOpeningMode && (
              <>
                {needsOpeningAudio && (
                  <audio
                  ref={openingAudioRef}
                  preload="auto"
                  src={openingAudioSrc}
                  onLoadedData={() => setOpeningAudioReady(true)}
                  onCanPlay={() => setOpeningAudioReady(true)}
                  onError={() => setOpeningAudioReady(false)}
                  />
                )}
                {hasOpeningVideo ? (
                  <>
                    <video
                      ref={openingVideoRef}
                      preload="auto"
                      src={currentRound.questionVideo}
                      muted={!useVideoElementAudio}
                      playsInline
                      style={{ visibility: showOpeningVideo ? "visible" : "hidden" }}
                      onLoadedData={() => setOpeningVideoReady(true)}
                      onCanPlay={() => setOpeningVideoReady(true)}
                      onError={() => setOpeningVideoReady(true)}
                    />
                    {!showOpeningVideo && (
                      <div className="game__frame-hidden game__frame-hidden--sync" />
                    )}
                  </>
                ) : (
                  <div className="game__frame-hidden game__frame-hidden--sync" />
                )}
              </>
             )}
          </div>
          )}

          {syncDebugEnabled && (
            <div className="multiplayer-sync-debug" aria-live="off">
              <div className="multiplayer-sync-debug__title">Sync debug</div>
              <div className="multiplayer-sync-debug__row">
                <span>phase</span>
                <strong>{game.isPaused ? game.phase + " (paused)" : game.phase}</strong>
              </div>
              <div className="multiplayer-sync-debug__row">
                <span>round</span>
                <strong>{String(game.currentRound + 1) + "/" + String(game.rounds.length)}</strong>
              </div>
              <div className="multiplayer-sync-debug__row">
                <span>server offset</span>
                <strong>{formatDebugMs(debugServerOffsetMs)}</strong>
              </div>
              <div className="multiplayer-sync-debug__row">
                <span>answer deadline</span>
                <strong>{formatDebugMs(debugAnswerDeadlineInMs)}</strong>
              </div>
              <div className="multiplayer-sync-debug__row">
                <span>reveal deadline</span>
                <strong>{formatDebugMs(debugRevealDeadlineInMs)}</strong>
              </div>

              {isOpeningMode ? (
                <>
                  <div className="multiplayer-sync-debug__row">
                    <span>media ready</span>
                    <strong>{openingMediaReady ? "ready" : "loading"}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>media start in</span>
                    <strong>{formatDebugMs(openingDebugStartInMs)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>target time</span>
                    <strong>{formatDebugSeconds(openingDebugTargetSec)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>audio current</span>
                    <strong>{formatDebugSeconds(openingDebugAudioSec)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>audio drift</span>
                    <strong>{formatDebugMs(openingDebugAudioDriftMs) + " (" + formatDebugFrames(openingDebugAudioDriftMs) + ")"}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>video current</span>
                    <strong>{formatDebugSeconds(openingDebugVideoSec)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>video drift</span>
                    <strong>{formatDebugMs(openingDebugVideoDriftMs) + " (" + formatDebugFrames(openingDebugVideoDriftMs) + ")"}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>audio state</span>
                    <strong>{formatDebugMediaState(openingDebugAudioState)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>video state</span>
                    <strong>{formatDebugMediaState(openingDebugVideoState)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>decoded fps</span>
                    <strong>{formatDebugRate(openingVideoFrameStats?.decodedFps ?? null, "fps")}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>dropped fps</span>
                    <strong>{formatDebugRate(openingVideoFrameStats?.droppedFps ?? null, "fps")}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>frames total/drop</span>
                    <strong>
                      {String(openingVideoFrameStats?.totalFrames ?? "--") + "/" + String(openingVideoFrameStats?.droppedFrames ?? "--")}
                    </strong>
                  </div>
                </>
              ) : (
                <>
                  <div className="multiplayer-sync-debug__row">
                    <span>quick frame visible</span>
                    <strong>{quickFrameVisible ? "yes" : "no"}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>frame show in</span>
                    <strong>{formatDebugMs(debugFrameShowInMs)}</strong>
                  </div>
                  <div className="multiplayer-sync-debug__row">
                    <span>frame hide in</span>
                    <strong>{formatDebugMs(debugFrameHideInMs)}</strong>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="game__answers">
            <div className="options multiplayer-game__options">
              {currentRound.optionAnimeIds.map((optionAnimeId) => {
                const anime = animeById.get(optionAnimeId);
                const title = anime?.titleRu ?? optionAnimeId;
                const isSelected = myAnswerAnimeId === optionAnimeId;

                let stateClass = "";
                if (game.phase === "reveal" || game.phase === "finished") {
                  if (revealedCorrectId !== null && optionAnimeId === revealedCorrectId) {
                    stateClass = "option option--correct";
                  } else if (isSelected && myRevealAnswer?.isCorrect === true) {
                    stateClass = "option option--correct";
                  } else if (isSelected && myRevealAnswer?.isCorrect === false) {
                    stateClass = "option option--wrong";
                  } else {
                    stateClass = "option";
                  }
                } else {
                  stateClass = isSelected ? "option option--selected" : "option";
                }

                const voters = revealVotes.get(optionAnimeId) ?? [];

                return (
                  <button
                    key={optionAnimeId}
                    type="button"
                    className={stateClass}
                    onClick={() => onSelect(optionAnimeId)}
                    disabled={
                      game.phase !== "answering" ||
                      game.isPaused ||
                      !hasQuestionMediaStarted ||
                      myAnswerAnimeId !== null
                    }
                  >
                    <span className="option__title">{title}</span>
                    {(game.phase === "reveal" || game.phase === "finished") && (
                      <VotesPreview voters={voters} />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <aside className="game__spacer-right multiplayer-game__spacer">
          <div className="multiplayer-game__account">
            <button
              type="button"
              className="btn btn--ghost multiplayer-game__account-btn"
              onClick={onBack}
            >
              {i18n.common.home}
            </button>
            <div className="multiplayer-game__account-main">
              <AvatarImage
                className="multiplayer-game__account-avatar"
                avatarId={user.avatarId}
              />
              <div className="multiplayer-game__account-meta">
                <strong>{displayLogin(user)}</strong>
                {room.ownerUserId === userId && (
                  <span className="multiplayer-game__owner-label">{i18n.multiplayer.lobbyOwnerLabel}</span>
                )}
                <span className="multiplayer-game__account-score">{interpolate(i18n.multiplayer.scoreLabel, { score: myScore })}</span>
              </div>
            </div>
            <button
              type="button"
              className="btn multiplayer-game__account-btn"
              onClick={onLogout}
            >
              {i18n.common.logout}
            </button>
            <ProfileMenu user={user} onUpdated={onUserUpdated} />
          </div>
          <RoundTimer
            phase={answerTimerPhase}
            secondsLeft={answerSecondsLeft}
            totalSeconds={room.settings.answerTimerSec}
          />
        </aside>
      </div>
    </section>
  );
}

type FinishedViewProps = {
  room: MultiplayerRoom;
  user: AuthUser;
  sortedPlayers: MultiplayerPlayer[];
  onBack: () => void;
  onLeave: () => void;
  onDelete: () => void;
  onReset: () => void;
};

function FinishedView({
  room,
  user,
  sortedPlayers,
  onBack,
  onLeave,
  onDelete,
  onReset,
}: FinishedViewProps) {
  const isOwner = room.ownerUserId === user.id;
  const firstCorrectLeaders = findFirstCorrectLeaders(
    sortedPlayers.map((player) => ({
      userId: player.userId,
      firstCorrect: player.firstCorrect ?? 0,
    }))
  );
  const leaderNames = firstCorrectLeaders.leaderUserIds
    .map((userId) => {
      const player = sortedPlayers.find((entry) => entry.userId === userId);
      return player ? displayLogin(player) : userId;
    })
    .join(", ");
  const firstCorrectLeaderText =
    firstCorrectLeaders.count > 0
      ? interpolate(i18n.multiplayer.firstCorrectLeaderValue, {
          leaders: leaderNames,
          count: firstCorrectLeaders.count,
        })
      : i18n.multiplayer.firstCorrectLeaderNone;

  return (
    <div className="multiplayer__finished">
      <h2 className="multiplayer__title">{i18n.multiplayer.matchFinishedTitle}</h2>
      <div className="multiplayer__metric">
        <span className="menu__label">{i18n.multiplayer.firstCorrectLeaderLabel}</span>
        <strong>{firstCorrectLeaderText}</strong>
      </div>
      <div className="multiplayer__leaderboard">
        {sortedPlayers.map((player, index) => (
          <div key={player.userId} className="multiplayer__leaderboard-row">
            <span>#{index + 1}</span>
            <AvatarImage avatarId={player.avatarId} />
            <span>{displayLogin(player)}</span>
            <span className="multiplayer__leaderboard-first-correct">
              {interpolate(i18n.multiplayer.firstCorrectCount, {
                count: player.firstCorrect ?? 0,
              })}
            </span>
            <span>{player.score} {i18n.multiplayer.pointsShort}</span>
          </div>
        ))}
      </div>

      <div className="multiplayer__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          {i18n.common.home}
        </button>
        <button type="button" className="btn" onClick={onReset}>
          {i18n.multiplayer.backToLobbyButton}
        </button>
        {isOwner ? (
          <button type="button" className="btn" onClick={onDelete}>
            {i18n.multiplayer.deleteRoomButton}
          </button>
        ) : (
          <button type="button" className="btn" onClick={onLeave}>
            {i18n.multiplayer.leaveRoomButton}
          </button>
        )}
      </div>
    </div>
  );
}

function buildVotesByOption(
  players: MultiplayerPlayer[],
  responses: Record<string, { animeId: string }>
): Map<string, MultiplayerPlayer[]> {
  const byId = new Map<string, MultiplayerPlayer[]>();
  const playerMap = new Map(players.map((player) => [player.userId, player]));

  for (const [userId, answer] of Object.entries(responses)) {
    const player = playerMap.get(userId);
    if (!player) continue;
    if (!byId.has(answer.animeId)) {
      byId.set(answer.animeId, []);
    }
    byId.get(answer.animeId)?.push(player);
  }

  return byId;
}

type VotesPreviewProps = {
  voters: MultiplayerPlayer[];
};

function VotesPreview({ voters }: VotesPreviewProps) {
  if (voters.length === 0) {
    return <span className="multiplayer__votes-empty">{i18n.multiplayer.noVotes}</span>;
  }

  const visible = voters.slice(0, 4);
  const overflow = Math.max(0, voters.length - 3);
  const collapseFourth = voters.length > 4;

  return (
    <span className="multiplayer__votes">
      {visible.map((player, index) => {
        if (index === 3 && collapseFourth) {
          return (
            <span key="overflow" className="multiplayer__votes-more">
              +{overflow}
            </span>
          );
        }
        return (
          <AvatarImage
            key={player.userId}
            avatarId={player.avatarId}
            alt={displayLogin(player)}
          />
        );
      })}
    </span>
  );
}




































