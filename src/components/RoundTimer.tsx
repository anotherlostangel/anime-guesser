import { i18n } from "../lib/i18n";
import {
  DEFAULT_WARNING_THRESHOLD_SEC,
  getRoundTimerProgress,
  isRoundTimerWarning,
  type RoundPhase,
} from "../lib/round-timer";

type RoundTimerProps = {
  phase: RoundPhase;
  secondsLeft: number;
  totalSeconds: number;
  warningThresholdSec?: number;
};

const PHASE_LABELS: Record<RoundPhase, string> = {
  loading: i18n.roundTimer.phaseLoading,
  answering: i18n.roundTimer.phaseAnswering,
  result: i18n.roundTimer.phaseResult,
  error: i18n.roundTimer.phaseError,
};

export default function RoundTimer({
  phase,
  secondsLeft,
  totalSeconds,
  warningThresholdSec = DEFAULT_WARNING_THRESHOLD_SEC,
}: RoundTimerProps) {
  const t = i18n.roundTimer;
  const isWarning =
    phase === "answering" &&
    isRoundTimerWarning(secondsLeft, warningThresholdSec);
  const progress = getRoundTimerProgress(secondsLeft, totalSeconds);

  return (
    <section
      className={isWarning ? "game-timer game-timer--warning" : "game-timer"}
      aria-live="polite"
    >
      <span className="game-timer__label">{t.label}</span>
      <span className="game-timer__value">
        {secondsLeft}
        <span className="game-timer__suffix">{t.suffixSec}</span>
      </span>
      <span className="game-timer__state">{PHASE_LABELS[phase]}</span>
      <div className="game-timer__bar" aria-hidden="true">
        <span
          className="game-timer__bar-fill"
          style={{ transform: `scaleX(${progress})` }}
        />
      </div>
    </section>
  );
}
