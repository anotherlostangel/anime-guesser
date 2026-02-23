import { useEffect, useMemo, useRef, useState } from "react";
import type { AuthUser } from "../lib/auth";
import { getAvatarPath } from "../lib/avatars";
import type { Anime, Question } from "../lib/data";
import Header from "./Header";
import {
  type ActionResult,
  buildInvitePath,
  createRoom,
  deleteRoom,
  findMyRoom,
  getMultiplayerState,
  invitePlayerDirect,
  joinRoomByDirectInvite,
  joinRoomByInvite,
  kickPlayer,
  leaveRoom,
  listInvitedRooms,
  parseInviteSearch,
  regenerateInviteLink,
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

type MultiplayerProps = {
  user: AuthUser;
  anime: Anime[];
  questions: Question[];
  onBack: () => void;
  onLogout: () => void;
};

type Feedback = {
  tone: "info" | "error";
  text: string;
};

const DEFAULT_ANSWER_TIMER = 15;
const DEFAULT_REVEAL_TIMER = 6;
const DEFAULT_QUESTION_LIMIT = 20;
const ONLINE_SEARCH_POLL_MS = 2000;

function displayLogin(user: { login: string | null; nickname: string }): string {
  const login = user.login?.trim() ?? "";
  if (login.length > 0) return login;
  const nickname = user.nickname.trim();
  if (nickname.length > 0) return nickname;
  return "user";
}

export default function Multiplayer({
  user,
  anime,
  questions,
  onBack,
  onLogout,
}: MultiplayerProps) {
  const [snapshot, setSnapshot] = useState<MultiplayerState>(() =>
    getMultiplayerState()
  );
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const [createAnswerTimer, setCreateAnswerTimer] = useState(DEFAULT_ANSWER_TIMER);
  const [createRevealTimer, setCreateRevealTimer] = useState(DEFAULT_REVEAL_TIMER);
  const [createQuestionLimit, setCreateQuestionLimit] = useState(
    DEFAULT_QUESTION_LIMIT
  );
  const [createSelectedAnimeIds, setCreateSelectedAnimeIds] = useState<string[]>([]);
  const [joinRoomId, setJoinRoomId] = useState("");
  const [joinInviteCode, setJoinInviteCode] = useState("");
  const [playerSearch, setPlayerSearch] = useState("");
  const [onlinePlayers, setOnlinePlayers] = useState<OnlinePlayer[]>([]);

  const inviteQueryHandledRef = useRef(false);
  const maxQuestionLimit = Math.max(1, Math.min(200, questions.length));

  const animeById = useMemo(() => {
    const map = new Map<string, Anime>();
    anime.forEach((item) => map.set(item.id, item));
    return map;
  }, [anime]);

  const myRoom = useMemo(() => findMyRoom(snapshot, user.id), [snapshot, user.id]);
  const invitedRooms = useMemo(
    () => listInvitedRooms(snapshot, user.id),
    [snapshot, user.id]
  );

  useEffect(() => subscribeMultiplayerState(setSnapshot), []);

  useEffect(() => {
    setCreateQuestionLimit((current) =>
      Math.max(1, Math.min(maxQuestionLimit, current))
    );
  }, [maxQuestionLimit]);

  useEffect(() => {
    const animeIds = anime.map((item) => item.id);
    const idSet = new Set(animeIds);
    setCreateSelectedAnimeIds((current) => {
      const filtered = current.filter((id) => idSet.has(id));
      if (filtered.length > 0) return filtered;
      return animeIds;
    });
  }, [anime]);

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
        roomId: parsed.roomId,
        inviteCode: parsed.inviteCode,
        user,
      });
      if (result.ok) {
        setFeedback({ tone: "info", text: "Connected by invite link." });
      } else {
        setFeedback({ tone: "error", text: result.error });
      }
    })();

    window.history.replaceState({}, "", "/multiplayer");
  }, [myRoom, user]);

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
    setFeedback({ tone: "error", text: errorText });
  }

  function setInfo(text: string) {
    setFeedback({ tone: "info", text });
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

  function toggleCreateAnime(animeId: string) {
    setCreateSelectedAnimeIds((current) => {
      const exists = current.includes(animeId);
      if (exists) {
        const filtered = current.filter((item) => item !== animeId);
        return filtered.length > 0 ? filtered : current;
      }
      return [...current, animeId];
    });
  }

  function selectAllCreateAnime() {
    setCreateSelectedAnimeIds(anime.map((item) => item.id));
  }

  async function handleCreateRoom() {
    const result = await runAction(() =>
      createRoom({
        owner: user,
        answerTimerSec: createAnswerTimer,
        revealTimerSec: createRevealTimer,
        questionLimit: createQuestionLimit,
        selectedAnimeIds: createSelectedAnimeIds,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo("Room created.");
  }

  async function handleJoinByCode() {
    if (!joinRoomId.trim() || !joinInviteCode.trim()) {
      setError("Provide room id and invite code.");
      return;
    }

    const result = await runAction(() =>
      joinRoomByInvite({
        roomId: joinRoomId.trim(),
        inviteCode: joinInviteCode.trim(),
        user,
      })
    );
    if (!result.ok) {
      return;
    }
    setJoinRoomId("");
    setJoinInviteCode("");
    setInfo("Joined room.");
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
    setInfo("Direct invite accepted.");
  }

  async function handleLeaveRoom(room: MultiplayerRoom) {
    const result = await runAction(() =>
      leaveRoom({ roomId: room.id, userId: user.id })
    );
    if (!result.ok) {
      return;
    }
    setInfo("Left room.");
  }

  async function handleDeleteRoom(room: MultiplayerRoom) {
    const result = await runAction(() =>
      deleteRoom({ roomId: room.id, ownerUserId: user.id })
    );
    if (!result.ok) {
      return;
    }
    setInfo("Room deleted.");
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
    setInfo("Invite link regenerated.");
  }

  async function handleInvitePlayer(room: MultiplayerRoom, targetUserId: string) {
    const result = await runAction(() =>
      invitePlayerDirect({
        roomId: room.id,
        ownerUserId: user.id,
        targetUserId,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo("Player added to direct invite list.");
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
    setInfo("Player kicked.");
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
    setInfo("Ownership transferred.");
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
    setInfo("Game started.");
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
        ownerUserId: user.id,
      })
    );
    if (!result.ok) {
      return;
    }
    setInfo("Room moved back to lobby.");
  }

  async function copyInvite(room: MultiplayerRoom) {
    if (typeof window === "undefined") return;
    const fullUrl = `${window.location.origin}${buildInvitePath(room)}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setInfo("Invite link copied.");
    } catch {
      setError("Could not copy invite link.");
    }
  }

  function handleRoomSettingsChange(
    room: MultiplayerRoom,
    answerTimerSec: number,
    revealTimerSec: number,
    questionLimit: number,
    selectedAnimeIds: string[]
  ) {
    void runAction(() =>
      updateRoomTimers({
        roomId: room.id,
        ownerUserId: user.id,
        answerTimerSec,
        revealTimerSec,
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
          Home
        </button>
        <div className="account__main">
          <img
            className="account__avatar"
            src={getAvatarPath(user.avatarId)}
            alt=""
            loading="lazy"
          />
          <div className="account__meta">
            <strong>{displayLogin(user)}</strong>
            <span>{user.isGuest ? "guest account" : "registered account"}</span>
          </div>
        </div>
        <button type="button" className="btn" onClick={onLogout}>
          Logout
        </button>
      </header>

      <section className="panel multiplayer">
        <div className="menu__badge">Multiplayer</div>
        <h1 className="title">Collaborative Room</h1>
        <p className="subtitle">
          Closed rooms with invite links and owner controls.
        </p>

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
            <div className="multiplayer__shell">
              <div className="multiplayer__card">
                <h2 className="multiplayer__title">Create Room</h2>
                <div className="multiplayer__slider-group">
                  <label>
                    Answer timer: {createAnswerTimer}s
                    <input
                      type="range"
                      min={1}
                      max={60}
                      value={createAnswerTimer}
                      onChange={(event) => {
                        setCreateAnswerTimer(Number(event.target.value));
                      }}
                    />
                  </label>
                  <label>
                    Post-round pause: {createRevealTimer}s
                    <input
                      type="range"
                      min={1}
                      max={60}
                      value={createRevealTimer}
                      onChange={(event) => {
                        setCreateRevealTimer(Number(event.target.value));
                      }}
                    />
                  </label>
                  <label>
                    Rounds: {createQuestionLimit}
                    <input
                      type="range"
                      min={1}
                      max={maxQuestionLimit}
                      value={createQuestionLimit}
                      onChange={(event) => {
                        setCreateQuestionLimit(Number(event.target.value));
                      }}
                    />
                  </label>
                </div>
                <div className="multiplayer__actions">
                  <span className="menu__hint">
                    Anime pool: {createSelectedAnimeIds.length}
                  </span>
                  <button type="button" className="chip" onClick={selectAllCreateAnime}>
                    Select all
                  </button>
                </div>
                <div className="multiplayer__search-results">
                  {anime.slice(0, 80).map((item) => (
                    <label key={item.id} className="multiplayer__search-row">
                      <span>{item.titleRu}</span>
                      <input
                        type="checkbox"
                        checked={createSelectedAnimeIds.includes(item.id)}
                        onChange={() => toggleCreateAnime(item.id)}
                      />
                    </label>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={handleCreateRoom}
                >
                  Create room
                </button>
              </div>

              <div className="multiplayer__card">
                <h2 className="multiplayer__title">Join by Code</h2>
                <div className="multiplayer__join">
                  <input
                    className="menu__input"
                    placeholder="Room id"
                    value={joinRoomId}
                    onChange={(event) => setJoinRoomId(event.target.value)}
                  />
                  <input
                    className="menu__input"
                    placeholder="Invite code"
                    value={joinInviteCode}
                    onChange={(event) => setJoinInviteCode(event.target.value)}
                  />
                </div>
                <button type="button" className="btn" onClick={handleJoinByCode}>
                  Join room
                </button>
              </div>
            </div>

            {invitedRooms.length > 0 && (
              <div className="multiplayer__invites">
                <div className="menu__label">Direct Invites</div>
                <div className="multiplayer__invite-list">
                  {invitedRooms.map((room) => (
                    <div key={room.id} className="multiplayer__invite-row">
                      <span>
                        Room <code>{room.id}</code>
                      </span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => handleDirectJoin(room.id)}
                      >
                        Accept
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
            onSettingsChange={(answerTimerSec, revealTimerSec, questionLimit, selectedAnimeIds) =>
              handleRoomSettingsChange(
                myRoom,
                answerTimerSec,
                revealTimerSec,
                questionLimit,
                selectedAnimeIds
              )
            }
            knownProfiles={onlinePlayers}
            playerSearch={playerSearch}
            setPlayerSearch={setPlayerSearch}
            allAnime={anime}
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
  onInvitePlayer: (targetUserId: string) => void;
  onSettingsChange: (
    answerTimerSec: number,
    revealTimerSec: number,
    questionLimit: number,
    selectedAnimeIds: string[]
  ) => void;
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
}: LobbyViewProps) {
  const now = Date.now();
  const invitePath = buildInvitePath(room);
  const inviteExpiresInSec = Math.max(
    0,
    Math.ceil((room.invite.expiresAt - now) / 1000)
  );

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

  function toggleAnimeInRoom(animeId: string) {
    if (!isOwner) return;
    const current = room.settings.selectedAnimeIds;
    if (current.includes(animeId)) {
      const next = current.filter((item) => item !== animeId);
      if (next.length === 0) return;
      onSettingsChange(
        room.settings.answerTimerSec,
        room.settings.revealTimerSec,
        room.settings.questionLimit,
        next
      );
      return;
    }

    onSettingsChange(
      room.settings.answerTimerSec,
      room.settings.revealTimerSec,
      room.settings.questionLimit,
      [...current, animeId]
    );
  }

  function selectAllAnimeInRoom() {
    if (!isOwner) return;
    onSettingsChange(
      room.settings.answerTimerSec,
      room.settings.revealTimerSec,
      room.settings.questionLimit,
      allAnime.map((item) => item.id)
    );
  }

  return (
    <div className="multiplayer__room">
      <div className="multiplayer__row">
        <span>
          Room: <code>{room.id}</code>
        </span>
        <span>
          Owner:{" "}
          <strong>
            {displayLogin(
              room.players.find((player) => player.userId === room.ownerUserId) ?? {
                login: null,
                nickname: "unknown",
              }
            )}
          </strong>
        </span>
      </div>

      <div className="multiplayer__room-grid">
        <div className="multiplayer__card">
          <div className="menu__label">Invite Link</div>
          <div className="multiplayer__invite-url">
            <code>{invitePath}</code>
          </div>
          <div className="menu__hint">
            Expires in {inviteExpiresInSec} sec (max 60 minutes).
          </div>
          <div className="multiplayer__actions">
            <button type="button" className="btn" onClick={onCopyInvite}>
              Copy
            </button>
            {isOwner && (
              <button type="button" className="btn" onClick={onRegenerateInvite}>
                Regenerate
              </button>
            )}
          </div>
        </div>

        <div className="multiplayer__card">
          <div className="menu__label">Room Timers</div>
          <div className="multiplayer__slider-group">
            <label>
              Answer: {room.settings.answerTimerSec}s
              <input
                type="range"
                min={1}
                max={60}
                value={room.settings.answerTimerSec}
                onChange={(event) =>
                  onSettingsChange(
                    Number(event.target.value),
                    room.settings.revealTimerSec,
                    room.settings.questionLimit,
                    room.settings.selectedAnimeIds
                  )
                }
                disabled={!isOwner}
              />
            </label>
            <label>
              Reveal pause: {room.settings.revealTimerSec}s
              <input
                type="range"
                min={1}
                max={60}
                value={room.settings.revealTimerSec}
                onChange={(event) =>
                  onSettingsChange(
                    room.settings.answerTimerSec,
                    Number(event.target.value),
                    room.settings.questionLimit,
                    room.settings.selectedAnimeIds
                  )
                }
                disabled={!isOwner}
              />
            </label>
            <label>
              Rounds: {room.settings.questionLimit}
              <input
                type="range"
                min={1}
                max={200}
                value={room.settings.questionLimit}
                onChange={(event) =>
                  onSettingsChange(
                    room.settings.answerTimerSec,
                    room.settings.revealTimerSec,
                    Number(event.target.value),
                    room.settings.selectedAnimeIds
                  )
                }
                disabled={!isOwner}
              />
            </label>
          </div>
          <div className="multiplayer__actions">
            <span className="menu__hint">
              Anime pool: {room.settings.selectedAnimeIds.length}
            </span>
            {isOwner && (
              <button type="button" className="chip" onClick={selectAllAnimeInRoom}>
                Select all
              </button>
            )}
          </div>
          <div className="multiplayer__search-results">
            {allAnime.slice(0, 80).map((item) => (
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
          </div>
          {isOwner && (
            <button type="button" className="btn btn--primary" onClick={onStart}>
              Start game
            </button>
          )}
        </div>
      </div>

      <div className="multiplayer__card">
        <div className="menu__label">Players ({room.players.length}/99)</div>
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
          <div className="menu__label">Invite via Search</div>
          <input
            className="menu__input menu__input--search"
            value={playerSearch}
            onChange={(event) => setPlayerSearch(event.target.value)}
            placeholder="Login"
          />
          <div className="multiplayer__search-results">
            {inviteCandidates.slice(0, 12).map((profile) => (
              <div key={profile.userId} className="multiplayer__search-row">
                <div className="multiplayer__search-user">
                  <img src={getAvatarPath(profile.avatarId)} alt="" loading="lazy" />
                  <span>{displayLogin(profile)}</span>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onInvitePlayer(profile.userId)}
                >
                  Invite
                </button>
              </div>
            ))}
            {inviteCandidates.length === 0 && (
              <div className="menu__hint">No matching users found.</div>
            )}
          </div>
        </div>
      )}

      <div className="multiplayer__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          Home
        </button>
        {isOwner ? (
          <button type="button" className="btn" onClick={onDelete}>
            Delete room
          </button>
        ) : (
          <button type="button" className="btn" onClick={onLeave}>
            Leave room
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
        <img src={getAvatarPath(player.avatarId)} alt="" loading="lazy" />
        <div>
          <div className="multiplayer__player-name">
            {displayLogin(player)}
            {isOwner && <span className="multiplayer__owner-tag">owner</span>}
          </div>
          <div className="menu__hint">{player.login ? "registered" : "guest"}</div>
        </div>
      </div>
      {canModerate && (
        <div className="multiplayer__row-actions">
          <button type="button" className="chip" onClick={onTransfer}>
            Transfer owner
          </button>
          <button type="button" className="chip" onClick={onKick}>
            Kick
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
}: GameViewProps) {
  const game = room.game;
  if (!game) return null;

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
  const myAccuracy =
    myAnswered > 0 ? Math.round((myCorrect / myAnswered) * 100) : 0;
  const pauseSecondsLeft =
    game.isPaused && game.pauseUntilAt
      ? Math.max(0, Math.ceil((game.pauseUntilAt - Date.now()) / 1000))
      : 0;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
      if (game.phase !== "answering") return;
      if (game.isPaused) return;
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
  }, [game.phase, game.isPaused, myAnswerAnimeId, currentRound.optionAnimeIds, onSelect]);

  return (
    <section className="game multiplayer-game">
      <div className="game__layout">
        <aside className="game__sidebar">
          <Header
            score={myScore}
            answered={myAnswered}
            accuracy={myAccuracy}
            sessionLength={game.rounds.length}
          />
          <div className="multiplayer-game__round">
            <div>Round {game.currentRound + 1}</div>
            <div className="menu__hint">
              Answers {answeredCount}/{room.players.length}
            </div>
            {game.isPaused && (
              <div className="menu__hint">
                Paused for owner reconnect: {pauseSecondsLeft}s
              </div>
            )}
          </div>
          <button type="button" className="btn game__exit" onClick={onLeave}>
            Leave room
          </button>
        </aside>

        <div className="game__main">
          <div className="game__frame" aria-live="polite">
            {currentRound.questionImage ? (
              <img src={currentRound.questionImage} alt="Anime frame" loading="eager" />
            ) : (
              <div className="game__frame-loader">Frame not found.</div>
            )}
          </div>

          <div className="game__answers">
            <div className="options multiplayer-game__options">
              {currentRound.optionAnimeIds.map((optionAnimeId) => {
                const anime = animeById.get(optionAnimeId);
                const title = anime?.titleRu ?? optionAnimeId;
                const isSelected = myAnswerAnimeId === optionAnimeId;
                const isCorrect = optionAnimeId === currentRound.correctAnimeId;

                let stateClass = "";
                if (game.phase === "reveal" || game.phase === "finished") {
                  if (isCorrect) {
                    stateClass = "option option--correct";
                  } else if (isSelected && !isCorrect) {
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
              Home
            </button>
            <div className="multiplayer-game__account-main">
              <img
                className="multiplayer-game__account-avatar"
                src={getAvatarPath(user.avatarId)}
                alt=""
                loading="lazy"
              />
              <div className="multiplayer-game__account-meta">
                <strong>{displayLogin(user)}</strong>
                <span>{user.isGuest ? "guest account" : "registered account"}</span>
                {room.ownerUserId === userId && (
                  <span className="multiplayer-game__owner-label">Lobby owner</span>
                )}
                <span className="multiplayer-game__account-score">Score: {myScore}</span>
              </div>
            </div>
            <button
              type="button"
              className="btn multiplayer-game__account-btn"
              onClick={onLogout}
            >
              Logout
            </button>
          </div>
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
  return (
    <div className="multiplayer__finished">
      <h2 className="multiplayer__title">Match finished</h2>
      <div className="multiplayer__leaderboard">
        {sortedPlayers.map((player, index) => (
          <div key={player.userId} className="multiplayer__leaderboard-row">
            <span>#{index + 1}</span>
            <img src={getAvatarPath(player.avatarId)} alt="" loading="lazy" />
            <span>{displayLogin(player)}</span>
            <span>{player.score} pts</span>
          </div>
        ))}
      </div>

      <div className="multiplayer__actions">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          Home
        </button>
        {isOwner ? (
          <>
            <button type="button" className="btn" onClick={onReset}>
              Back to lobby
            </button>
            <button type="button" className="btn" onClick={onDelete}>
              Delete room
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={onLeave}>
            Leave room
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
    return <span className="multiplayer__votes-empty">No votes</span>;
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
          <img
            key={player.userId}
            src={getAvatarPath(player.avatarId)}
            alt={displayLogin(player)}
            loading="lazy"
          />
        );
      })}
    </span>
  );
}
