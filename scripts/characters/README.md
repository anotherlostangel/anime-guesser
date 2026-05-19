# Character mode — pipeline

Два скрипта. Первый делает медленную и тяжёлую работу (HTTP к Shikimori +
скачивание картинок), второй — превращает meta-файл в готовый dataset.

## 1. Сбор персонажей и картинок

```
python scripts/characters/fetch_characters.py
```

Берёт `public/data/anime.json`, для каждого тайтла находит Shikimori ID,
тянет `/api/animes/{id}/roles`, скачивает картинки в
`public/characters/images/`. Шагает медленно (~4 RPS, лимит Shikimori 5).
Кеширует resolved-id и список ролей в `public/characters/.cache/`, так
что повторный запуск пропускает уже сделанное и продолжает с того же места.

Аргументы:
* `--titles` — путь к anime.json (default `public/data/anime.json`)
* `--output` — корень для character-данных (default `public/characters`)
* `--limit-anime N` — debug: обработать только первые N тайтлов

Результаты:
* `public/characters/images/<character_id>.<ext>` — картинки персонажей
* `public/characters/data/characters.meta.json` — meta-список аниме с
  персонажами (без дедупликации и фильтров)
* `public/characters/.cache/resolved_anime.json` — кеш Shikimori ID
* `public/characters/.cache/roles/<shikimori_id>.json` — кеш ролей

## 2. Сборка dataset для приложения

```
python scripts/characters/build_character_dataset.py
```

Читает `characters.meta.json`, делает:
* фильтр персонажей без картинки/имени
* дедуп: оставляем персонажа в самом раннем по `aired_on` аниме
* нормализация имени: `russian` → `name` (fallback)
* пишет компактный JSON для бэкенда

Результаты:
* `public/characters/data/anime.json` — массив анимэ
* `public/characters/data/questions.json` — compact-v1 формат:
  `{ format, anime, questions: [[qid, animeIdx, position, name, imgRel], ...] }`

## Заметки

* Картинки переиспользуются между сезонами, так что общая папка для
  всех персонажей (по `character_id`) — не зависит от того, в каком
  аниме персонаж окажется после дедупа.
* После полного прогона `images/` может занять заметный объём (по 20-80 КБ
  на персонажа × 10-20 тыс. персонажей). Размер выводится в логе.
* Дата выхода `aired_on` у части аниме на Shikimori отсутствует — такие
  попадают в конец очереди дедупа.
