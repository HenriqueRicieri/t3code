import { cn } from "~/lib/utils";
import { clampPercent, type HudTone } from "./ChatSessionHud.logic";

interface HudProgressRingProps {
  readonly percent: number | null;
  readonly tone: HudTone;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly tickPercent?: number | null;
  readonly ariaLabel?: string;
  readonly className?: string;
}

function strokeClassForTone(tone: HudTone): string {
  switch (tone) {
    case "error":
      return "stroke-error";
    case "warning":
      return "stroke-warning";
    case "ok":
      return "stroke-success";
  }
}

export function HudProgressRing({
  percent,
  tone,
  size = 14,
  strokeWidth,
  tickPercent = null,
  ariaLabel,
  className,
}: HudProgressRingProps) {
  const sw = strokeWidth ?? Math.max(2, Number((size / 6).toFixed(2)));
  const radius = (size - sw) / 2;
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = clampPercent(percent) ?? 0;
  const dashOffset = circumference * (1 - clamped / 100);
  const clampedTick = clampPercent(tickPercent);
  const showTick = clampedTick !== null && clampedTick > 0 && clampedTick < 100;

  let tickCoords: { x1: number; y1: number; x2: number; y2: number } | null = null;
  if (showTick) {
    const angle = (clampedTick / 100) * 2 * Math.PI - Math.PI / 2;
    const innerR = Math.max(0.5, radius - sw * 0.75);
    const outerR = Math.min(center - 0.25, radius + sw * 0.75);
    tickCoords = {
      x1: center + innerR * Math.cos(angle),
      y1: center + innerR * Math.sin(angle),
      x2: center + outerR * Math.cos(angle),
      y2: center + outerR * Math.sin(angle),
    };
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={cn("shrink-0", className)}
    >
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        strokeWidth={sw}
        className="stroke-foreground/15 dark:stroke-foreground/20"
      />
      {clamped > 0 ? (
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${center} ${center})`}
          className={cn(
            "transition-[stroke-dashoffset] duration-150 ease-out motion-reduce:transition-none",
            strokeClassForTone(tone),
          )}
        />
      ) : null}
      {tickCoords ? (
        <line
          x1={tickCoords.x1}
          y1={tickCoords.y1}
          x2={tickCoords.x2}
          y2={tickCoords.y2}
          strokeWidth={Math.max(1.25, sw * 0.45)}
          strokeLinecap="round"
          className="stroke-foreground/75"
        />
      ) : null}
    </svg>
  );
}
