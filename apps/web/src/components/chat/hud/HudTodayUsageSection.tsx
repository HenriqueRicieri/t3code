import { makeWindow } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { useUsage } from "../../../state/usage";
import { Skeleton } from "../../ui/skeleton";
import {
  readUsagePagePreferences,
  saveUsagePagePreferences,
} from "../../usage/usagePagePreferences";
import {
  formatPercentPt,
  formatTokensPt,
  formatUsdPt,
  shortModelLabel,
} from "./ChatSessionHud.logic";

function openUsageDashboard() {
  saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "cost", windowDays: 1 });
}

let cachedTodayKey: string | null = null;
let cachedTodayWindow:
  | (ReturnType<typeof makeWindow> & {
      readonly provisional: true;
      readonly maxStaleMs: number;
    })
  | null = null;

function getTodayWindow(nowMinute: string) {
  const parsed = Date.parse(`${nowMinute}:00Z`);
  const date = Number.isFinite(parsed) ? new Date(parsed) : new Date();
  const next = makeWindow(1, date, "day");
  const key = `${next.sinceDay}|${next.untilDay}|${next.timeZone}`;
  if (cachedTodayWindow !== null && cachedTodayKey === key) {
    return cachedTodayWindow;
  }
  cachedTodayKey = key;
  cachedTodayWindow = {
    ...next,
    provisional: true,
    maxStaleMs: 60_000,
  };
  return cachedTodayWindow;
}

export function HudTodayUsageSection({ onNavigate }: { readonly onNavigate?: () => void }) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const windowInput = getTodayWindow(nowMinute);
  const { merged, selectedEnvironments, isPending, isPartial, shown } = useUsage(windowInput);
  const data = shown?.merged ?? merged;

  const hasAnyError = selectedEnvironments.some((env) => env.error !== null);
  const allDenied =
    selectedEnvironments.length > 0 && selectedEnvironments.every((env) => !env.canReadDiagnostics);
  const inputTotal = data.uncachedInputTokens + data.cachedInputTokens + data.cacheCreationTokens;
  const cacheHit = inputTotal > 0 ? (data.cachedInputTokens / inputTotal) * 100 : null;
  const topModels = data.models.slice(0, 3);

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          <T>Uso de hoje</T>
        </span>
        <Link
          to="/usage"
          onClick={() => {
            openUsageDashboard();
            onNavigate?.();
          }}
          className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-2xs font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <T>Abrir painel completo</T>
          <ArrowUpRightIcon className="size-3" aria-hidden />
        </Link>
      </div>

      {isPending && shown === null ? (
        <div className="grid grid-cols-3 gap-2">
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
          <Skeleton className="h-11" />
        </div>
      ) : allDenied ? (
        <p className="text-xs text-muted-foreground">
          <T>Sem permissão de leitura de diagnóstico neste ambiente.</T>
        </p>
      ) : data.records === 0 && data.totalTokens === 0 ? (
        <p className="text-xs text-muted-foreground">
          {hasAnyError
            ? gt`Não foi possível ler o uso de hoje neste ambiente.`
            : gt`Nenhum registro de uso contabilizado hoje ainda.`}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1.5">
            <div className="flex flex-col rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
              <span className="text-3xs text-muted-foreground">
                <T>Equiv. API</T>
              </span>
              <span className="text-xs font-semibold tabular-nums text-foreground">
                {formatUsdPt(data.costUsd)}
              </span>
            </div>
            <div className="flex flex-col rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
              <span className="text-3xs text-muted-foreground">
                <T>Tokens</T>
              </span>
              <span className="text-xs font-semibold tabular-nums text-foreground">
                {formatTokensPt(data.totalTokens)}
              </span>
            </div>
            <div className="flex flex-col rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
              <span className="text-3xs text-muted-foreground">
                <T>Cache hit</T>
              </span>
              <span className="text-xs font-semibold tabular-nums text-foreground">
                {cacheHit !== null ? formatPercentPt(cacheHit) : "-"}
              </span>
            </div>
          </div>

          {data.costQuality.cacheSavingsUsd > 0 ? (
            <p className="text-2xs tabular-nums text-muted-foreground">
              <T>
                Economia com cache: <Var>{formatUsdPt(data.costQuality.cacheSavingsUsd)}</Var>
                <Var>{isPartial ? gt` (parcial)` : ""}</Var>
              </T>
            </p>
          ) : isPartial ? (
            <p className="text-2xs text-muted-foreground">
              <T>Atualizando dados de outro ambiente...</T>
            </p>
          ) : null}

          {topModels.length > 0 ? (
            <div className="flex flex-col gap-1">
              {topModels.map((entry) => (
                <div
                  key={`${entry.provider}:${entry.model}`}
                  className="flex items-center justify-between gap-2 text-2xs text-muted-foreground"
                >
                  <span className="truncate">{shortModelLabel(entry.model) ?? entry.model}</span>
                  <span className="shrink-0 tabular-nums text-foreground/85">
                    {formatTokensPt(entry.totalTokens)} · {formatUsdPt(entry.costUsd)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
