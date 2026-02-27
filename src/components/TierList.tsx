import { useState } from "react";
import { ImportScreen } from "../tierlist/components/ImportScreen";
import { TierListScreen } from "../tierlist/components/TierListScreen";
import { clearAutosave } from "../tierlist/lib/autosave";
import type { ImportJsonResult } from "../tierlist/lib/importTierlistJson";
import type { ParseResult } from "../tierlist/lib/parseTxtLinks";
import type { Candidate, TierState } from "../tierlist/types";

const TIERLIST_SCOPE = "afg-tierlist";
type TierListMode = "import" | "board";

export default function TierList() {
  const [mode, setMode] = useState<TierListMode>("import");
  const [sessionVersion, setSessionVersion] = useState(0);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [initialState, setInitialState] = useState<TierState | null>(null);

  function handleContinue(result: ParseResult) {
    clearAutosave(TIERLIST_SCOPE);
    setCandidates(result.candidates);
    setInitialState(null);
    setSessionVersion((prev) => prev + 1);
    setMode("board");
  }

  function handleImportJson(result: ImportJsonResult) {
    clearAutosave(TIERLIST_SCOPE);
    setCandidates(result.candidates);
    setInitialState(result.tierState);
    setSessionVersion((prev) => prev + 1);
    setMode("board");
  }

  function handleReset() {
    clearAutosave(TIERLIST_SCOPE);
    setCandidates([]);
    setInitialState(null);
    setSessionVersion((prev) => prev + 1);
    setMode("import");
  }

  if (mode === "import") {
    return (
      <div className="tierlist-page">
        <ImportScreen onContinue={handleContinue} onImportJson={handleImportJson} />
      </div>
    );
  }

  return (
    <TierListScreen
      key={sessionVersion}
      candidates={candidates}
      initialState={initialState}
      sessionId={TIERLIST_SCOPE}
      onReset={handleReset}
    />
  );
}
