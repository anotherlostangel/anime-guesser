
import { useCallback, useRef, useState } from "react";
import type { DragEvent } from "react";
import type { Candidate } from "../types";
import type { ParseResult, ThemesMoeCardFilters } from "../lib/parseTxtLinks";
import { parseTxtLinks } from "../lib/parseTxtLinks";
import {
  MAL_WATCH_STATUS_CODES,
  convertAnimethemesCsv,
  convertThemesMoeMalIdsInput,
  convertThemesMoeMalUsersInput,
  type MalThemeType,
  type TitleReport,
} from "../lib/convertAnimethemesCsv";
import { copy } from "../lib/i18n";
import { importTierlistJson, type ImportJsonResult } from "../lib/importTierlistJson";
import { createId } from "../lib/id";
import { extractAnimethemesInfo } from "../lib/extractAnimethemesInfo";
import { extractYoutubeVideoId } from "../lib/extractYoutubeVideoId";

type ImportScreenProps = {
  onContinue: (result: ParseResult) => void;
  onImportJson: (result: ImportJsonResult) => void;
};

type ImageParseResult = {
  parsed: ParseResult;
  names: string[];
  invalid: string[];
  duplicates: number;
};

type ReadyCsv = {
  parsed: ParseResult;
  reports: TitleReport[];
  failures: string[];
};

type ReadyMal = {
  parsed: ParseResult;
  reports: TitleReport[];
  failures: string[];
  invalidIds: string[];
  duplicateIds: number;
};

type ReadyMalUser = {
  parsed: ParseResult;
  reports: TitleReport[];
  failures: string[];
  invalidUsers: string[];
  duplicateUsers: number;
};

type LogItem = {
  label: string;
  status: "added" | "skipped";
  reason?: string;
  sourceUrl?: string;
};

type LogTitle = {
  title: string;
  total: number;
  added: number;
  skipped: number;
  status: string;
  reason?: string;
  items: LogItem[];
};

type ImportLog = {
  source: string;
  total: number;
  added: number;
  skipped: number;
  duplicates: number;
  invalid: number;
  titles: LogTitle[];
  notes: string[];
  invalidEntries: string[];
};

type MalStatusKey = "watching" | "completed" | "onHold" | "dropped" | "planToWatch";

const MAL_STATUS_OPTIONS: Array<{
  key: MalStatusKey;
  code: number;
  label: string;
}> = [
  {
    key: "watching",
    code: MAL_WATCH_STATUS_CODES.watching,
    label: copy.malStatusWatching,
  },
  {
    key: "completed",
    code: MAL_WATCH_STATUS_CODES.completed,
    label: copy.malStatusCompleted,
  },
  {
    key: "onHold",
    code: MAL_WATCH_STATUS_CODES.onHold,
    label: copy.malStatusOnHold,
  },
  {
    key: "dropped",
    code: MAL_WATCH_STATUS_CODES.dropped,
    label: copy.malStatusDropped,
  },
  {
    key: "planToWatch",
    code: MAL_WATCH_STATUS_CODES.planToWatch,
    label: copy.malStatusPlanToWatch,
  },
];

const readFileAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string") {
        resolve(result);
        return;
      }
      reject(new Error("Invalid image data"));
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });

function buildThemesMoeCardFilters(
  themeFilters: Record<MalThemeType, boolean>,
  removeThemesMoeDuplicates: boolean
): ThemesMoeCardFilters {
  const allowedThemeTypes: MalThemeType[] = [];
  if (themeFilters.op) {
    allowedThemeTypes.push("op");
  }
  if (themeFilters.ed) {
    allowedThemeTypes.push("ed");
  }
  return {
    allowedThemeTypes,
    removeThemesMoeDuplicates,
  };
}

function withThemesMoeCardFilters(
  parsed: ParseResult,
  filters: ThemesMoeCardFilters
): ParseResult {
  return {
    ...parsed,
    themesMoeCardFilters: filters,
  };
}

function buildReportsLog(
  source: string,
  reports: TitleReport[],
  extras?: { notes?: string[]; invalidEntries?: string[]; duplicateCount?: number }
): ImportLog {
  const titles: LogTitle[] = reports.map((report) => {
    const displayTitle = report.source
      ? `${report.animeTitle || report.title} [${report.source}]`
      : report.animeTitle || report.title;
    const items = (report.decisions ?? []).map((decision) => ({
      label:
        (decision.themeName ? `${decision.themeType} - ${decision.themeName}` : decision.themeType) +
        (decision.linkSource ? ` [${decision.linkSource}]` : ""),
      status: decision.action,
      reason: decision.reason,
      sourceUrl: decision.sourceUrl || undefined,
    }));
    const total = report.totalOpenings > 0 ? report.totalOpenings : Math.max(items.length, 1);
    const added = Math.max(0, Math.min(total, report.openings));
    const skipped = Math.max(0, total - added);
    return {
      title: displayTitle,
      total,
      added,
      skipped,
      status: report.status,
      reason: report.reason,
      items:
        items.length > 0
          ? items
          : [
              {
                label: displayTitle,
                status: "skipped" as const,
                reason: report.reason || report.status,
              },
            ],
    };
  });

  const duplicateFromItems = titles.reduce(
    (sum, title) =>
      sum +
      title.items.filter((item) => (item.reason || "").toLowerCase().includes("duplicate")).length,
    0
  );

  return {
    source,
    total: titles.reduce((sum, title) => sum + title.total, 0),
    added: titles.reduce((sum, title) => sum + title.added, 0),
    skipped: titles.reduce((sum, title) => sum + title.skipped, 0),
    duplicates: (extras?.duplicateCount ?? 0) + duplicateFromItems,
    invalid: extras?.invalidEntries?.length ?? 0,
    titles,
    notes: extras?.notes ?? [],
    invalidEntries: extras?.invalidEntries ?? [],
  };
}

function buildTxtLog(text: string, removeDuplicates: boolean): ImportLog {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const items: LogItem[] = [];
  let duplicateCount = 0;
  let invalidCount = 0;

  for (const line of lines) {
    const videoId = extractYoutubeVideoId(line);
    if (videoId) {
      const key = `yt:${videoId}`;
      if (seen.has(key)) {
        duplicateCount += 1;
        items.push({
          label: line,
          status: removeDuplicates ? "skipped" : "added",
          reason: removeDuplicates ? "duplicate (removed)" : "duplicate (kept)",
        });
        continue;
      }
      seen.add(key);
      items.push({ label: line, status: "added" });
      continue;
    }

    const info = extractAnimethemesInfo(line);
    if (info) {
      const key = `at:${info.canonicalUrl}`;
      let sourceUrl = line;
      if (info.canonicalUrl.includes("/video/")) {
        const slug = info.canonicalUrl.split("/video/")[1];
        if (slug) {
          sourceUrl = `https://v.animethemes.moe/${slug}.webm`;
        }
      }
      if (seen.has(key)) {
        duplicateCount += 1;
        items.push({
          label: info.canonicalUrl,
          sourceUrl,
          status: removeDuplicates ? "skipped" : "added",
          reason: removeDuplicates ? "duplicate (removed)" : "duplicate (kept)",
        });
        continue;
      }
      seen.add(key);
      items.push({ label: info.canonicalUrl, sourceUrl, status: "added" });
      continue;
    }

    invalidCount += 1;
    items.push({ label: line, status: "skipped", reason: "invalid link" });
  }

  const total = items.length;
  const added = items.filter((item) => item.status === "added").length;
  const skipped = Math.max(0, total - added);
  return {
    source: "TXT",
    total,
    added,
    skipped,
    duplicates: duplicateCount,
    invalid: invalidCount,
    titles: [
      {
        title: "TXT links",
        total,
        added,
        skipped,
        status: "parsed",
        items,
      },
    ],
    notes: [],
    invalidEntries: items
      .filter((item) => item.status === "skipped" && item.reason === "invalid link")
      .map((item) => item.label),
  };
}

function buildImageLog(result: ImageParseResult): ImportLog {
  const items: LogItem[] = [];
  for (const name of result.names) {
    items.push({ label: name, status: "added" });
  }
  for (const name of result.invalid) {
    items.push({ label: name, status: "skipped", reason: "invalid image" });
  }
  for (let i = 0; i < result.duplicates; i += 1) {
    items.push({ label: `duplicate image #${i + 1}`, status: "skipped", reason: "duplicate file" });
  }
  const total = items.length;
  const added = result.names.length;
  const skipped = Math.max(0, total - added);
  return {
    source: "Images",
    total,
    added,
    skipped,
    duplicates: result.duplicates,
    invalid: result.invalid.length,
    titles: [
      {
        title: "Images",
        total,
        added,
        skipped,
        status: "parsed",
        items,
      },
    ],
    notes: [],
    invalidEntries: result.invalid,
  };
}

function buildJsonLog(result: ImportJsonResult): ImportLog {
  const items: LogItem[] = result.candidates.map((candidate) => ({
    label: `${candidate.sourceType}: ${candidate.sourceUrl}`,
    sourceUrl: candidate.sourceUrl,
    status: "added",
  }));
  const total = items.length;
  return {
    source: "JSON",
    total,
    added: total,
    skipped: 0,
    duplicates: 0,
    invalid: 0,
    titles: [
      {
        title: "JSON cards",
        total,
        added: total,
        skipped: 0,
        status: "parsed",
        items,
      },
    ],
    notes: [],
    invalidEntries: [],
  };
}

export function ImportScreen({ onContinue, onImportJson }: ImportScreenProps) {
  const txtRef = useRef<HTMLInputElement | null>(null);
  const csvRef = useRef<HTMLInputElement | null>(null);
  const jsonRef = useRef<HTMLInputElement | null>(null);
  const imageRef = useRef<HTMLInputElement | null>(null);

  const [rawText, setRawText] = useState("");
  const [removeDuplicates, setRemoveDuplicates] = useState(false);
  const [txtParsed, setTxtParsed] = useState<ParseResult | null>(null);
  const [csvReady, setCsvReady] = useState<ReadyCsv | null>(null);
  const [jsonReady, setJsonReady] = useState<ImportJsonResult | null>(null);
  const [malUserReady, setMalUserReady] = useState<ReadyMalUser | null>(null);
  const [malReady, setMalReady] = useState<ReadyMal | null>(null);
  const [imageReady, setImageReady] = useState<ImageParseResult | null>(null);
  const [csvState, setCsvState] = useState<{ loading: boolean; error?: string } | null>(null);
  const [jsonState, setJsonState] = useState<{ loading: boolean; error?: string } | null>(null);
  const [malUserState, setMalUserState] = useState<{ loading: boolean; error?: string } | null>(null);
  const [malState, setMalState] = useState<{ loading: boolean; error?: string } | null>(null);
  const [imageState, setImageState] = useState<{ loading: boolean; error?: string } | null>(null);
  const [malUserInput, setMalUserInput] = useState("");
  const [malUserStatusFilters, setMalUserStatusFilters] = useState<Record<MalStatusKey, boolean>>({
    watching: true,
    completed: true,
    onHold: true,
    dropped: true,
    planToWatch: true,
  });
  const [malUserThemeFilters, setMalUserThemeFilters] = useState<Record<MalThemeType, boolean>>({
    op: true,
    ed: true,
  });
  const [strictDuplicateFilter, setStrictDuplicateFilter] = useState(false);
  const [malInput, setMalInput] = useState("");
  const [importLog, setImportLog] = useState<ImportLog | null>(null);

  const currentThemesMoeCardFilters = buildThemesMoeCardFilters(
    malUserThemeFilters,
    strictDuplicateFilter
  );

  const clearResults = useCallback(() => {
    setTxtParsed(null);
    setCsvReady(null);
    setJsonReady(null);
    setMalUserReady(null);
    setMalReady(null);
    setImageReady(null);
    setCsvState(null);
    setJsonState(null);
    setMalUserState(null);
    setMalState(null);
    setImageState(null);
    setImportLog(null);
  }, []);

  const handleTxtFile = useCallback(
    async (file: File) => {
      const text = await file.text();
      clearResults();
      setRawText(text);
      setRemoveDuplicates(false);
      const parsed = withThemesMoeCardFilters(
        parseTxtLinks(text),
        currentThemesMoeCardFilters
      );
      setTxtParsed(parsed);
      setImportLog(buildTxtLog(text, false));
    },
    [clearResults, currentThemesMoeCardFilters]
  );

  const handleCsvFile = useCallback(
    async (file: File) => {
      clearResults();
      setRawText("");
      setRemoveDuplicates(false);
      setCsvState({ loading: true });
      try {
        const text = await file.text();
        const result = await convertAnimethemesCsv(text, {
          removeThemesMoeDuplicates: strictDuplicateFilter,
        });
        const parsed = withThemesMoeCardFilters(
          result.candidates.length > 0
            ? { candidates: result.candidates, invalidLines: [], duplicateCount: 0 }
            : parseTxtLinks(result.links.join("\n"), { removeDuplicates: true }),
          currentThemesMoeCardFilters
        );
        setCsvReady({
          parsed,
          reports: result.reports,
          failures: result.failures,
        });
        setCsvState({
          loading: false,
          error: parsed.candidates.length === 0 ? copy.csvNoLinks : undefined,
        });
        setImportLog(
          buildReportsLog("CSV", result.reports, {
            notes: result.failures,
          })
        );
      } catch {
        setCsvState({ loading: false, error: copy.csvError });
        setImportLog({
          source: "CSV",
          total: 0,
          added: 0,
          skipped: 0,
          duplicates: 0,
          invalid: 0,
          titles: [],
          notes: [copy.csvError],
          invalidEntries: [],
        });
      }
    },
    [clearResults, currentThemesMoeCardFilters, strictDuplicateFilter]
  );

  const handleJsonFile = useCallback(
    async (file: File) => {
      clearResults();
      setRawText("");
      setJsonState({ loading: true });
      try {
        const text = await file.text();
        const parsed = importTierlistJson(text);
        setJsonReady(parsed);
        setJsonState({ loading: false });
        setImportLog(buildJsonLog(parsed));
      } catch {
        setJsonState({ loading: false, error: copy.jsonError });
        setImportLog({
          source: "JSON",
          total: 0,
          added: 0,
          skipped: 0,
          duplicates: 0,
          invalid: 0,
          titles: [],
          notes: [copy.jsonError],
          invalidEntries: [],
        });
      }
    },
    [clearResults]
  );

  const handleMalUserImport = useCallback(async () => {
    clearResults();
    setRawText("");
    setMalUserState({ loading: true });
    const selectedStatuses = MAL_STATUS_OPTIONS.filter(
      (item) => malUserStatusFilters[item.key]
    ).map((item) => item.code);
    const selectedThemeTypes: MalThemeType[] = [];
    if (malUserThemeFilters.op) {
      selectedThemeTypes.push("op");
    }
    if (malUserThemeFilters.ed) {
      selectedThemeTypes.push("ed");
    }

    try {
      const result = await convertThemesMoeMalUsersInput(malUserInput, {
        mode: "all",
        watchStatuses: selectedStatuses,
        allowedThemeTypes: selectedThemeTypes,
        removeThemesMoeDuplicates: strictDuplicateFilter,
      });
      const parsed: ParseResult = withThemesMoeCardFilters(
        {
        candidates: result.candidates,
        invalidLines: result.invalidUsers,
        duplicateCount: result.duplicateUsers,
        },
        currentThemesMoeCardFilters
      );
      setMalUserReady({
        parsed,
        reports: result.reports,
        failures: result.failures,
        invalidUsers: result.invalidUsers,
        duplicateUsers: result.duplicateUsers,
      });
      setMalUserState({
        loading: false,
        error: result.requestedUsers.length === 0 ? copy.malUsernameEmptyError : undefined,
      });
      setImportLog(
        buildReportsLog("MAL usernames", result.reports, {
          notes: result.failures,
          invalidEntries: result.invalidUsers,
          duplicateCount: result.duplicateUsers,
        })
      );
    } catch {
      setMalUserState({ loading: false, error: copy.malUsernameError });
      setImportLog({
        source: "MAL usernames",
        total: 0,
        added: 0,
        skipped: 0,
        duplicates: 0,
        invalid: 0,
        titles: [],
        notes: [copy.malUsernameError],
        invalidEntries: [],
      });
    }
  }, [clearResults, currentThemesMoeCardFilters, malUserInput, malUserStatusFilters, malUserThemeFilters, strictDuplicateFilter]);

  const handleMalImport = useCallback(async () => {
    clearResults();
    setRawText("");
    setMalState({ loading: true });
    try {
      const result = await convertThemesMoeMalIdsInput(malInput, {
        removeThemesMoeDuplicates: strictDuplicateFilter,
      });
      const parsed: ParseResult = withThemesMoeCardFilters(
        {
        candidates: result.candidates,
        invalidLines: result.invalidIds,
        duplicateCount: result.duplicateIds,
        },
        currentThemesMoeCardFilters
      );
      setMalReady({
        parsed,
        reports: result.reports,
        failures: result.failures,
        invalidIds: result.invalidIds,
        duplicateIds: result.duplicateIds,
      });
      setMalState({
        loading: false,
        error: result.requestedIds.length === 0 ? copy.malIdEmptyError : undefined,
      });
      setImportLog(
        buildReportsLog("MAL IDs", result.reports, {
          notes: result.failures,
          invalidEntries: result.invalidIds,
          duplicateCount: result.duplicateIds,
        })
      );
    } catch {
      setMalState({ loading: false, error: copy.malIdError });
      setImportLog({
        source: "MAL IDs",
        total: 0,
        added: 0,
        skipped: 0,
        duplicates: 0,
        invalid: 0,
        titles: [],
        notes: [copy.malIdError],
        invalidEntries: [],
      });
    }
  }, [clearResults, currentThemesMoeCardFilters, malInput, strictDuplicateFilter]);

  const handleImageFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) {
        return;
      }
      clearResults();
      setRawText("");
      setImageState({ loading: true });

      const candidates: Candidate[] = [];
      const invalid: string[] = [];
      const names: string[] = [];
      const seen = new Set<string>();
      let duplicates = 0;

      for (const file of list) {
        if (!file.type.startsWith("image/")) {
          invalid.push(file.name || "unknown");
          continue;
        }
        const key = `${file.name}-${file.size}-${file.lastModified}`;
        if (seen.has(key)) {
          duplicates += 1;
          continue;
        }
        seen.add(key);
        try {
          const dataUrl = await readFileAsDataUrl(file);
          candidates.push({
            id: createId("c"),
            sourceUrl: dataUrl,
            sourceType: "image",
            coverUrl: dataUrl,
          });
          names.push(file.name || "image");
        } catch {
          invalid.push(file.name || "unknown");
        }
      }

      const parsed: ParseResult = withThemesMoeCardFilters(
        {
        candidates,
        invalidLines: invalid,
        duplicateCount: duplicates,
        },
        currentThemesMoeCardFilters
      );
      const ready: ImageParseResult = {
        parsed,
        names,
        invalid,
        duplicates,
      };
      setImageReady(ready);
      setImageState({
        loading: false,
        error: candidates.length === 0 ? copy.imagesError : undefined,
      });
      setImportLog(buildImageLog(ready));
    },
    [clearResults, currentThemesMoeCardFilters]
  );

  const handleTxtDrop = useCallback(
    async (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const file = event.dataTransfer.files?.[0];
      if (file) {
        await handleTxtFile(file);
      }
    },
    [handleTxtFile]
  );

  const handleCsvDrop = useCallback(
    async (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const file = event.dataTransfer.files?.[0];
      if (file) {
        await handleCsvFile(file);
      }
    },
    [handleCsvFile]
  );

  const handleJsonDrop = useCallback(
    async (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const file = event.dataTransfer.files?.[0];
      if (file) {
        await handleJsonFile(file);
      }
    },
    [handleJsonFile]
  );

  const handleImageDrop = useCallback(
    async (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const files = event.dataTransfer.files;
      if (files && files.length > 0) {
        await handleImageFiles(files);
      }
    },
    [handleImageFiles]
  );

  const selectedMalStatusCount = MAL_STATUS_OPTIONS.filter(
    (item) => malUserStatusFilters[item.key]
  ).length;
  const selectedMalThemeCount = (malUserThemeFilters.op ? 1 : 0) + (malUserThemeFilters.ed ? 1 : 0);
  const malUserCanImport =
    malUserInput.trim().length > 0 && selectedMalStatusCount > 0 && selectedMalThemeCount > 0;

  return (
    <div className="tierlist-import mx-auto flex w-full max-w-6xl flex-col gap-10 px-2 py-4 md:px-6 md:py-8">
      <div>
        <p className="text-xs uppercase tracking-[0.3em] text-zinc-400">{copy.appKicker}</p>
        <h1 className="text-3xl font-semibold text-zinc-100">{copy.createTitle}</h1>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="choice-panel rounded-2xl px-6 py-6 flex flex-col gap-4">
          <div>
            <div className="flex flex-col gap-0.5">
              <p className="m-0 text-xs uppercase tracking-[0.3em] text-zinc-400">Video</p>
              <h2 className="m-0 text-2xl font-semibold text-zinc-100">{copy.openingsTitle}</h2>
            </div>

            <div className="upload-tile mt-6 rounded-xl px-5 py-4" onDragOver={(event) => event.preventDefault()} onDrop={handleTxtDrop}>
              <p className="text-base font-semibold text-zinc-100">{copy.txtTitle}</p>
              <p className="text-sm text-zinc-400">{copy.txtHint}</p>
              <button
                type="button"
                className="mt-3 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-semibold text-zinc-100"
                onClick={() => txtRef.current?.click()}
              >
                {copy.chooseFile}
              </button>
              <input
                ref={txtRef}
                type="file"
                accept=".txt"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    void handleTxtFile(file);
                    event.target.value = "";
                  }
                }}
              />
            </div>
          </div>

          <div className="upload-tile rounded-xl px-5 py-4" onDragOver={(event) => event.preventDefault()} onDrop={handleCsvDrop}>
            <p className="text-base font-semibold text-zinc-100">{copy.csvTitle}</p>
            <p className="text-sm text-zinc-400">{copy.csvHint}</p>
            <button
              type="button"
              className="mt-3 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-semibold text-zinc-100"
              onClick={() => csvRef.current?.click()}
              disabled={csvState?.loading}
            >
              {csvState?.loading ? copy.csvWorking : copy.csvChoose}
            </button>
            <input
              ref={csvRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  void handleCsvFile(file);
                  event.target.value = "";
                }
              }}
            />
            {csvState?.error ? <p className="mt-2 text-xs text-red-300">{csvState.error}</p> : null}
          </div>

          <div className="upload-tile rounded-xl px-5 py-4" onDragOver={(event) => event.preventDefault()} onDrop={handleJsonDrop}>
            <p className="text-base font-semibold text-zinc-100">{copy.jsonTitle}</p>
            <p className="text-sm text-zinc-400">{copy.jsonHint}</p>
            <button
              type="button"
              className="mt-3 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-semibold text-zinc-100"
              onClick={() => jsonRef.current?.click()}
              disabled={jsonState?.loading}
            >
              {jsonState?.loading ? copy.jsonWorking : copy.jsonChoose}
            </button>
            <input
              ref={jsonRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) {
                  void handleJsonFile(file);
                  event.target.value = "";
                }
              }}
            />
            {jsonState?.error ? <p className="mt-2 text-xs text-red-300">{jsonState.error}</p> : null}
          </div>

          <div className="upload-tile rounded-xl px-5 py-4">
            <p className="text-base font-semibold text-zinc-100">{copy.malUsernameTitle}</p>
            <p className="text-sm text-zinc-400">{copy.malUsernameHint}</p>
            <textarea
              value={malUserInput}
              onChange={(event) => setMalUserInput(event.target.value)}
              rows={3}
              className="mt-3 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-500"
              placeholder={copy.malUsernamePlaceholder}
            />
            <label className="mt-3 flex items-start gap-3 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm text-zinc-300">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={strictDuplicateFilter}
                onChange={(event) => setStrictDuplicateFilter(event.target.checked)}
              />
              <span className="font-semibold text-zinc-100">{copy.hardDuplicateFilterLabel}</span>
            </label>

            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <p className="md:col-span-2 text-xs uppercase tracking-[0.15em] text-zinc-500">
                {copy.malStatusFiltersLabel}
              </p>
              {MAL_STATUS_OPTIONS.map((status) => (
                <label key={status.key} className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={malUserStatusFilters[status.key]}
                    onChange={(event) =>
                      setMalUserStatusFilters((current) => ({
                        ...current,
                        [status.key]: event.target.checked,
                      }))
                    }
                  />
                  {status.label}
                </label>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap gap-3">
              <p className="w-full text-xs uppercase tracking-[0.15em] text-zinc-500">
                {copy.malThemeFiltersLabel}
              </p>
              <label className="flex items-center gap-2 text-sm text-zinc-300">
                <input
                  type="checkbox"
                  checked={malUserThemeFilters.op}
                  onChange={(event) =>
                    setMalUserThemeFilters((current) => ({ ...current, op: event.target.checked }))
                  }
                />
                {copy.malThemeOp}
              </label>
              <label className="flex items-center gap-2 text-sm text-zinc-300">
                <input
                  type="checkbox"
                  checked={malUserThemeFilters.ed}
                  onChange={(event) =>
                    setMalUserThemeFilters((current) => ({ ...current, ed: event.target.checked }))
                  }
                />
                {copy.malThemeEd}
              </label>
            </div>

            {!malUserCanImport && malUserInput.trim().length > 0 ? (
              <p className="mt-2 text-xs text-amber-300">{copy.malFiltersRequired}</p>
            ) : null}

            <button
              type="button"
              className="mt-3 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => void handleMalUserImport()}
              disabled={malUserState?.loading || !malUserCanImport}
            >
              {malUserState?.loading ? copy.malUsernameWorking : copy.malUsernameImport}
            </button>
            {malUserState?.error ? <p className="mt-2 text-xs text-red-300">{malUserState.error}</p> : null}
          </div>

          <div className="upload-tile rounded-xl px-5 py-4">
            <p className="text-base font-semibold text-zinc-100">{copy.malIdTitle}</p>
            <p className="text-sm text-zinc-400">{copy.malIdHint}</p>
            <textarea
              value={malInput}
              onChange={(event) => setMalInput(event.target.value)}
              rows={3}
              className="mt-3 w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-500"
              placeholder={copy.malIdPlaceholder}
            />
            <label className="mt-3 flex items-start gap-3 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm text-zinc-300">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={strictDuplicateFilter}
                onChange={(event) => setStrictDuplicateFilter(event.target.checked)}
              />
              <span className="font-semibold text-zinc-100">{copy.hardDuplicateFilterLabel}</span>
            </label>
            <button
              type="button"
              className="mt-3 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => void handleMalImport()}
              disabled={malState?.loading || malInput.trim().length === 0}
            >
              {malState?.loading ? copy.malIdWorking : copy.malIdImport}
            </button>
            {malState?.error ? <p className="mt-2 text-xs text-red-300">{malState.error}</p> : null}
          </div>
        </div>

        <div className="choice-panel self-start h-fit rounded-2xl px-6 py-6">
          <div className="flex flex-col gap-0.5">
            <p className="m-0 text-xs uppercase tracking-[0.3em] text-zinc-400">Images</p>
            <h2 className="m-0 text-2xl font-semibold text-zinc-100">{copy.imagesTitle}</h2>
          </div>
          <div
            className="upload-tile mt-6 flex min-h-[280px] flex-col items-center justify-center gap-4 rounded-xl px-6 py-6 text-center"
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleImageDrop}
          >
            <p className="text-lg text-zinc-100">{copy.imagesDrop}</p>
            <button
              type="button"
              className="rounded-md border border-zinc-700 bg-zinc-900 px-5 py-2 text-sm font-semibold text-zinc-100"
              onClick={() => imageRef.current?.click()}
              disabled={imageState?.loading}
            >
              {imageState?.loading ? copy.imagesWorking : copy.imagesChoose}
            </button>
            <input
              ref={imageRef}
              type="file"
              accept="image/*"
              className="hidden"
              multiple
              onChange={(event) => {
                const files = event.target.files;
                if (files && files.length > 0) {
                  void handleImageFiles(files);
                  event.target.value = "";
                }
              }}
            />
            {imageState?.error ? <p className="text-xs text-red-300">{imageState.error}</p> : null}
          </div>
        </div>
      </div>

      {txtParsed ? (
        <div className="panel fade-in rounded-2xl px-6 py-6">
          <div className="flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">{copy.parsedLinks(txtParsed.candidates.length)}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">{copy.invalidLines(txtParsed.invalidLines.length)}</span>
            {txtParsed.duplicateCount > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">
                {copy.duplicateLines(txtParsed.duplicateCount)}
              </span>
            ) : null}
          </div>
          {txtParsed.duplicateCount > 0 ? (
            <label className="mt-4 flex items-center gap-3 text-sm text-zinc-300">
              <input
                type="checkbox"
                checked={removeDuplicates}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setRemoveDuplicates(checked);
                  const reparsed = withThemesMoeCardFilters(
                    parseTxtLinks(rawText, { removeDuplicates: checked }),
                    currentThemesMoeCardFilters
                  );
                  setTxtParsed(reparsed);
                  setImportLog(buildTxtLog(rawText, checked));
                }}
              />
              {copy.removeDuplicates}
            </label>
          ) : null}
          <button
            type="button"
            className="mt-6 rounded-md border border-zinc-700 bg-zinc-900 px-6 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={txtParsed.candidates.length === 0}
            onClick={() =>
              onContinue(
                withThemesMoeCardFilters(
                  parseTxtLinks(rawText, { removeDuplicates }),
                  currentThemesMoeCardFilters
                )
              )
            }
          >
            {copy.continue}
          </button>
        </div>
      ) : null}
      {csvReady ? (
        <div className="panel fade-in rounded-2xl px-6 py-6">
          <div className="flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">Reports: {csvReady.reports.length}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">Cards: {csvReady.parsed.candidates.length}</span>
            {csvReady.failures.length > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">Errors: {csvReady.failures.length}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="mt-6 rounded-md border border-zinc-700 bg-zinc-900 px-6 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={csvReady.parsed.candidates.length === 0}
            onClick={() =>
              onContinue(withThemesMoeCardFilters(csvReady.parsed, currentThemesMoeCardFilters))
            }
          >
            {copy.continue}
          </button>
        </div>
      ) : null}

      {jsonReady ? (
        <div className="panel fade-in rounded-2xl px-6 py-6">
          <div className="flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">Cards: {jsonReady.candidates.length}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">Tiers: {jsonReady.tierState.tiers.length}</span>
          </div>
          <button
            type="button"
            className="mt-6 rounded-md border border-zinc-700 bg-zinc-900 px-6 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={jsonReady.candidates.length === 0}
            onClick={() => onImportJson(jsonReady)}
          >
            {copy.continue}
          </button>
        </div>
      ) : null}

      {malUserReady ? (
        <div className="panel fade-in rounded-2xl px-6 py-6">
          <div className="flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">Reports: {malUserReady.reports.length}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">Cards: {malUserReady.parsed.candidates.length}</span>
            {malUserReady.duplicateUsers > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">
                Duplicate users: {malUserReady.duplicateUsers}
              </span>
            ) : null}
            {malUserReady.invalidUsers.length > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">
                Invalid users: {malUserReady.invalidUsers.length}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="mt-6 rounded-md border border-zinc-700 bg-zinc-900 px-6 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={malUserReady.parsed.candidates.length === 0}
            onClick={() =>
              onContinue(withThemesMoeCardFilters(malUserReady.parsed, currentThemesMoeCardFilters))
            }
          >
            {copy.continue}
          </button>
        </div>
      ) : null}

      {malReady ? (
        <div className="panel fade-in rounded-2xl px-6 py-6">
          <div className="flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">Reports: {malReady.reports.length}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">Cards: {malReady.parsed.candidates.length}</span>
            {malReady.duplicateIds > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">Duplicate IDs: {malReady.duplicateIds}</span>
            ) : null}
            {malReady.invalidIds.length > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">Invalid IDs: {malReady.invalidIds.length}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="mt-6 rounded-md border border-zinc-700 bg-zinc-900 px-6 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={malReady.parsed.candidates.length === 0}
            onClick={() =>
              onContinue(withThemesMoeCardFilters(malReady.parsed, currentThemesMoeCardFilters))
            }
          >
            {copy.continue}
          </button>
        </div>
      ) : null}

      {imageReady ? (
        <div className="panel fade-in rounded-2xl px-6 py-6">
          <div className="flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">
              {copy.imagesCount(imageReady.parsed.candidates.length)}
            </span>
            {imageReady.duplicates > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">
                {copy.imagesDuplicates(imageReady.duplicates)}
              </span>
            ) : null}
            {imageReady.invalid.length > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">
                {copy.imagesInvalid(imageReady.invalid.length)}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="mt-6 rounded-md border border-zinc-700 bg-zinc-900 px-6 py-2 text-sm font-semibold text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={imageReady.parsed.candidates.length === 0}
            onClick={() =>
              onContinue(withThemesMoeCardFilters(imageReady.parsed, currentThemesMoeCardFilters))
            }
          >
            {copy.continue}
          </button>
        </div>
      ) : null}

      {importLog ? (
        <details className="panel fade-in rounded-2xl px-6 py-6" open>
          <summary className="cursor-pointer text-sm font-semibold text-zinc-100">
            Import Log ({importLog.source}) - titles: {importLog.titles.length}
          </summary>

          <div className="mt-4 flex flex-wrap gap-3">
            <span className="chip rounded-full px-4 py-2 text-sm">Total: {importLog.total}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">Added: {importLog.added}</span>
            <span className="chip rounded-full px-4 py-2 text-sm">Skipped: {importLog.skipped}</span>
            {importLog.duplicates > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">Duplicates: {importLog.duplicates}</span>
            ) : null}
            {importLog.invalid > 0 ? (
              <span className="chip rounded-full px-4 py-2 text-sm">Invalid: {importLog.invalid}</span>
            ) : null}
          </div>

          {importLog.notes.length > 0 ? (
            <details className="mt-4 text-sm text-zinc-300">
              <summary className="cursor-pointer">Notes</summary>
              <div className="mt-2 grid gap-1 rounded-xl border border-zinc-700 bg-zinc-900 p-3">
                {importLog.notes.map((note, index) => (
                  <code key={`${note}-${index}`} className="text-xs text-zinc-300">
                    {note}
                  </code>
                ))}
              </div>
            </details>
          ) : null}

          {importLog.invalidEntries.length > 0 ? (
            <details className="mt-4 text-sm text-zinc-300">
              <summary className="cursor-pointer">Invalid entries</summary>
              <div className="mt-2 grid gap-1 rounded-xl border border-zinc-700 bg-zinc-900 p-3">
                {importLog.invalidEntries.map((entry, index) => (
                  <code key={`${entry}-${index}`} className="text-xs text-zinc-300">
                    {entry}
                  </code>
                ))}
              </div>
            </details>
          ) : null}

          <div className="mt-4 grid gap-3">
            {importLog.titles.map((title, index) => (
              <details
                key={`${title.title}-${index}`}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm text-zinc-300"
              >
                <summary className="cursor-pointer">
                  {title.title} - {title.added}/{title.total}
                  {title.reason ? ` (${title.reason})` : ""}
                </summary>
                <div className="mt-2 grid gap-1">
                  {title.items.map((item, itemIndex) => (
                    <code key={`${title.title}-${item.label}-${itemIndex}`} className="text-xs text-zinc-300">
                      [{item.status}] {item.label}
                      {item.reason ? ` - ${item.reason}` : ""}
                      {item.sourceUrl ? ` - ${item.sourceUrl}` : ""}
                    </code>
                  ))}
                </div>
              </details>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
