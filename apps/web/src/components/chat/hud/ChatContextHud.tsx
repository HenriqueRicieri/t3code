import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, FlameIcon, SnowflakeIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { cn } from "../../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import {
  deriveHudContext,
  formatPercentPt,
  formatSpanPt,
  formatTokensPt,
  hudToneBadgeClass,
  hudToneBgClass,
  hudToneTextClass,
  shortModelLabel,
  shortProviderLabel,
} from "./ChatSessionHud.logic";
import { HudErrorBoundary } from "./HudErrorBoundary";
import { toggleContextCollapsed, toggleHudMode, useHudPreferences } from "./hudPreferencesStore";
import { HudProgressRing } from "./HudProgressRing";

export interface ChatContextHudProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly liveTokenUsage: OrchestrationV2ProviderTurnTokenUsage | null;
  readonly isWorking?: boolean;
}

function useWarmCacheNow(baseNow: number, shouldTick: boolean): number {
  const [tickNow, setTickNow] = useState<number>(baseNow);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a 15s timer synced while prompt cache is warm
  useEffect(() => {
    if (!shouldTick) return;
    const timer = window.setInterval(() => {
      setTickNow(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [shouldTick]);
  return shouldTick && tickNow > baseNow ? tickNow : baseNow;
}

function ChatContextHudInner({
  environmentId,
  cwd,
  providerInstanceId,
  model,
  contextWindow,
  liveTokenUsage,
  isWorking = false,
}: ChatContextHudProps) {
  const gt = useGT();
  const prefs = useHudPreferences();
  const nowMinute = useNowMinute();
  const parsedMinute = Date.parse(`${nowMinute}:00Z`);
  const minuteMs = Number.isFinite(parsedMinute) ? parsedMinute : 0;

  const [popoverOpen, setPopoverOpen] = useState(false);

  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId) ?? null;

  const initialContext = deriveHudContext(contextWindow, liveTokenUsage, minuteMs, prefs.mode);
  const now = useWarmCacheNow(minuteMs, initialContext?.cacheState === "warm");
  const context =
    now === minuteMs
      ? initialContext
      : deriveHudContext(contextWindow, liveTokenUsage, now, prefs.mode);

  const providerLabel =
    provider?.displayName?.trim() || (provider ? shortProviderLabel(provider.driver) : null);
  const modelLabel = shortModelLabel(model);
  const modeLabel = prefs.mode === "used" ? gt`% usado` : gt`% livre`;

  if (prefs.contextCollapsed) {
    return (
      <div data-custom-context-hud="collapsed" className="mb-1 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={toggleContextCollapsed}
          aria-label={gt`Expandir barra de contexto da conversa`}
          className="inline-flex h-5 cursor-pointer items-center gap-1.5 rounded-full border border-border/65 bg-card/85 px-2 text-2xs font-medium text-muted-foreground outline-none transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              context === null ? "bg-muted-foreground/60" : hudToneBgClass(context.tone),
            )}
          />
          <span>
            <T>Contexto</T>
          </span>
          {context?.displayPercent !== null && context?.displayPercent !== undefined ? (
            <span className="tabular-nums text-foreground/85">
              {formatPercentPt(context.displayPercent)}
            </span>
          ) : null}
          <ChevronUpIcon className="size-3" aria-hidden />
        </button>
      </div>
    );
  }

  const contextInputTotal = context?.inputTokens ?? 0;
  const cachedShare =
    context?.maxTokens && context.cachedInputTokens
      ? Math.min(100, (context.cachedInputTokens / context.maxTokens) * 100)
      : 0;
  const uncachedShare =
    context?.maxTokens && context.uncachedInputTokens
      ? Math.min(
          Math.max(0, 100 - cachedShare),
          (context.uncachedInputTokens / context.maxTokens) * 100,
        )
      : 0;
  const outputShare =
    context?.maxTokens && context.outputTokens
      ? Math.min(
          Math.max(0, 100 - cachedShare - uncachedShare),
          (context.outputTokens / context.maxTokens) * 100,
        )
      : 0;
  const hasSegmentedBreakdown =
    context !== null &&
    context.maxTokens !== null &&
    (contextInputTotal > 0 || (context.outputTokens ?? 0) > 0);
  const contextBarFill =
    context?.displayPercent !== null && context?.displayPercent !== undefined
      ? Math.max(0, Math.min(100, context.displayPercent))
      : 0;

  return (
    <div
      data-custom-context-hud="expanded"
      className="@container mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-border/65 bg-card/85 px-2.5 py-1 shadow-xs"
    >
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={gt`Abrir detalhes do contexto da conversa`}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-1 py-0.5 text-left text-xs outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-foreground/[0.05] dark:hover:bg-white/[0.06] dark:data-popup-open:bg-white/[0.08]"
            />
          }
        >
          {context ? (
            <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
              <span className="text-2xs font-medium text-muted-foreground">
                <T>Contexto</T>
              </span>
              <span
                className={cn("text-xs font-semibold tabular-nums", hudToneTextClass(context.tone))}
              >
                {context.displayPercent !== null
                  ? formatPercentPt(context.displayPercent)
                  : formatTokensPt(context.usedTokens)}
              </span>
              <span className="relative h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-foreground/12">
                {contextBarFill > 0 ? (
                  <span
                    className={cn(
                      "block h-full rounded-full transition-[width] duration-150 ease-out motion-reduce:transition-none",
                      hudToneBgClass(context.tone),
                    )}
                    style={{ width: `${contextBarFill}%` }}
                  />
                ) : null}
                {context.compactTickPercent !== null ? (
                  <span
                    aria-hidden
                    className="absolute -inset-y-px w-0.5 -translate-x-1/2 rounded-full bg-foreground/85"
                    style={{
                      left: `clamp(1px, ${context.compactTickPercent}%, calc(100% - 1px))`,
                    }}
                  />
                ) : null}
              </span>
              {context.maxTokens !== null ? (
                <span className="text-2xs tabular-nums text-muted-foreground">
                  {formatTokensPt(context.usedTokens)} / {formatTokensPt(context.maxTokens)}
                </span>
              ) : null}
              {context.compactAt !== null ? (
                <span className="hidden truncate text-2xs tabular-nums text-muted-foreground @md:inline">
                  {context.isPastCompact
                    ? gt`· acima da compactação`
                    : gt`· compacta em ${{ target: formatTokensPt(context.compactAt) }} (faltam ${{ left: formatTokensPt(context.tokensUntilCompact) }})`}
                </span>
              ) : null}
              {context.cacheState === "warm" ? (
                <span className="hidden items-center gap-0.5 rounded-full bg-success/12 px-1.5 py-0.5 text-3xs font-medium tabular-nums text-success-foreground @lg:inline-flex">
                  <FlameIcon className="size-2.5" aria-hidden />
                  {context.cacheHitPercent !== null &&
                  context.cacheExpiresInMs !== null &&
                  context.cacheExpiresInMs > 0
                    ? gt`cache ${{ pct: formatPercentPt(context.cacheHitPercent) }} · ${{ span: formatSpanPt(context.cacheExpiresInMs) }}`
                    : context.cacheHitPercent !== null
                      ? gt`cache ${{ pct: formatPercentPt(context.cacheHitPercent) }}`
                      : gt`cache quente`}
                </span>
              ) : context.cacheState === "cold" ? (
                <span className="hidden items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground @lg:inline-flex">
                  <SnowflakeIcon className="size-2.5" aria-hidden />
                  <T>cache frio</T>
                </span>
              ) : null}
            </span>
          ) : (
            <span className="truncate text-2xs text-muted-foreground">
              <T>Contexto disponível após a 1ª resposta</T>
            </span>
          )}
        </PopoverTrigger>

        <PopoverPopup
          side="top"
          align="start"
          sideOffset={6}
          padding="compact"
          className="w-[min(23rem,calc(100vw-2rem))]"
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 border-b border-border/55 pb-2">
              <div className="flex min-w-0 items-center gap-2">
                {provider ? (
                  <ProviderInstanceIcon
                    driverKind={provider.driver}
                    displayName={providerLabel ?? provider.driver}
                    accentColor={provider.accentColor}
                    iconClassName="size-4"
                  />
                ) : null}
                <div className="flex min-w-0 flex-col">
                  <span className="truncate text-xs font-semibold text-foreground">
                    <T>Contexto da conversa</T>
                  </span>
                  {providerLabel || modelLabel ? (
                    <span className="truncate text-2xs text-muted-foreground">
                      {[providerLabel, modelLabel].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="micro"
                        variant="outline"
                        aria-pressed={prefs.mode === "remaining"}
                        onClick={toggleHudMode}
                      />
                    }
                  >
                    {modeLabel}
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    <T>Alternar entre percentual usado e livre</T>
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={gt`Recolher barra de contexto`}
                        onClick={() => {
                          setPopoverOpen(false);
                          toggleContextCollapsed();
                        }}
                      />
                    }
                  >
                    <ChevronDownIcon className="size-3" aria-hidden />
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    <T>Recolher barra</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>

            {context ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-2xs text-muted-foreground">
                    {prefs.mode === "used" ? gt`Mostrando % usado` : gt`Mostrando % livre`}
                  </span>
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 text-3xs font-medium tabular-nums",
                      hudToneBadgeClass(context.tone),
                    )}
                  >
                    {context.displayPercent !== null
                      ? prefs.mode === "used"
                        ? gt`${{ pct: formatPercentPt(context.displayPercent) }} usado`
                        : gt`${{ pct: formatPercentPt(context.displayPercent) }} livre`
                      : gt`${{ tokens: formatTokensPt(context.usedTokens) }} tokens`}
                  </span>
                </div>

                <div className="flex items-center gap-2.5">
                  <HudProgressRing
                    percent={context.displayPercent}
                    tone={context.tone}
                    size={30}
                    strokeWidth={4}
                    tickPercent={context.compactTickPercent}
                    ariaLabel={gt`Uso da janela de contexto`}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-xs font-semibold tabular-nums text-foreground">
                      {context.maxTokens !== null
                        ? `${context.usedTokens.toLocaleString("pt-BR")} / ${context.maxTokens.toLocaleString("pt-BR")}`
                        : gt`${{ tokens: context.usedTokens.toLocaleString("pt-BR") }} tokens`}
                    </span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {context.compactAt !== null
                        ? context.isPastCompact
                          ? gt`Acima do ponto de compactação (${{ tokens: formatTokensPt(context.compactAt) }})`
                          : gt`Faltam ${{ left: formatTokensPt(context.tokensUntilCompact) }} para compactar em ${{ target: formatTokensPt(context.compactAt) }}`
                        : gt`Sem limite de compactação informado`}
                    </span>
                  </div>
                </div>

                <div className="relative h-2 w-full overflow-hidden rounded-full bg-foreground/10">
                  {hasSegmentedBreakdown && prefs.mode === "used" ? (
                    <div className="flex h-full w-full">
                      {cachedShare > 0 ? (
                        <div
                          className="h-full bg-success/75"
                          style={{ width: `${cachedShare}%` }}
                        />
                      ) : null}
                      {uncachedShare > 0 ? (
                        <div className="h-full bg-info/80" style={{ width: `${uncachedShare}%` }} />
                      ) : null}
                      {outputShare > 0 ? (
                        <div
                          className="h-full bg-warning/80"
                          style={{ width: `${outputShare}%` }}
                        />
                      ) : null}
                    </div>
                  ) : contextBarFill > 0 ? (
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width] duration-150 ease-out motion-reduce:transition-none",
                        hudToneBgClass(context.tone),
                      )}
                      style={{ width: `${contextBarFill}%` }}
                    />
                  ) : null}
                  {context.compactTickPercent !== null ? (
                    <span
                      aria-hidden
                      className="absolute -inset-y-px w-0.5 -translate-x-1/2 rounded-full bg-foreground/85"
                      style={{
                        left: `clamp(1px, ${context.compactTickPercent}%, calc(100% - 1px))`,
                      }}
                    />
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground tabular-nums">
                  {context.inputTokens !== null ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="size-1.5 rounded-full bg-info/80" aria-hidden />
                      <T>
                        Entrada nova: <Var>{formatTokensPt(context.uncachedInputTokens)}</Var>
                      </T>
                    </span>
                  ) : null}
                  {context.cachedInputTokens !== null && context.cachedInputTokens > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="size-1.5 rounded-full bg-success/75" aria-hidden />
                      <T>
                        Cache: <Var>{formatTokensPt(context.cachedInputTokens)}</Var>
                        <Var>
                          {context.cacheHitPercent !== null
                            ? ` (${formatPercentPt(context.cacheHitPercent)})`
                            : ""}
                        </Var>
                      </T>
                    </span>
                  ) : null}
                  {context.outputTokens !== null && context.outputTokens > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="size-1.5 rounded-full bg-warning/80" aria-hidden />
                      <T>
                        Saída: <Var>{formatTokensPt(context.outputTokens)}</Var>
                      </T>
                    </span>
                  ) : null}
                </div>

                {context.cacheState !== null ? (
                  <div className="flex items-center gap-1.5 text-2xs tabular-nums">
                    {context.cacheState === "warm" ? (
                      <>
                        <FlameIcon className="size-3 text-success-foreground" aria-hidden />
                        <span className="text-success-foreground">
                          {context.cacheExpiresInMs !== null && context.cacheExpiresInMs > 0
                            ? gt`Cache quente · expira em ${{ span: formatSpanPt(context.cacheExpiresInMs) }}`
                            : gt`Cache quente`}
                        </span>
                      </>
                    ) : (
                      <>
                        <SnowflakeIcon className="size-3 text-muted-foreground" aria-hidden />
                        <span className="text-muted-foreground">
                          <T>Cache frio (expirou)</T>
                        </span>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="rounded-lg border border-border/50 bg-background/45 px-2.5 py-2 text-xs text-muted-foreground">
                <T>Sem leitura ainda. Os dados aparecem após a primeira resposta da conversa.</T>
              </p>
            )}
          </div>
        </PopoverPopup>
      </Popover>

      <div className="flex shrink-0 items-center gap-1.5">
        {provider ? (
          <span className="flex items-center gap-1">
            <ProviderInstanceIcon
              driverKind={provider.driver}
              displayName={providerLabel ?? provider.driver}
              accentColor={provider.accentColor}
              iconClassName="size-3.5"
            />
            {modelLabel ? (
              <span className="hidden max-w-28 truncate text-2xs text-muted-foreground @sm:inline">
                {modelLabel}
              </span>
            ) : null}
            {isWorking ? (
              <span
                aria-label={gt`Gerando resposta`}
                className="size-1.5 animate-status-pulse rounded-full bg-info"
              />
            ) : null}
          </span>
        ) : null}

        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Recolher barra de contexto`}
                onClick={toggleContextCollapsed}
              />
            }
          >
            <ChevronDownIcon className="size-3.5" aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <T>Recolher contexto</T>
          </TooltipPopup>
        </Tooltip>
      </div>
    </div>
  );
}

export function ChatContextHud(props: ChatContextHudProps) {
  const gt = useGT();
  return (
    <HudErrorBoundary
      label={gt`Barra de contexto pausada por erro`}
      className="mb-1.5 rounded-xl border border-border/60"
    >
      <ChatContextHudInner {...props} />
    </HudErrorBoundary>
  );
}
