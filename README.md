# Anime Quiz Arena

Локальная игра и набор пайплайнов для:

- `Угадай по кадру` (соло)
- `Угадай по опенингу` (соло)
- `Мультиплеер` (кадры/опенинги)
- `Tier-list Studio`

Проект разделен на 2 части:

- фронтенд (Vite + React)
- backend (Fastify + Prisma + Socket.IO) для мультиплеера/авторизации

Медиа и датасеты подготавливаются скриптами заранее.

## Короткие команды (шпаргалка)

| Команда | Что делает |
| --- | --- |
| `npm run dev` | Запускает фронтенд (Vite) на `127.0.0.1:5173` |
| `npm run dev:server` | Запускает backend в watch-режиме |
| `npm run test` | Прогоняет unit-тесты |
| `npm run build` | Прод-сборка фронтенда |
| `npm run build:dataset` | Сборка `public/data/anime.json` и `questions.json` из `public/frames` |
| `npm run links:from-csv` | Генерация файла `scripts/link_collector/links` из CSV |
| `npm run links:from-json` | Генерация файла `scripts/link_collector/links` из JSON |
| `npm run collect:m3u8` | Сбор m3u8 (и, по умолчанию, извлечение кадров) через Selenium |
| `npm run extract:frames` | Извлечение кадров из `scripts/link_collector/return` |
| `npm run extract` | Быстрый цикл: `titles -> extract:frames -> build:dataset` |
| `npm run op:download` | Скачивание опенингов по MAL (themes.moe + зеркала + фильтры) |
| `npm run op:audio` | Извлечение аудио из скачанных опенингов |
| `npm run op:dataset` | Сборка датасета режима опенингов |
| `npm run op:build` | Полный цикл опенингов (`download -> audio -> dataset`) |
| `npm run pull -- <mal_user>` | Универсальная докачка по MAL username: опенинги + персонажи (+ кадры с `--frames`), пропуская уже скачанное |
| `npm run db:push` | Применение Prisma-схемы в БД |
| `npm run prisma:generate` | Генерация Prisma Client |

Передача аргументов в npm-скрипт:

```bash
npm run <script> -- --flag value
```

Пример:

```bash
npm run op:download -- --mal-users "user1,user2" --theme-types op
```

## Требования

- Node.js + npm
- Python 3.x
- зависимости Python: `pip install -r requirements.txt`
- `ffmpeg` и `ffprobe` в `PATH`
- Chrome/Chromium (для Selenium-скриптов)
- chromedriver (или автоподхват через selenium manager)

Дополнительно для backend:

- Prisma + SQLite (по умолчанию)
- `.env` (можно скопировать из `.env.example`)

## Установка

```bash
npm install
pip install -r requirements.txt
npm run prisma:generate
npm run db:push
```

## Запуск

### Фронтенд (без backend)

```bash
npm run dev
```

### Полный локальный режим (рекомендуется)

Терминал 1:

```bash
npm run dev:server
```

Терминал 2:

```bash
npm run dev
```

Адрес фронта: `http://127.0.0.1:5173/`

## Пайплайн кадров (режим "Угадай по кадру")

### Если кадры уже готовы

1. Положите кадры в `public/frames/<Название аниме>/*.webp`
2. Соберите датасет:

```bash
npm run build:dataset
```

### Если нужно собирать с источников

1. Сгенерируйте список ссылок:

```bash
npm run links:from-csv
# или
npm run links:from-json
```

2. Соберите m3u8 и кадры:

```bash
npm run collect:m3u8
```

3. Соберите датасет:

```bash
npm run build:dataset
```

### Полезно

- `npm run collect:m3u8 -- --collect-only`  
  Только сбор m3u8 без извлечения кадров
- `npm run extract:frames`  
  Отдельный прогон извлечения кадров по файлу `scripts/link_collector/return`
- `npm run download:m3u8 -- "<m3u8_url>" --out "<file.mp4>"`  
  Ручная загрузка и склейка одного m3u8

## Пайплайн опенингов (режим "Угадай по опенингу")

### Базовый сценарий

```bash
npm run op:download -- --mal-users "user1,user2"
npm run op:audio
npm run op:dataset
```

Или одним шагом:

```bash
npm run op:build
```

### Где лежат данные

- видео: `public/openings/videos/<Русское название>/<OP|ED>/...`
- аудио: `public/openings/audio/<Русское название>/<OP|ED>/clip.mp3`
- мета: `public/openings/data/openings.meta.json`
- датасет: `public/openings/data/anime.json`, `public/openings/data/questions.json`

### Прогресс и возобновление

- `op:download` пишет чекпоинт: `public/openings/data/download.progress.json`
- `op:audio` пишет чекпоинт: `public/openings/data/audio.progress.json`

### Сброс прогресса опенингов

Только чекпоинты:

```powershell
Remove-Item public\openings\data\download.progress.json -Force
Remove-Item public\openings\data\audio.progress.json -Force
```

Полный сброс всех скачанных опенингов:

```powershell
Remove-Item -Recurse -Force public\openings
```

## Универсальная докачка по MAL username

Один скрипт берёт MAL username и докачивает сразу всё — **опенинги**, **персонажей** и
(опционально) **кадры**, пропуская аниме, которые уже есть локально в `public/`.

```bash
npm run pull -- <mal_user>
# несколько пользователей:
npm run pull -- user1 user2 --theme-types op,ed
# только определённые статусы + ограничение:
npm run pull -- <mal_user> --watch-statuses completed,watching --limit 50
# вместе с кадрами (нужны Chrome/chromedriver + ffmpeg, медленно):
npm run pull -- <mal_user> --frames
# посмотреть план без скачивания:
npm run pull -- <mal_user> --dry-run
```

### Что делает

1. Берёт полный список аниме пользователя из нативного MAL-эндпоинта
   `myanimelist.net/animelist/<user>/load.json` (без авторизации).
   *(Jikan `/v4/users/{user}/animelist` сейчас отдаёт 404, поэтому используется MAL напрямую.)*
2. **Опенинги** — делегирует `op:download` (themes.moe по username) + `op:audio` + `op:dataset`.
3. **Персонажи** — `fetch_characters.py --from-list` напрямую по MAL id (Shikimori id == MAL id,
   без поиска по названию) + `ch:dataset`. Мета персонажей **мёржится** по `shikimoriId` —
   докачка не затирает уже накопленное.
4. **Кадры** (только с `--frames`) — генерирует ссылки `shiki.one/animes/<id>` для недостающих
   тайтлов и запускает `collector.py` + `build:dataset`.

«Уже есть» определяется по локальным файлам: папка `public/frames/<название>`, запись со
`status=downloaded` + видео в `openings.meta.json`, кэш ролей
`public/characters/.cache/roles/<id>.json`. Каждая стадия дополнительно полагается на собственный
resume/skip, поэтому повторные запуски дёшевы.

### Флаги

- `--frames` — включить стадию кадров (по умолчанию выкл).
- `--theme-types op|ed|op,ed` — типы тем для опенингов (default `op`).
- `--watch-statuses ...` — фильтр статусов (`watching,completed,on_hold,dropped,plan_to_watch`; пусто = все).
- `--limit N` — ограничить число аниме.
- `--no-openings` / `--no-characters` — пропустить стадию.
- `--no-rebuild` — не пересобирать датасеты в конце.
- `--force` — перекачивать существующее (опенинги/кадры).
- `--dry-run` — только показать план, ничего не качать.

## Описание скриптов (`scripts/`)

### Корневые скрипты

| Скрипт | Назначение |
| --- | --- |
| `scripts/init_titles.ts` | Интерактивное заполнение `titles.config.json` по папкам видео (`--edit`, `--force`) |
| `scripts/build_dataset_from_frames.ts` | Сборка `anime.json/questions.json` из `public/frames` |
| `scripts/pull_user.py` | Универсальная докачка по MAL username (опенинги+персонажи[+кадры]); вспомогательные модули в `scripts/pull/` |
| `scripts/generate_avatars.py` | Генерация SVG-аватаров в `public/avatars` |

### Скрипты кадров (`scripts/link_collector/`)

| Скрипт | Назначение |
| --- | --- |
| `build_links_from_csv.py` | Поиск тайтлов и генерация `links` из CSV (Shikimori + fallback на Animelib) |
| `build_links_from_json.py` | Аналогично, но из JSON-экспорта |
| `collector.py` | Selenium-сниффер m3u8; может сразу извлекать кадры; умеет resume |
| `extract_frames.py` | Извлечение кадров по `return` (после сбора m3u8) |
| `download_m3u8.py` | Ручная загрузка и склейка одного m3u8 в mp4 |
| `chrome_utils.py` | Вспомогательная настройка Chrome/chromedriver |

### Скрипты опенингов (`scripts/openings/`)

| Скрипт | Назначение |
| --- | --- |
| `download_openings.py` | Импорт тем через themes.moe по MAL users/ids, фильтры, зеркала, fallback, прогресс |
| `extract_audio.py` | Извлечение mp3-дорожек из видео опенингов, с прогрессом |
| `build_opening_dataset.py` | Сборка датасета режима опенингов из `openings.meta.json` |
| `ru_title_resolver.py` | Разрешение русских названий (Shikimori + overrides) |
| `themes_moe_client.py` | Клиент themes.moe API и фильтрация тем |
| `visual_clean.py` | Опциональная пост-обработка видео (clean modes) |
| `manual_overrides.json` | Ручные переопределения русских названий по MAL ID |

## NPM-команды (подробно)

### Приложение и backend

| Команда | Описание |
| --- | --- |
| `npm run dev` | Фронтенд dev-сервер Vite |
| `npm run dev:web` | Алиас `dev` |
| `npm run dev:server` | Backend в watch-режиме (`server/index.ts`) |
| `npm run start:server` | Backend без watch |
| `npm run build` | Production build фронтенда |
| `npm run preview` | Локальный предпросмотр build |
| `npm run test` | Unit-тесты |

### Датасет кадров

| Команда | Описание |
| --- | --- |
| `npm run titles` | Интерактивное заполнение `titles.config.json` |
| `npm run links:from-csv` | Генерация `scripts/link_collector/links` из CSV |
| `npm run links:from-json` | Генерация `scripts/link_collector/links` из JSON |
| `npm run collect:m3u8` | Сбор m3u8 и извлечение кадров |
| `npm run collect+extract` | Алиас `collect:m3u8` |
| `npm run extract:frames` | Извлечение кадров из `return` |
| `npm run download:m3u8` | Ручная загрузка одного m3u8 |
| `npm run build:dataset` | Сборка `public/data/anime.json` и `questions.json` |
| `npm run extract` | `titles -> extract:frames -> build:dataset` |

### Датасет опенингов

| Команда | Описание |
| --- | --- |
| `npm run op:download` | Скачивание опенингов через themes.moe |
| `npm run op:audio` | Извлечение аудио |
| `npm run op:dataset` | Сборка `public/openings/data/anime.json` и `questions.json` |
| `npm run op:build` | Полный цикл (`op:download && op:audio && op:dataset`) |

### Прочее

| Команда | Описание |
| --- | --- |
| `npm run pull -- <mal_user>` | Универсальная докачка по MAL username (опенинги+персонажи[+кадры]) |
| `npm run avatars:generate` | Генерация локальных SVG-аватаров |
| `npm run prisma:generate` | Генерация Prisma Client |
| `npm run db:push` | Применение схемы Prisma в БД |

## Часто используемые аргументы скриптов

### `op:download`

- `--mal-users "u1,u2"`
- `--mal-ids "5114,9253"`
- `--merge-mode ordered_union|intersection|weighted`
- `--theme-types op|ed|op,ed`
- `--watch-statuses watching,completed,on_hold,dropped,plan_to_watch`
- `--hard-duplicate-filter`
- `--limit 100`
- `--force`
- `--dry-run`
- `--visual-clean-mode none|sub_mask|safe_crop|auto`
- `--progress-file <path>`

Пример:

```bash
npm run op:download -- --mal-users "user1,user2" --theme-types op --hard-duplicate-filter
```

### `op:audio`

- `--force`
- `--bitrate 192k`
- `--no-normalize`
- `--progress-file <path>`

### `op:dataset`

- `--include-ru-pending`
- `--output-root <path>`

### `collect:m3u8`

- `--collect-only`
- `--workers 3`
- `--sample-count 20`
- `--segment-cap 300`
- `--segment-jitter 0.25`
- `--progress-file <path>`
- `--extract-progress-file <path>`
- `--force`

### `extract:frames`

- `--workers 2`
- `--sample-count 20`
- `--segment-cap 300`
- `--segment-jitter 0.25`
- `--progress-file <path>`
- `--no-resume`

## Структура данных

- кадры: `public/frames/...`
- датасет кадров: `public/data/anime.json`, `public/data/questions.json`
- опенинги: `public/openings/...`
- временные видео для frame-пайплайна: `public/videos/...`

## Конфиги

- `dataset.config.json` — параметры frame-пайплайна
- `titles.config.json` — русские названия для frame-режима
- `.env` — backend/DB/JWT

Минимальный `.env` можно взять из `.env.example`.

## Деплой

Фронтенд:

```bash
npm run build
npm run preview
```

Backend нужен отдельно (для мультиплеера/авторизации), фронт сам по себе не покрывает сетевой функционал.

## Примечания

- Используйте только источники и медиа, на которые у вас есть право доступа.
- При локальной разработке желательно запускать фронт и backend параллельно.
- Для диагностики пайплайнов проверяйте файлы логов в `scripts/link_collector/*.log` и `public/openings/data/*.progress.json`.
