# Openings Pipeline

## Quick Start

1. Download openings from `themes.moe` by MAL users/ids:

```bash
npm run op:download -- --mal-users "user1,user2" --theme-types op --visual-clean-mode none
```

2. Extract audio:

```bash
npm run op:audio
```

3. Build opening dataset:

```bash
npm run op:dataset
```

4. Full pipeline:

```bash
npm run op:build
```

## Notes

- Video files are saved by folders:
  - `public/openings/videos/<Russian title>/<theme_type>/...`
- Audio files:
  - `public/openings/audio/<Russian title>/<theme_type>/clip.mp3`
- Metadata:
  - `public/openings/data/openings.meta.json`
- Download progress checkpoint:
  - `public/openings/data/download.progress.json`
- Audio progress checkpoint:
  - `public/openings/data/audio.progress.json`
- If Russian title is unresolved, fallback title is used and item is marked `ru_pending=true`.
- Manual title overrides by MAL id:
  - `scripts/openings/manual_overrides.json`
- Local API cache:
  - `scripts/openings/.cache/`

## Resume options

- `download_openings.py` supports `--progress-file` (default `public/openings/data/download.progress.json`)
- `extract_audio.py` supports `--progress-file` (default `public/openings/data/audio.progress.json`)
