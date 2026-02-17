# Anime Frame Guesser

Статическая игра «Угадай аниме по одному кадру». Кадры и вопросы заранее вычисляются локальными скриптами — во время игры ничего не генерируется и не скачивается.

## Быстрый старт

```bash
npm install
npm run dev
```

Откройте адрес, который покажет Vite. Если датасет ещё не собран, игра покажет ошибку — см. раздел «Сборка датасета».
Если `localhost:5173` не открывается, убедитесь, что dev‑сервер запущен и попробуйте `http://127.0.0.1:5173/`.

## Требования

- Node.js + npm
- Python 3.x (для `scripts/link_collector`, нужен `selenium`)
- ffmpeg/ffprobe в PATH (извлечение кадров, `download:m3u8`)
- Chrome/Chromium (для Selenium‑скриптов)
  Если браузер не в PATH, задайте полный путь через `CHROME_BIN` (например `/opt/google/chrome/google-chrome`).
  Если chromedriver не найден, можно указать его через `CHROMEDRIVER` или дать скриптам скачать его автоматически.


## Сборка датасета

Нужны кадры в `public/frames` и файлы `public/data/anime.json` + `public/data/questions.json`.

### Вариант A — через m3u8 (автоматизация)

1) Подготовьте список тайтлов. По умолчанию CSV берётся из `public/Anixart_Bookmarks_*.csv`, JSON — из `public/aqoshy_animes.json`. Свой путь можно указать через `--csv` или `--json` (пример: `npm run links:from-csv -- --csv "<path>"`).
2) `npm run links:from-csv` или `npm run links:from-json` — собирает ссылки в `scripts/link_collector/links`.
3) `npm run collect:m3u8` — собирает m3u8 и сразу скачивает сегменты/сохраняет кадры в `public/frames`.
   Если нужны только ссылки: `npm run collect:m3u8 -- --collect-only`.
4) `npm run build:dataset` — генерирует `public/data/anime.json` и `public/data/questions.json`.

Можно одним шагом: `npm run extract` (запускает `titles`, `extract:frames`, `build:dataset`).

### Вариант B — кадры уже есть

1) Разложите `.webp` по папкам: `public/frames/<Название аниме>/...`.
2) `npm run build:dataset`.

## Структура данных

- Исходные видео или временные сегменты: `./public/videos/<AnimeKey>/<...>`
- Кадры для статики: `./public/frames/<AnimeKey>/<episodeBase>.webp`
- Данные игры: `./public/data/anime.json`, `./public/data/questions.json`

### Что такое slug
`animeSlug` — безопасная версия `AnimeKey` для ID и внутренних ссылок. Кадры теперь лежат в папке с исходным именем тайтла.

## Без апскейла (no upscale)
Кадры масштабируются **только вниз** до `maxWidth × maxHeight`. Если исходник меньше, он сохраняется без увеличения. Это помогает избежать потери качества и лишнего веса файлов.

## Размер датасета
По умолчанию `extract:frames` берёт до 20 кадров на эпизод (`--sample-count`). Это может быть много при больших коллекциях. Используйте `questionsTarget` в `dataset.config.json`, чтобы ограничить количество вопросов и равномерно распределить кадры между тайтлами.

## Законность
Используйте только те видео, на которые у вас есть права/разрешение. В режиме сборки через m3u8 скрипты обращаются к внешним источникам и скачивают сегменты — убедитесь, что это допустимо.

## Деплой
Проект полностью статический. Сборка:

```bash
npm run build
npm run preview
```

Готовую папку `dist/` можно отдавать любым статическим сервером (например, nginx).

## Полезные команды

- `npm run titles` — заполнить `titles.config.json`
- `npm run links:from-csv` — собрать список ссылок (Shikimori/Animelib) из CSV
- `npm run links:from-json` — собрать список ссылок (Shikimori/Animelib) из JSON
- `npm run collect:m3u8` — собрать m3u8 и сразу извлечь кадры (сохранение в `public/frames`)
- `npm run collect+extract` — то же, что и `collect:m3u8`
- `npm run extract:frames` — извлечь кадры из `scripts/link_collector/return`
- `npm run download:m3u8 -- "<m3u8_url>" --out "<file.mp4>"` — скачать и сшить mp4 по манифесту
- `npm run build:dataset` — собрать датасет
- `npm run extract` — полный цикл
