"use client";

import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { Loader2, Square, Sparkles, CheckCircle2 } from "lucide-react";
import {
  GenerationStatus,
  type GenerationLanguage,
  type GenerationPhaseDef,
  type GenerationSnapshot,
  type GenerationUiSize,
} from "./generationStatus";

export type GenerationStatusControlProps = {
  language: GenerationLanguage;
  size?: GenerationUiSize;
  /** When true, shows running UI (Stop or disabled) + status row. */
  running: boolean;
  done?: boolean;
  /** Current human-readable step. */
  step?: string | null;
  sentBytes?: number | null;
  receivedBytes?: number | null;
  /** 0-based phase index; phase fraction hidden when phaseCount <= 1. */
  phaseIndex?: number;
  phaseCount?: number;
  phases?: GenerationPhaseDef[];
  idleLabel: ReactNode;
  idleIcon?: ReactNode;
  stopLabel?: string;
  stopIcon?: ReactNode;
  disabled?: boolean;
  /** Idle click handler. */
  onClick?: () => void;
  /**
   * When provided and running, the button morphs to Stop and stays clickable.
   * Omit when the job cannot be aborted — button stays disabled with status below.
   */
  onStop?: () => void;
  className?: string;
  buttonClassName?: string;
  type?: "button" | "submit";
  /** Visual style of the action button. */
  variant?: "filled" | "outline" | "ghost";
  /** Optional status-instance: keeps elapsed/bytes in sync when used as the source of truth. */
  status?: GenerationStatus;
  /** When true, omit the status row / progress bar under the button (e.g. status shown elsewhere). */
  hideStatus?: boolean;
};

function sizeStyles(size: GenerationUiSize) {
  switch (size) {
    case "sm":
      return {
        wrap: "gap-1",
        button: "h-8 text-xs font-bold px-2.5 py-1 rounded-lg gap-1.5 whitespace-nowrap min-h-0",
        icon: "h-3.5 w-3.5",
        status: "text-xs leading-tight",
        bar: "h-0.5 mt-1",
      };
    case "lg":
      return {
        wrap: "gap-2.5",
        button: "text-base sm:text-xl font-black px-6 py-4 sm:py-5 rounded-[1.5rem] gap-3 min-h-14 sm:min-h-16",
        icon: "h-5 w-5 sm:h-6 sm:w-6",
        status: "text-sm sm:text-base leading-snug",
        bar: "h-2 mt-2",
      };
    default:
      return {
        wrap: "gap-2",
        button: "text-sm font-semibold px-5 py-2.5 rounded-md gap-2 min-h-10",
        icon: "h-4 w-4",
        status: "text-sm leading-snug",
        bar: "h-1.5 mt-1.5",
      };
  }
}

function variantStyles(variant: "filled" | "outline" | "ghost", running: boolean, canStop: boolean) {
  if (variant === "outline") {
    return running && canStop
      ? "border border-red-500 text-red-600 hover:bg-red-500 hover:text-white"
      : "border border-theme-main text-theme-main hover:bg-theme-main hover:text-white disabled:hover:bg-transparent disabled:hover:text-theme-main";
  }
  if (variant === "ghost") {
    return running && canStop
      ? "text-red-600 hover:bg-red-50"
      : "text-theme-main hover:bg-theme-main/10";
  }
  // filled
  return running && canStop
    ? "bg-red-600 hover:bg-red-700 text-white shadow-sm"
    : "bg-theme-main hover:bg-theme-hover text-white shadow-sm";
}

/**
 * While Stop is active, keep parent sizing/layout (e.g. h-8, whitespace-nowrap)
 * but drop color/fill utilities that would fight the red Stop styling.
 */
function stopSafeButtonClassName(className: string): string {
  return className
    .split(/\s+/)
    .filter(Boolean)
    .filter(token => {
      const bare = token.replace(/^(?:hover|focus|active|disabled):/u, "").replace(/^!/u, "");
      if (
        /^(?:bg-|text-(?!xs$|sm$|base$|lg$|xl$|\[)|border-|from-|via-|to-|ring-|outline-|shadow-|opacity-)/u.test(bare)
      ) {
        return false;
      }
      if (/^(?:hover|focus|active|disabled):/u.test(token) && /(?:bg-|text-|border-|shadow-|opacity-)/u.test(token)) {
        return false;
      }
      return true;
    })
    .join(" ");
}

function buildSnapshot(props: GenerationStatusControlProps, elapsedMs: number): GenerationSnapshot {
  if (props.status) {
    const snap = props.status.getSnapshot();
    return { ...snap, elapsedMs, elapsedLabel: GenerationStatus.formatElapsed(elapsedMs) };
  }

  const language = props.language;
  const size = props.size ?? "md";
  const phases = props.phases ?? [];
  const phaseCount = props.phaseCount ?? (phases.length || 1);
  const phaseIndex = Math.max(0, Math.min(props.phaseIndex ?? 0, Math.max(0, phaseCount - 1)));
  const showPhaseFraction = phaseCount > 1;
  const phase = phases[phaseIndex];
  const stepLabel = props.step
    ?? (phase ? (language === "zh" ? phase.labelZh : phase.labelEn) : "")
    ?? (language === "zh" ? "處理中…" : "Working…");
  const sentBytes = props.sentBytes ?? null;
  const receivedBytes = props.receivedBytes ?? null;

  return {
    running: props.running,
    done: !!props.done,
    failed: false,
    size,
    language,
    phases,
    phaseIndex,
    stepLabel,
    sentBytes,
    receivedBytes,
    bytesLabel: GenerationStatus.formatTrafficLabel(sentBytes, receivedBytes, language),
    elapsedMs,
    elapsedLabel: GenerationStatus.formatElapsed(elapsedMs),
    showPhaseFraction,
    phaseFractionLabel: showPhaseFraction
      ? (language === "zh" ? `階段 ${phaseIndex + 1}/${phaseCount}` : `Phase ${phaseIndex + 1} of ${phaseCount}`)
      : null,
    phaseProgress: showPhaseFraction
      ? Math.min(1, (phaseIndex + (props.done ? 1 : 0.35)) / phaseCount)
      : null,
    canStop: props.running && typeof props.onStop === "function",
  };
}

/**
 * Primary generation control: idle label → Stop (if onStop) or disabled spinner,
 * with a status row underneath (step · phase · bytes · elapsed).
 * Use size="sm" for tight slots (translate); omit phaseCount/phases<=1 to hide phase fraction.
 */
export function GenerationStatusControl(props: GenerationStatusControlProps) {
  const {
    language,
    size = "md",
    running,
    done = false,
    idleLabel,
    idleIcon,
    stopLabel,
    stopIcon,
    disabled = false,
    onClick,
    onStop,
    className = "",
    buttonClassName = "",
    type = "button",
    variant = "filled",
    status,
    hideStatus = false,
  } = props;

  const [, tick] = useReducer((n: number) => n + 1, 0);
  const startedAtRef = useRef<number | null>(null);
  // Bottom elapsed = current sub-task only (resets when the step or phase changes).
  const taskKey = `${props.phaseIndex ?? 0}:${props.step ?? ""}`;

  useEffect(() => {
    if (!status) return;
    return status.subscribe(() => tick());
  }, [status]);

  useEffect(() => {
    if (!running) {
      startedAtRef.current = null;
      return;
    }
    startedAtRef.current = Date.now();
    const id = window.setInterval(() => tick(), 250);
    return () => window.clearInterval(id);
  }, [running, taskKey]);

  const elapsedMs = running && startedAtRef.current != null
    ? Date.now() - startedAtRef.current
    : status?.getSnapshot().elapsedMs ?? 0;

  const snapshot = buildSnapshot(props, elapsedMs);
  const styles = sizeStyles(size);
  const canStop = running && typeof onStop === "function";
  const stopText = stopLabel ?? (language === "zh" ? "停止" : "Stop");
  // Stop must stay clickable even if the parent passes disabled while running
  const isDisabled = canStop ? false : (disabled || running);

  const leftBits: string[] = [];
  if (snapshot.stepLabel) leftBits.push(snapshot.stepLabel);
  if (snapshot.showPhaseFraction && snapshot.phaseFractionLabel) leftBits.push(snapshot.phaseFractionLabel);

  const rightBits: string[] = [];
  if (snapshot.bytesLabel) rightBits.push(snapshot.bytesLabel);
  if (running && size !== "sm") rightBits.push(snapshot.elapsedLabel);
  else if (running && size === "sm" && snapshot.bytesLabel == null) rightBits.push(snapshot.elapsedLabel);

  const hasStatus = leftBits.length > 0 || rightBits.length > 0;

  return (
    <div className={`flex w-full flex-col ${styles.wrap} ${className}`}>
      <button
        type={type}
        data-generation-control=""
        onClick={() => {
          if (canStop) onStop?.();
          else if (!running) onClick?.();
        }}
        disabled={isDisabled}
        aria-busy={running || undefined}
        className={[
          "inline-flex w-full items-center justify-center transition-colors disabled:cursor-not-allowed",
          running && !canStop ? "cursor-wait disabled:opacity-100" : "disabled:opacity-50",
          styles.button,
          variantStyles(variant, running, canStop),
          // Keep height/layout from parent; strip color overrides so Stop stays red
          canStop ? stopSafeButtonClassName(buttonClassName) : buttonClassName,
        ].join(" ")}
      >
        {running ? (
          canStop ? (
            <>
              {stopIcon ?? <Square className={`${styles.icon} shrink-0 fill-current`} />}
              <span>{stopText}</span>
            </>
          ) : done ? (
            <>
              <CheckCircle2 className={`${styles.icon} shrink-0`} />
              <span className="truncate">{snapshot.stepLabel || idleLabel}</span>
            </>
          ) : (
            <>
              <Loader2 className={`${styles.icon} shrink-0 animate-spin`} />
              <span className="truncate">
                {size === "sm"
                  ? (snapshot.stepLabel || (language === "zh" ? "處理中…" : "Working…"))
                  : (language === "zh" ? "生成中…" : "Generating…")}
              </span>
            </>
          )
        ) : (
          <>
            {idleIcon ?? <Sparkles className={`${styles.icon} shrink-0`} />}
            <span>{idleLabel}</span>
          </>
        )}
      </button>

      {!hideStatus && running && hasStatus && (
        <div className="w-full min-w-0" aria-live="polite">
          <div className={`flex w-full items-baseline justify-between gap-3 text-theme-text-muted tabular-nums ${styles.status}`}>
            <p className="min-w-0 flex-1 truncate font-medium text-theme-text-dark">
              {leftBits.map((bit, i) => (
                <span key={`left-${i}-${bit}`}>
                  {i > 0 && <span className="mx-1.5 font-normal text-theme-text-muted opacity-40" aria-hidden>·</span>}
                  <span>{bit}</span>
                </span>
              ))}
            </p>
            {rightBits.length > 0 && (
              <p
                className="shrink-0 text-right font-semibold tracking-tight"
                aria-label={language === "zh" ? "目前步驟已用時間" : "Current step elapsed time"}
              >
                {rightBits.map((bit, i) => (
                  <span key={`right-${i}-${bit}`}>
                    {i > 0 && <span className="mx-1.5 font-normal opacity-40" aria-hidden>·</span>}
                    <span>{bit}</span>
                  </span>
                ))}
              </p>
            )}
          </div>
          {snapshot.showPhaseFraction && snapshot.phaseProgress != null && (
            <div className={`w-full overflow-hidden rounded-full bg-theme-border-light ${styles.bar}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(snapshot.phaseProgress * 100)}>
              <div
                className="h-full rounded-full bg-theme-main transition-[width] duration-500 ease-out"
                style={{ width: `${Math.round(snapshot.phaseProgress * 100)}%` }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Subscribe a GenerationStatus instance into React renders. */
export function useGenerationStatus(factory: () => GenerationStatus): GenerationStatus {
  const ref = useRef<GenerationStatus | null>(null);
  if (!ref.current) ref.current = factory();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => ref.current!.subscribe(() => tick()), []);
  return ref.current;
}
