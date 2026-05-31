import { useCallback, useEffect, useRef, useState } from "react";
import { loadAdminStats, type AdminStats } from "../lib/auth";
import AvatarImage from "./AvatarImage";

type AdminPanelProps = {
  onBack: () => void;
};

const AUTO_REFRESH_MS = 30_000;

export default function AdminPanel({ onBack }: AdminPanelProps) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const timerRef = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await loadAdminStats();
      setStats(data);
      setLoadedAt(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!autoRefresh) return;
    timerRef.current = window.setInterval(() => {
      void refresh();
    }, AUTO_REFRESH_MS);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, [autoRefresh, refresh]);

  return (
    <section className="panel admin-panel">
      <div className="admin-panel__header">
        <div>
          <div className="menu__badge">Админ-панель</div>
          <h1 className="title">Статистика сайта</h1>
          {loadedAt && (
            <div className="menu__hint">
              Обновлено {new Date(loadedAt).toLocaleTimeString("ru-RU")}
              {autoRefresh && " · авто каждые 30 с"}
            </div>
          )}
        </div>
        <div className="admin-panel__header-actions">
          <label className="admin-panel__toggle">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            <span>Авто-обновление</span>
          </label>
          <button type="button" className="btn" onClick={onBack}>
            На главную
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void refresh()}
            disabled={isLoading}
          >
            {isLoading ? "Обновление…" : "Обновить"}
          </button>
        </div>
      </div>

      {error && <div className="auth__error">{error}</div>}

      {stats && (
        <>
          <Section title="Пользователи">
            <Kpi
              label="Всего"
              value={stats.users.total}
              delta={stats.users.newLast7d - stats.users.newPrev7d}
            />
            <Kpi label="Email подтверждён" value={stats.users.verified} />
            <Kpi label="Гостевых" value={stats.users.guests} />
            <Kpi label="Онлайн сейчас" value={stats.users.online} accent />
            <Kpi
              label="Новых за 7 дней"
              value={stats.users.newLast7d}
              delta={stats.users.newLast7d - stats.users.newPrev7d}
              accent
            />
          </Section>

          <Section title="Игры">
            <Kpi label="Завершено партий" value={stats.games.totalGames} />
            <Kpi
              label="Партий за 7 дней"
              value={stats.games.totalGamesLast7d}
              accent
            />
            <Kpi label="Всего ответов" value={stats.games.totalAnswers} />
            <Kpi label="Верных ответов" value={stats.games.totalCorrect} />
            <Kpi
              label="Общая точность"
              value={`${stats.games.accuracyPercent}%`}
              accent
            />
            <Kpi label="Ответов: кадры" value={stats.games.byMode.frame} />
            <Kpi label="Ответов: опенинги" value={stats.games.byMode.opening} />
            <Kpi label="Ответов: персонажи" value={stats.games.byMode.character} />
          </Section>

          <Section title="Активность за 14 дней">
            <Sparkline
              points={stats.dailyActivity.map((d) => d.answers)}
              labels={stats.dailyActivity.map((d) => d.date)}
              caption="Ответов в день"
              color="#ff8a3d"
            />
            <Sparkline
              points={stats.dailyActivity.map((d) => d.newUsers)}
              labels={stats.dailyActivity.map((d) => d.date)}
              caption="Новых пользователей"
              color="#5f8dff"
            />
          </Section>

          <Section title="Комнаты">
            <Kpi label="В лобби" value={stats.rooms.lobby} />
            <Kpi label="Играют сейчас" value={stats.rooms.playing} accent />
            <Kpi label="Завершено" value={stats.rooms.finished} />
            <Kpi label="Активных runtime" value={stats.rooms.activeRuntime} />
            <Kpi
              label="Создано за 7 дней"
              value={stats.rooms.createdLast7d}
              delta={stats.rooms.createdLast7d - stats.rooms.createdPrev7d}
            />
          </Section>

          {stats.rooms.active.length > 0 && (
            <div className="admin-panel__section">
              <h2 className="admin-panel__section-title">Активные комнаты</h2>
              <div className="admin-table">
                <div className="admin-table__row admin-table__row--head">
                  <span>Владелец</span>
                  <span>Режим</span>
                  <span>Статус</span>
                  <span>Игроков</span>
                  <span>Создано</span>
                </div>
                {stats.rooms.active.map((room) => (
                  <div key={room.id} className="admin-table__row">
                    <span className="admin-table__user">
                      <AvatarImage
                        className="admin-table__avatar"
                        avatarId={room.ownerAvatarId}
                      />
                      <span>{room.ownerNickname}</span>
                    </span>
                    <span>{modeLabel(room.gameMode)}</span>
                    <span
                      className={
                        room.status === "playing"
                          ? "admin-tag admin-tag--accent"
                          : "admin-tag"
                      }
                    >
                      {room.status === "playing" ? "играет" : "лобби"}
                    </span>
                    <span>{room.playerCount}</span>
                    <span>{formatRelativeTime(room.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {stats.topPlayers.length > 0 && (
            <div className="admin-panel__section">
              <h2 className="admin-panel__section-title">Топ игроков</h2>
              <div className="admin-table">
                <div className="admin-table__row admin-table__row--head">
                  <span>Игрок</span>
                  <span>Очки</span>
                  <span>Ответы</span>
                  <span>Точность</span>
                </div>
                {stats.topPlayers.map((player) => (
                  <div key={player.userId} className="admin-table__row">
                    <span className="admin-table__user">
                      <AvatarImage
                        className="admin-table__avatar"
                        avatarId={player.avatarId}
                      />
                      <span>
                        {player.nickname}
                        {player.isGuest && (
                          <span className="admin-tag admin-tag--muted">гость</span>
                        )}
                      </span>
                    </span>
                    <span>{player.score.toLocaleString("ru-RU")}</span>
                    <span>
                      {player.correct}/{player.answered}
                    </span>
                    <span>{player.accuracyPercent}%</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {stats.recentGames.length > 0 && (
            <div className="admin-panel__section">
              <h2 className="admin-panel__section-title">Последние партии</h2>
              <div className="admin-table">
                <div className="admin-table__row admin-table__row--head">
                  <span>Владелец</span>
                  <span>Режим</span>
                  <span>Игроков</span>
                  <span>Раундов</span>
                  <span>Завершено</span>
                </div>
                {stats.recentGames.map((game) => (
                  <div key={game.id} className="admin-table__row">
                    <span className="admin-table__user">
                      {game.ownerAvatarId && (
                        <AvatarImage
                          className="admin-table__avatar"
                          avatarId={game.ownerAvatarId}
                        />
                      )}
                      <span>{game.ownerNickname ?? "—"}</span>
                    </span>
                    <span>{modeLabel(game.gameMode)}</span>
                    <span>{game.playerCount}</span>
                    <span>{game.roundsPlayed}</span>
                    <span>{formatRelativeTime(game.finishedAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Section title="Сервер">
            <Kpi
              label="Аптайм"
              value={formatUptime(stats.system.uptimeSec)}
            />
            <Kpi label="Node.js" value={stats.system.nodeVersion} />
            <Kpi
              label="Память RSS"
              value={formatBytes(stats.system.memoryRssBytes)}
            />
            <Kpi
              label="CPU loadavg 1m"
              value={`${stats.system.loadAvg[0]?.toFixed(2)} / ${stats.system.cpus} CPU`}
            />
            <Kpi label="WS-подключений" value={stats.sockets.connections} />
            <Kpi label="Уникальных онлайн" value={stats.sockets.uniqueUsers} />
          </Section>

          <Section title="Хранилище">
            <Kpi label="БД" value={formatBytes(stats.storage.dbBytes)} />
            <Kpi
              label="БД WAL"
              value={formatBytes(stats.storage.dbWalBytes)}
            />
            <Kpi
              label="Кадры"
              value={formatBytes(stats.storage.framesBytes)}
            />
            <Kpi
              label="Опенинги"
              value={formatBytes(stats.storage.openingsBytes)}
            />
            <Kpi
              label="Персонажи"
              value={formatBytes(stats.storage.charactersBytes)}
            />
            <Kpi
              label="Свободно на диске"
              value={`${formatBytes(stats.storage.diskFreeBytes)} / ${formatBytes(stats.storage.diskTotalBytes)}`}
              accent
            />
          </Section>

          <Section title="Датасеты">
            <DatasetRow
              title="Кадры"
              anime={stats.datasets.frame.anime}
              questions={stats.datasets.frame.questions}
              etag={stats.datasets.frame.etag}
            />
            <DatasetRow
              title="Опенинги"
              anime={stats.datasets.opening.anime}
              questions={stats.datasets.opening.questions}
              etag={null}
            />
            <DatasetRow
              title="Персонажи"
              anime={stats.datasets.character.anime}
              questions={stats.datasets.character.questions}
              etag={stats.datasets.character.etag}
            />
          </Section>
        </>
      )}
    </section>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="admin-panel__section">
      <h2 className="admin-panel__section-title">{title}</h2>
      <div className="admin-panel__grid">{children}</div>
    </div>
  );
}

function Kpi({
  label,
  value,
  accent = false,
  delta,
}: {
  label: string;
  value: number | string;
  accent?: boolean;
  delta?: number;
}) {
  return (
    <div className={accent ? "admin-kpi admin-kpi--accent" : "admin-kpi"}>
      <div className="admin-kpi__label">{label}</div>
      <div className="admin-kpi__value">
        {typeof value === "number" ? value.toLocaleString("ru-RU") : value}
      </div>
      {typeof delta === "number" && delta !== 0 && (
        <div
          className={
            delta > 0
              ? "admin-kpi__delta admin-kpi__delta--up"
              : "admin-kpi__delta admin-kpi__delta--down"
          }
        >
          {delta > 0 ? "↑" : "↓"} {Math.abs(delta).toLocaleString("ru-RU")} к прошлой неделе
        </div>
      )}
    </div>
  );
}

function Sparkline({
  points,
  labels,
  caption,
  color,
}: {
  points: number[];
  labels: string[];
  caption: string;
  color: string;
}) {
  const w = 600;
  const h = 80;
  const padding = 4;
  const max = Math.max(1, ...points);
  const stepX = points.length > 1 ? (w - 2 * padding) / (points.length - 1) : 0;
  const path = points
    .map((p, i) => {
      const x = padding + i * stepX;
      const y = h - padding - ((h - 2 * padding) * p) / max;
      return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
  const total = points.reduce((s, p) => s + p, 0);
  const lastDate = labels[labels.length - 1] ?? "";
  return (
    <div className="admin-spark">
      <div className="admin-spark__head">
        <span className="admin-spark__caption">{caption}</span>
        <span className="admin-spark__total">
          {total.toLocaleString("ru-RU")} за 14 дней · последний день {lastDate}
        </span>
      </div>
      <svg className="admin-spark__svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <path d={path} fill="none" stroke={color} strokeWidth={2} />
        {points.map((p, i) => {
          const x = padding + i * stepX;
          const y = h - padding - ((h - 2 * padding) * p) / max;
          return (
            <circle key={i} cx={x} cy={y} r={2} fill={color}>
              <title>
                {labels[i]}: {p}
              </title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

function DatasetRow({
  title,
  anime,
  questions,
  etag,
}: {
  title: string;
  anime: number;
  questions: number;
  etag: string | null;
}) {
  return (
    <div className="admin-dataset-row">
      <div className="admin-dataset-row__title">{title}</div>
      <div className="admin-dataset-row__meta">
        <span>
          Анимэ: <strong>{anime.toLocaleString("ru-RU")}</strong>
        </span>
        <span>
          Вопросов: <strong>{questions.toLocaleString("ru-RU")}</strong>
        </span>
        {etag && (
          <span className="admin-dataset-row__etag" title={etag}>
            ETag: {etag.slice(0, 14)}…
          </span>
        )}
      </div>
    </div>
  );
}

function modeLabel(mode: string | null): string {
  if (mode === "frame") return "Кадры";
  if (mode === "opening") return "Опенинги";
  if (mode === "character") return "Персонажи";
  return "—";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0";
  const units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

function formatUptime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "—";
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}д ${hours}ч ${minutes}м`;
  if (hours > 0) return `${hours}ч ${minutes}м`;
  return `${minutes}м`;
}

function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "только что";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} мин назад`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} ч назад`;
  return new Date(ts).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
