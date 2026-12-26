import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { limitsNotice, resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  FlameIcon,
  PanelBottomIcon,
  PanelTopIcon,
  ShieldCheckIcon,
  SnowflakeIcon,
  TrendingUpIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { usePrimarySettings } from "../../../hooks/useSettings";
import { cn } from "../../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { formatUpcomingTimestamp } from "../../../timestampFormat";
import { providerClients } from "../../settings/providerDriverMeta";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { UsageAccessDialog } from "../../usage/UsageAccessDialog";
import { ResetCreditDialog, useResetCredit } from "../../usage/UsageLimits";
import { AccountChip } from "../../usage/UsageLimitsPooled";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { resolveThreadDetailsLimits, resolveThreadHttpQuotas } from "../ThreadDetailsUsage.logic";
import {
  deriveHudContext,
  deriveHudLimits,
  formatPercentPt,
  formatSpanPt,
  formatTokensPt,
  hudToneBadgeClass,
  hudToneBgClass,
  hudToneTextClass,
  paceLabelPt,
  selectPrimaryHudLimits,
  shortModelLabel,
  type HudLimitItem,
} from "./ChatSessionHud.logic";
import { HudErrorBoundary } from "./HudErrorBoundary";
import {
  toggleHudCollapsed,
  toggleHudMode,
  toggleHudPosition,
  useHudPreferences,
  type HudPosition,
} from "./hudPreferencesStore";
import { HudProgressRing } from "./HudProgressRing";
import { HudTodayUsageSection } from "./HudTodayUsageSection";

export interface ChatSessionHudProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly liveTokenUsage: OrchestrationV2ProviderTurnTokenUsage | null;
  readonly isWorking?: boolean;
  readonly position: HudPosition;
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

function LimitPopoverRow({
  limit,
  now,
  mode,
  timestampFormat,
}: {
  readonly limit: HudLimitItem;
  readonly now: number;
  readonly mode: "used" | "remaining";
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const m = useMessages();
  const resetTimestamp =
    !limit.isReset && limit.resetsAt
      ? formatUpcomingTimestamp(limit.resetsAt, timestampFormat, now, undefined, m)
      : null;

  const statusLine = limit.isReset
    ? gt`Janela zerada, atualiza na próxima resposta`
    : limit.resetInMs !== null
      ? limit.isPool && limit.memberCount > 1 && limit.restoresPercent !== null
        ? resetTimestamp
          ? gt`+${{ percent: limit.restoresPercent }}% em ${{ span: formatSpanPt(limit.resetInMs) }} · ${{ resetTimestamp }}`
          : gt`+${{ percent: limit.restoresPercent }}% em ${{ span: formatSpanPt(limit.resetInMs) }}`
        : resetTimestamp
          ? gt`Zera em ${{ span: formatSpanPt(limit.resetInMs) }} · ${{ resetTimestamp }}`
          : gt`Zera em ${{ span: formatSpanPt(limit.resetInMs) }}`
      : mode === "used"
        ? gt`${{ pct: formatPercentPt(limit.usedPercent) }} usado`
        : gt`${{ pct: formatPercentPt(limit.remainingPercent) }} livre`;

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/55 bg-background/55 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{limit.fullLabel}</span>
          {limit.memberCount > 1 ? (
            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
              <T>
                <Var>{limit.memberCount}</Var> contas
              </T>
            </span>
          ) : null}
          {limit.overageAllowed ? (
            <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
              <T>extra</T>
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {limit.pace && !limit.isReset ? (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-3xs font-medium",
                limit.pace === "ahead"
                  ? "bg-warning-surface text-warning-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {limit.pace === "ahead" ? <TrendingUpIcon className="size-2.5" aria-hidden /> : null}
              {paceLabelPt(limit.pace)}
            </span>
          ) : null}
          <span className={cn("text-xs font-semibold tabular-nums", hudToneTextClass(limit.tone))}>
            {formatPercentPt(limit.displayPercent)}
          </span>
        </div>
      </div>

      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/10">
        {limit.displayPercent > 0 ? (
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-150 ease-out motion-reduce:transition-none",
              hudToneBgClass(limit.tone),
            )}
            style={{ width: `${Math.max(0, Math.min(100, limit.displayPercent))}%` }}
          />
        ) : null}
        {limit.paceTickPercent !== null ? (
          <span
            aria-hidden
            className="absolute -inset-y-px w-0.5 -translate-x-1/2 rounded-full bg-foreground/80"
            style={{ left: `clamp(1px, ${limit.paceTickPercent}%, calc(100% - 1px))` }}
          />
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
        <span className="tabular-nums">{statusLine}</span>
        {limit.paceRemainingPercent !== null && !limit.isReset ? (
          <span className="tabular-nums">
            <T>
              <Var>{limit.paceRemainingPercent}</Var>% da janela restante
            </T>
          </span>
        ) : null}
      </div>

      {limit.estimatedExhaustionMs !== null ? (
        <p className="text-2xs font-medium text-warning-foreground tabular-nums">
          <T>
            No ritmo atual, chegaria a 100% em ~
            <Var>{formatSpanPt(limit.estimatedExhaustionMs)}</Var> (antes de zerar).
          </T>
        </p>
      ) : null}

      {limit.members.length > 1 ? (
        <div className="mt-0.5 flex flex-col gap-1 border-t border-border/45 pt-1.5">
          {limit.members.map((member) => (
            <div
              key={member.key}
              className="flex items-center justify-between gap-2 text-2xs text-muted-foreground"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {member.email ? <AccountChip email={member.email} /> : null}
                <span className="truncate">{member.label}</span>
              </span>
              <span className="shrink-0 tabular-nums text-foreground/85">
                {member.isReset
                  ? gt`zerou`
                  : mode === "used"
                    ? gt`${{ pct: formatPercentPt(member.displayPercent) }} usado`
                    : gt`${{ pct: formatPercentPt(member.displayPercent) }} livre`}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {limit.sourceLabels.length > 0 && limit.members.length <= 1 ? (
        <p className="text-3xs text-muted-foreground">
          <T>
            Fonte: <Var>{limit.sourceLabels.join(", ")}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}

function ChatSessionHudInner({
  environmentId,
  cwd,
  providerInstanceId,
  model,
  sources,
  contextWindow,
  liveTokenUsage,
  isWorking = false,
  position,
}: ChatSessionHudProps) {
  const gt = useGT();
  const m = useMessages();
  const prefs = useHudPreferences();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const resetCredit = useResetCredit(environmentId);
  const nowMinute = useNowMinute();
  const parsedMinute = Date.parse(`${nowMinute}:00Z`);
  const minuteMs = Number.isFinite(parsedMinute) ? parsedMinute : 0;

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [accessDialogOpen, setAccessDialogOpen] = useState(false);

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

  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  const instanceLimits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const notice = instanceLimits ? limitsNotice(instanceLimits, m) : null;
  const needsUsageAccess = Boolean(instanceLimits?.needsUsageAccess && providerInstanceId !== null);

  const allLimits = deriveHudLimits({
    resolved,
    quotas,
    provider,
    now,
    mode: prefs.mode,
  });
  const primaryLimits = selectPrimaryHudLimits(
    allLimits,
    provider?.driver ?? null,
    model,
    2,
    provider,
  );

  const providerLabel =
    provider?.displayName?.trim() ||
    (provider ? (providerClients.get(provider.driver)?.label ?? provider.driver) : null);
  const modelLabel = shortModelLabel(model);
  const modeLabel = prefs.mode === "used" ? gt`% usado` : gt`% livre`;
  const isComposer = position === "composer";

  const allTones = [context?.tone, ...primaryLimits.map((item) => item.tone)];
  const worstTone = allTones.includes("error")
    ? "error"
    : allTones.includes("warning")
      ? "warning"
      : "ok";

  const barContainerClass = isComposer
    ? "mb-1.5 rounded-xl border border-border/70 bg-card/90 px-2 py-1 shadow-xs"
    : "h-9 shrink-0 border-b border-border/60 bg-background/90 px-3 sm:px-5";

  if (prefs.collapsed) {
    return (
      <div
        data-custom-session-hud="collapsed"
        className={cn(
          "flex items-center justify-end gap-2",
          isComposer
            ? "mb-1"
            : "h-7 shrink-0 border-b border-border/45 bg-background/80 px-3 sm:px-5",
        )}
      >
        <button
          type="button"
          onClick={toggleHudCollapsed}
          aria-label={gt`Expandir barra de uso e contexto`}
          className="inline-flex h-5 cursor-pointer items-center gap-1.5 rounded-full border border-border/65 bg-card/80 px-2 text-2xs font-medium text-muted-foreground outline-none transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              worstTone === "ok" && !context && primaryLimits.length === 0
                ? "bg-muted-foreground/60"
                : hudToneBgClass(worstTone),
            )}
          />
          <span>
            <T>HUD</T>
          </span>
          {context?.displayPercent !== null && context?.displayPercent !== undefined ? (
            <span className="tabular-nums text-foreground/85">
              {formatPercentPt(context.displayPercent)}
            </span>
          ) : null}
          <ChevronDownIcon className="size-3" aria-hidden />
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
      data-custom-session-hud={position}
      className={cn("@container flex items-center justify-between gap-2", barContainerClass)}
    >
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={gt`Abrir detalhes de contexto e limites de uso`}
              className="group/hud flex min-w-0 flex-1 cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-1.5 py-1 text-left text-xs outline-none transition-colors hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-foreground/[0.05] dark:hover:bg-white/[0.06] dark:data-popup-open:bg-white/[0.08]"
            />
          }
        >
          {provider ? (
            <span className="flex shrink-0 items-center gap-1.5">
              <ProviderInstanceIcon
                driverKind={provider.driver}
                displayName={providerLabel ?? provider.driver}
                accentColor={provider.accentColor}
                iconClassName="size-3.5"
              />
              {modelLabel ? (
                <span className="hidden max-w-28 truncate text-2xs font-medium text-muted-foreground @2xl:inline">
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

          {context ? (
            <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <HudProgressRing
                percent={context.displayPercent}
                tone={context.tone}
                size={14}
                tickPercent={context.compactTickPercent}
              />
              <span className="text-muted-foreground">
                <T>Contexto</T>
              </span>
              <span className={cn("font-semibold tabular-nums", hudToneTextClass(context.tone))}>
                {context.displayPercent !== null
                  ? formatPercentPt(context.displayPercent)
                  : formatTokensPt(context.usedTokens)}
              </span>
              {context.maxTokens !== null ? (
                <span className="hidden text-2xs tabular-nums text-muted-foreground @lg:inline">
                  {formatTokensPt(context.usedTokens)}/{formatTokensPt(context.maxTokens)}
                </span>
              ) : null}
              {context.cacheState === "warm" && context.cacheHitPercent !== null ? (
                <span className="hidden items-center gap-0.5 rounded-full bg-success/12 px-1.5 py-0.5 text-3xs font-medium tabular-nums text-success-foreground @3xl:inline-flex">
                  <FlameIcon className="size-2.5" aria-hidden />
                  <T>
                    cache <Var>{formatPercentPt(context.cacheHitPercent)}</Var>
                  </T>
                </span>
              ) : null}
            </span>
          ) : (
            <span className="truncate text-2xs text-muted-foreground">
              <T>Contexto disponível após a 1ª resposta</T>
            </span>
          )}

          {primaryLimits.length > 0 ? (
            <>
              {primaryLimits.map((limit) => {
                const tailText = limit.isReset
                  ? gt`zerou`
                  : limit.estimatedExhaustionMs !== null
                    ? gt`acaba em ~${{ span: formatSpanPt(limit.estimatedExhaustionMs) }}`
                    : limit.resetInMs !== null
                      ? gt`zera em ${{ span: formatSpanPt(limit.resetInMs) }}`
                      : null;
                const warn = !limit.isReset && limit.estimatedExhaustionMs !== null;
                return (
                  <span
                    key={limit.key}
                    className="flex shrink-0 items-center gap-2 whitespace-nowrap"
                  >
                    <span aria-hidden className="h-3.5 w-px bg-border/70" />
                    <span className="flex items-center gap-1.5">
                      <HudProgressRing
                        percent={limit.displayPercent}
                        tone={limit.tone}
                        size={14}
                        tickPercent={limit.paceTickPercent}
                      />
                      <span className="text-muted-foreground">{limit.shortLabel}</span>
                      <span
                        className={cn("font-semibold tabular-nums", hudToneTextClass(limit.tone))}
                      >
                        {formatPercentPt(limit.displayPercent)}
                      </span>
                      {tailText ? (
                        <span
                          className={cn(
                            "hidden items-center gap-0.5 text-2xs tabular-nums @xl:inline-flex",
                            warn ? "font-medium text-warning-foreground" : "text-muted-foreground",
                          )}
                        >
                          {warn ? <TrendingUpIcon className="size-3" aria-hidden /> : null}
                          {tailText}
                        </span>
                      ) : null}
                    </span>
                  </span>
                );
              })}
            </>
          ) : null}
        </PopoverTrigger>

        <PopoverPopup
          side={isComposer ? "top" : "bottom"}
          align="start"
          sideOffset={6}
          padding="compact"
          className="w-[min(24rem,calc(100vw-2rem))]"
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
                    {providerLabel ?? gt`Sessão atual`}
                  </span>
                  {modelLabel ? (
                    <span className="truncate text-2xs text-muted-foreground">{modelLabel}</span>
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
                  <TooltipPopup side="bottom">
                    <T>Alternar entre percentual usado e livre</T>
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={
                          position === "top"
                            ? gt`Mover HUD para cima do composer`
                            : gt`Mover HUD para o topo`
                        }
                        onClick={toggleHudPosition}
                      />
                    }
                  >
                    {position === "top" ? (
                      <PanelBottomIcon className="size-3" aria-hidden />
                    ) : (
                      <PanelTopIcon className="size-3" aria-hidden />
                    )}
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">
                    {position === "top" ? gt`Mover para cima do composer` : gt`Fixar no topo`}
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={gt`Recolher HUD`}
                        onClick={() => {
                          setPopoverOpen(false);
                          toggleHudCollapsed();
                        }}
                      />
                    }
                  >
                    <ChevronUpIcon className="size-3" aria-hidden />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">
                    <T>Recolher HUD</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  <T>Contexto</T>
                </span>
                {context ? (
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
                ) : null}
              </div>

              {context ? (
                <div className="flex flex-col gap-2 rounded-lg border border-border/55 bg-background/55 px-2.5 py-2">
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
                          <div
                            className="h-full bg-info/80"
                            style={{ width: `${uncachedShare}%` }}
                          />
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
                          Entrada: <Var>{formatTokensPt(context.uncachedInputTokens)}</Var>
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
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  <T>Limites do plano</T>
                </span>
                {allLimits.length > 0 ? (
                  <span className="text-3xs text-muted-foreground">
                    {prefs.mode === "used" ? gt`Mostrando % usado` : gt`Mostrando % livre`}
                  </span>
                ) : null}
              </div>

              {needsUsageAccess && providerInstanceId !== null && provider ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/55 bg-background/55 px-2.5 py-2">
                  <span className="text-xs text-muted-foreground">
                    <T>Permita a leitura para ver os limites deste agente.</T>
                  </span>
                  {canManageProviders ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setPopoverOpen(false);
                        setAccessDialogOpen(true);
                      }}
                    >
                      <T>Liberar</T>
                    </Button>
                  ) : null}
                </div>
              ) : allLimits.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {allLimits.map((limit) => (
                    <LimitPopoverRow
                      key={limit.key}
                      limit={limit}
                      now={now}
                      mode={prefs.mode}
                      timestampFormat={timestampFormat}
                    />
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-border/50 bg-background/45 px-2.5 py-2 text-xs text-muted-foreground">
                  {notice ?? gt`Sem limites reportados para este provider.`}
                </p>
              )}

              {instanceLimits?.resetCredits &&
              providerInstanceId !== null &&
              (instanceLimits.resetCredits.availableCount > 0 || resetCredit.status !== null) ? (
                <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {resetCreditChoices(
                    instanceLimits.resetCredits,
                    { instanceId: providerInstanceId },
                    now,
                    false,
                    m,
                  ).map((choice) => (
                    <div key={choice.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="tabular-nums">{choice.summary}</span>
                      {choice.availableCount > 0 ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={resetCredit.busyKey !== null || !resetCredit.canManageProviders}
                          onClick={() => {
                            setPopoverOpen(false);
                            resetCredit.confirm(choice);
                          }}
                        >
                          {resetCredit.busyKey === choice.key ? gt`Usando…` : choice.actionLabel}
                        </Button>
                      ) : null}
                    </div>
                  ))}
                  {resetCredit.status ? (
                    <span className="text-foreground">{resetCredit.status}</span>
                  ) : null}
                </div>
              ) : null}
            </section>

            <div className="border-t border-border/55 pt-2.5">
              <HudErrorBoundary
                label={gt`Uso de hoje indisponível`}
                className="rounded-md border border-border/55"
              >
                <HudTodayUsageSection onNavigate={() => setPopoverOpen(false)} />
              </HudErrorBoundary>
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      <div className="flex shrink-0 items-center gap-1">
        {needsUsageAccess && providerInstanceId !== null && provider && canManageProviders ? (
          <Button size="micro" variant="outline" onClick={() => setAccessDialogOpen(true)}>
            <ShieldCheckIcon className="size-3" aria-hidden />
            <T>Liberar limites</T>
          </Button>
        ) : null}

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-pressed={prefs.mode === "remaining"}
                aria-label={gt`Modo atual: ${{ mode: modeLabel }}. Clique para alternar`}
                onClick={toggleHudMode}
                className="inline-flex h-6 cursor-pointer items-center rounded-md border border-border/60 bg-background/70 px-1.5 text-2xs font-medium tabular-nums text-muted-foreground outline-none transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            {modeLabel}
          </TooltipTrigger>
          <TooltipPopup side={isComposer ? "top" : "bottom"}>
            <T>Alternar entre % usado e % livre</T>
          </TooltipPopup>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Recolher HUD`}
                onClick={toggleHudCollapsed}
              />
            }
          >
            <ChevronUpIcon className="size-3.5" aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side={isComposer ? "top" : "bottom"}>
            <T>Recolher barra</T>
          </TooltipPopup>
        </Tooltip>
      </div>

      {accessDialogOpen && providerInstanceId !== null && provider ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId: providerInstanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setAccessDialogOpen}
        />
      ) : null}
      <ResetCreditDialog
        open={resetCredit.confirming}
        onOpenChange={resetCredit.setConfirming}
        choice={resetCredit.choice}
        onConfirm={() => void resetCredit.redeem()}
        disabled={!resetCredit.canManageProviders}
      />
    </div>
  );
}

export function ChatSessionHud(props: ChatSessionHudProps) {
  return (
    <HudErrorBoundary>
      <ChatSessionHudInner {...props} />
    </HudErrorBoundary>
  );
}
