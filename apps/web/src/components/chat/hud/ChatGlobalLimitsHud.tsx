import { useAtomValue } from "@effect/atom-react";
import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import type { UsageAccessPrompt } from "@t3tools/client-runtime/state/usage-access";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { limitsNotice, resetCreditChoices } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, ShieldCheckIcon, TrendingUpIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { usePrimarySettings } from "../../../hooks/useSettings";
import { cn } from "../../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { formatUpcomingTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { UsageAccessDialog } from "../../usage/UsageAccessDialog";
import { ResetCreditDialog, useResetCredit } from "../../usage/UsageLimits";
import { AccountChip } from "../../usage/UsageLimitsPooled";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import {
  deriveAllProviderHudGroups,
  formatPercentPt,
  formatSpanPt,
  hudToneBgClass,
  hudToneTextClass,
  paceLabelPt,
  type HudLimitItem,
  type HudProviderGroup,
} from "./ChatSessionHud.logic";
import { HudErrorBoundary } from "./HudErrorBoundary";
import { toggleHudMode, toggleLimitsCollapsed, useHudPreferences } from "./hudPreferencesStore";
import { HudProgressRing } from "./HudProgressRing";
import { HudTodayUsageSection } from "./HudTodayUsageSection";

export interface ChatGlobalLimitsHudProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly activeProviderInstanceId: ProviderInstanceId | null;
  readonly activeModel: string | null;
  readonly sources: UsageLimitSourceSnapshots;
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

function toAccessPrompt(environmentId: EnvironmentId, group: HudProviderGroup): UsageAccessPrompt {
  return {
    environmentId,
    environmentLabel: "",
    instanceId: group.instanceId,
    driver: group.driver,
  };
}

function ChatGlobalLimitsHudInner({
  environmentId,
  cwd,
  activeProviderInstanceId,
  activeModel,
  sources,
}: ChatGlobalLimitsHudProps) {
  const gt = useGT();
  const m = useMessages();
  const prefs = useHudPreferences();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const resetCredit = useResetCredit(environmentId);
  const nowMinute = useNowMinute();
  const parsedMinute = Date.parse(`${nowMinute}:00Z`);
  const now = Number.isFinite(parsedMinute) ? parsedMinute : 0;

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [accessPrompts, setAccessPrompts] = useState<readonly UsageAccessPrompt[] | null>(null);

  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );

  const { barGroups, unavailableGroups } = deriveAllProviderHudGroups({
    providers,
    activeProviderInstanceId,
    activeModel,
    sources,
    now,
    mode: prefs.mode,
    resolveNotice: (limits) => limitsNotice(limits, m),
  });

  const pendingAccessGroups = barGroups.filter((group) => group.needsUsageAccess);
  const modeLabel = prefs.mode === "used" ? gt`% usado` : gt`% livre`;

  const allBarTones = barGroups.map((group) => group.worstTone);
  const worstTone = allBarTones.includes("error")
    ? "error"
    : allBarTones.includes("warning")
      ? "warning"
      : "ok";

  if (prefs.limitsCollapsed) {
    return (
      <div
        data-custom-limits-hud="collapsed"
        className="flex h-7 shrink-0 items-center justify-end gap-2 border-b border-border/45 bg-background/80 px-3 sm:px-5"
      >
        <button
          type="button"
          onClick={toggleLimitsCollapsed}
          aria-label={gt`Expandir barra de limites de uso`}
          className="inline-flex h-5 cursor-pointer items-center gap-1.5 rounded-full border border-border/65 bg-card/80 px-2 text-2xs font-medium text-muted-foreground outline-none transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              barGroups.length === 0 ? "bg-muted-foreground/60" : hudToneBgClass(worstTone),
            )}
          />
          <span>
            <T>Limites</T>
          </span>
          {barGroups.length > 0 ? (
            <span className="tabular-nums text-foreground/85">{barGroups.length}</span>
          ) : null}
          <ChevronDownIcon className="size-3" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div
      data-custom-limits-hud="expanded"
      className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/90 px-3 py-1 sm:px-5"
    >
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={gt`Abrir detalhes de limites de todos os providers`}
              className="group/limits flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 overflow-x-auto rounded-lg px-1 py-0.5 text-left text-xs outline-none transition-colors [scrollbar-width:none] hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-foreground/[0.04] dark:hover:bg-white/[0.04] dark:data-popup-open:bg-white/[0.06] [&::-webkit-scrollbar]:hidden"
            />
          }
        >
          {barGroups.length === 0 ? (
            <span className="truncate px-1 text-2xs text-muted-foreground">
              <T>Sem limites de plano reportados</T>
            </span>
          ) : (
            barGroups.map((group) => (
              <span
                key={group.instanceId}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-0.5 transition-colors",
                  group.isActiveThreadProvider
                    ? "border-border/85 bg-foreground/[0.05] dark:bg-white/[0.07]"
                    : "border-border/45 bg-card/55",
                )}
              >
                <span className="flex items-center gap-1">
                  <ProviderInstanceIcon
                    driverKind={group.driver}
                    displayName={group.label}
                    accentColor={group.accentColor}
                    iconClassName="size-3.5"
                  />
                  <span
                    className={cn(
                      "text-2xs font-medium",
                      group.isActiveThreadProvider ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {group.label}
                  </span>
                </span>

                {group.needsUsageAccess && group.primaryLimits.length === 0 ? (
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
                    <T>Liberar</T>
                  </span>
                ) : (
                  group.primaryLimits.map((limit, idx) => {
                    const tailText = limit.isReset
                      ? gt`zerou`
                      : limit.estimatedExhaustionMs !== null
                        ? `~${formatSpanPt(limit.estimatedExhaustionMs)}`
                        : limit.resetInMs !== null
                          ? formatSpanPt(limit.resetInMs)
                          : null;
                    const warn = !limit.isReset && limit.estimatedExhaustionMs !== null;
                    return (
                      <span key={limit.key} className="flex items-center gap-1.5">
                        {idx > 0 ? <span aria-hidden className="h-3 w-px bg-border/60" /> : null}
                        <HudProgressRing
                          percent={limit.displayPercent}
                          tone={limit.tone}
                          size={13}
                          tickPercent={limit.paceTickPercent}
                        />
                        <span className="text-2xs text-muted-foreground">{limit.shortLabel}</span>
                        <span
                          className={cn(
                            "text-2xs font-semibold tabular-nums",
                            hudToneTextClass(limit.tone),
                          )}
                        >
                          {formatPercentPt(limit.displayPercent)}
                        </span>
                        {tailText ? (
                          <span
                            className={cn(
                              "inline-flex items-center gap-0.5 text-3xs tabular-nums",
                              warn
                                ? "font-medium text-warning-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {warn ? <TrendingUpIcon className="size-2.5" aria-hidden /> : null}
                            {tailText}
                          </span>
                        ) : null}
                      </span>
                    );
                  })
                )}
              </span>
            ))
          )}
        </PopoverTrigger>

        <PopoverPopup
          side="bottom"
          align="start"
          sideOffset={6}
          padding="compact"
          className="w-[min(28rem,calc(100vw-2rem))]"
        >
          <div className="flex max-h-[min(34rem,calc(var(--available-height,80dvh)-2rem))] flex-col gap-3 overflow-y-auto pr-0.5">
            <div className="flex items-center justify-between gap-2 border-b border-border/55 pb-2">
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-xs font-semibold text-foreground">
                  <T>Limites de todos os providers</T>
                </span>
                <span className="text-2xs text-muted-foreground">
                  {prefs.mode === "used" ? gt`Mostrando % usado` : gt`Mostrando % livre`}
                </span>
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
                        aria-label={gt`Recolher barra de limites`}
                        onClick={() => {
                          setPopoverOpen(false);
                          toggleLimitsCollapsed();
                        }}
                      />
                    }
                  >
                    <ChevronUpIcon className="size-3" aria-hidden />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">
                    <T>Recolher barra</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>

            {barGroups.length === 0 ? (
              <p className="rounded-lg border border-border/50 bg-background/45 px-2.5 py-2 text-xs text-muted-foreground">
                <T>Nenhum provider conectado reportou limites de assinatura ainda.</T>
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                {barGroups.map((group) => (
                  <section key={group.instanceId} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ProviderInstanceIcon
                          driverKind={group.driver}
                          displayName={group.label}
                          accentColor={group.accentColor}
                          iconClassName="size-4"
                        />
                        <span className="truncate text-xs font-medium text-foreground">
                          {group.label}
                        </span>
                        {group.isActiveThreadProvider ? (
                          <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-3xs font-medium text-accent-foreground">
                            <T>Nesta conversa</T>
                          </span>
                        ) : null}
                      </span>
                      {group.needsUsageAccess && canManageProviders ? (
                        <Button
                          size="micro"
                          variant="outline"
                          onClick={() => {
                            setPopoverOpen(false);
                            setAccessPrompts([toAccessPrompt(environmentId, group)]);
                          }}
                        >
                          <T>Liberar</T>
                        </Button>
                      ) : null}
                    </div>

                    {group.needsUsageAccess && group.allLimits.length === 0 ? (
                      <p className="rounded-lg border border-border/50 bg-background/45 px-2.5 py-2 text-xs text-muted-foreground">
                        <T>Permita a leitura para acompanhar os limites deste provider.</T>
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {group.allLimits.map((limit) => (
                          <LimitPopoverRow
                            key={limit.key}
                            limit={limit}
                            now={now}
                            mode={prefs.mode}
                            timestampFormat={timestampFormat}
                          />
                        ))}
                      </div>
                    )}

                    {group.resetCredits ? (
                      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {resetCreditChoices(
                          group.resetCredits,
                          { instanceId: group.instanceId },
                          now,
                          false,
                          m,
                        ).map((choice) => (
                          <div
                            key={choice.key}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/45 bg-background/40 px-2 py-1"
                          >
                            <span className="text-2xs tabular-nums">{choice.summary}</span>
                            {choice.availableCount > 0 ? (
                              <Button
                                size="micro"
                                variant="outline"
                                disabled={
                                  resetCredit.busyKey !== null || !resetCredit.canManageProviders
                                }
                                onClick={() => {
                                  setPopoverOpen(false);
                                  resetCredit.confirm(choice);
                                }}
                              >
                                {resetCredit.busyKey === choice.key
                                  ? gt`Usando…`
                                  : choice.actionLabel}
                              </Button>
                            ) : null}
                          </div>
                        ))}
                        {resetCredit.status ? (
                          <span className="text-2xs text-foreground">{resetCredit.status}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                ))}
              </div>
            )}

            {unavailableGroups.length > 0 ? (
              <div className="flex flex-col gap-1 border-t border-border/50 pt-2">
                <span className="text-3xs font-medium text-muted-foreground">
                  <T>Sem leitura de limites</T>
                </span>
                {unavailableGroups.map((group) => (
                  <div
                    key={group.instanceId}
                    className="flex items-center justify-between gap-2 text-2xs text-muted-foreground"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ProviderInstanceIcon
                        driverKind={group.driver}
                        displayName={group.label}
                        accentColor={group.accentColor}
                        iconClassName="size-3.5"
                      />
                      <span className="truncate">{group.label}</span>
                    </span>
                    <span className="truncate text-3xs">
                      {group.notice ?? gt`Sem assinatura reportada`}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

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
        {pendingAccessGroups.length > 0 && canManageProviders ? (
          <Button
            size="micro"
            variant="outline"
            onClick={() =>
              setAccessPrompts(
                pendingAccessGroups.map((group) => toAccessPrompt(environmentId, group)),
              )
            }
          >
            <ShieldCheckIcon className="size-3" aria-hidden />
            <T>Liberar</T>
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
          <TooltipPopup side="bottom">
            <T>Alternar entre % usado e % livre</T>
          </TooltipPopup>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Recolher barra de limites`}
                onClick={toggleLimitsCollapsed}
              />
            }
          >
            <ChevronUpIcon className="size-3.5" aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="bottom">
            <T>Recolher barra de limites</T>
          </TooltipPopup>
        </Tooltip>
      </div>

      {accessPrompts !== null && accessPrompts.length > 0 ? (
        <UsageAccessDialog
          prompts={accessPrompts}
          onOpenChange={(open) => {
            if (!open) setAccessPrompts(null);
          }}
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

export function ChatGlobalLimitsHud(props: ChatGlobalLimitsHudProps) {
  const gt = useGT();
  return (
    <HudErrorBoundary label={gt`Barra de limites pausada por erro`}>
      <ChatGlobalLimitsHudInner {...props} />
    </HudErrorBoundary>
  );
}
