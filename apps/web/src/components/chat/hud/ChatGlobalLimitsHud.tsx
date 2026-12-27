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
import { Fragment, useRef, useState } from "react";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { usePrimarySettings } from "../../../hooks/useSettings";
import { cn } from "../../../lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { formatUpcomingTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup } from "../../ui/popover";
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
import { HudTodayUsageSection } from "./HudTodayUsageSection";

export interface ChatGlobalLimitsHudProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly activeProviderInstanceId: ProviderInstanceId | null;
  readonly activeModel: string | null;
  readonly sources: UsageLimitSourceSnapshots;
}

function sectionHasTail(limits: readonly HudLimitItem[]): boolean {
  return limits.some(
    (limit) => limit.isReset || limit.estimatedExhaustionMs !== null || limit.resetInMs !== null,
  );
}

function CardWindowRow({
  limit,
  showTail,
}: {
  readonly limit: HudLimitItem;
  readonly showTail: boolean;
}) {
  const gt = useGT();
  const tailText = limit.isReset
    ? gt`zerou`
    : limit.estimatedExhaustionMs !== null
      ? `~${formatSpanPt(limit.estimatedExhaustionMs)}`
      : limit.resetInMs !== null
        ? formatSpanPt(limit.resetInMs)
        : "";
  const warn = !limit.isReset && limit.estimatedExhaustionMs !== null;

  return (
    <div
      className={cn(
        "grid items-center gap-x-1.5 leading-4",
        showTail
          ? "grid-cols-[minmax(1.25rem,auto)_2.2rem_2.75rem_minmax(2.4rem,auto)]"
          : "grid-cols-[minmax(1.25rem,auto)_2.2rem_2.75rem]",
      )}
    >
      <span className="truncate text-2xs font-medium text-muted-foreground">
        {limit.shortLabel}
      </span>
      <span
        className={cn(
          "text-right text-2xs font-semibold tabular-nums",
          hudToneTextClass(limit.tone),
        )}
      >
        {formatPercentPt(limit.displayPercent)}
      </span>
      <span className="relative h-1.5 w-11 overflow-hidden rounded-full bg-foreground/12">
        {limit.displayPercent > 0 ? (
          <span
            className={cn(
              "block h-full rounded-full transition-[width] duration-150 ease-out motion-reduce:transition-none",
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
      </span>
      {showTail ? (
        <span
          className={cn(
            "inline-flex items-center justify-end gap-0.5 whitespace-nowrap text-right text-3xs tabular-nums",
            warn ? "font-medium text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {warn ? <TrendingUpIcon className="size-2.5 shrink-0" aria-hidden /> : null}
          {tailText}
        </span>
      ) : null}
    </div>
  );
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

  const deckRef = useRef<HTMLDivElement | null>(null);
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
      className="shrink-0 border-b border-border/60 bg-background/95 px-3 py-1 sm:px-5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div ref={deckRef} className="flex min-w-0 flex-wrap items-stretch gap-2">
          {barGroups.length === 0 ? (
            <button
              type="button"
              onClick={() => setPopoverOpen((open) => !open)}
              className="flex cursor-pointer items-center rounded-lg border border-border/60 bg-card/55 px-2.5 py-1 text-xs text-muted-foreground outline-none transition-colors hover:border-border hover:bg-card focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <T>Sem limites de plano reportados</T>
            </button>
          ) : (
            barGroups.map((group) => {
              const singleLimits = group.sections[0]?.limits ?? group.primaryLimits;
              const singleHasTail = sectionHasTail(singleLimits);
              return (
                <button
                  key={group.instanceId}
                  type="button"
                  aria-expanded={popoverOpen}
                  aria-label={gt`Abrir detalhes de limites de ${{ provider: group.label }}`}
                  onClick={() => setPopoverOpen((open) => !open)}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    group.worstTone === "error"
                      ? "border-error/45 bg-error-surface/35 hover:border-error/65 hover:bg-error-surface/50"
                      : group.isActiveThreadProvider
                        ? "border-foreground/22 bg-card hover:border-foreground/35"
                        : "border-border/65 bg-card/60 hover:border-border hover:bg-card",
                  )}
                >
                  <span className="flex shrink-0 flex-col justify-center gap-0.5 border-r border-border/50 pr-2.5">
                    <span className="flex items-center gap-1.5">
                      <ProviderInstanceIcon
                        driverKind={group.driver}
                        displayName={group.label}
                        accentColor={group.accentColor}
                        iconClassName="size-3.5"
                      />
                      <span className="truncate text-2xs font-semibold leading-4 text-foreground">
                        {group.label}
                      </span>
                    </span>
                    {group.isActiveThreadProvider ? (
                      <span className="inline-flex items-center gap-1 text-3xs font-medium leading-3.5 text-foreground/75">
                        <span aria-hidden className="size-1.5 rounded-full bg-info" />
                        <T>ativo</T>
                      </span>
                    ) : group.worstTone === "error" ? (
                      <span className="text-3xs font-medium leading-3.5 text-error-foreground">
                        <T>limite</T>
                      </span>
                    ) : null}
                  </span>

                  {group.needsUsageAccess && group.allLimits.length === 0 ? (
                    <span className="text-2xs text-muted-foreground">
                      <T>Liberar limites</T>
                    </span>
                  ) : group.sections.length > 1 ? (
                    <span className="flex items-center gap-2.5">
                      {group.sections.map((section, idx) => {
                        const hasTail = sectionHasTail(section.limits);
                        return (
                          <Fragment key={section.key}>
                            {idx > 0 ? (
                              <span aria-hidden className="h-7 w-px shrink-0 bg-border/55" />
                            ) : null}
                            <span className="flex items-center gap-1.5">
                              {section.title ? (
                                <span
                                  className={cn(
                                    "shrink-0 text-3xs font-medium leading-3.5",
                                    section.isActiveFamily
                                      ? "text-foreground"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {section.title}
                                </span>
                              ) : null}
                              <span className="flex flex-col gap-0.5">
                                {section.limits.map((limit) => (
                                  <CardWindowRow key={limit.key} limit={limit} showTail={hasTail} />
                                ))}
                              </span>
                            </span>
                          </Fragment>
                        );
                      })}
                    </span>
                  ) : (
                    <span className="flex flex-col gap-0.5">
                      {singleLimits.map((limit) => (
                        <CardWindowRow key={limit.key} limit={limit} showTail={singleHasTail} />
                      ))}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex shrink-0 flex-col justify-center gap-0.5 pl-1">
          <div className="flex items-center gap-1">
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
                    className="inline-flex h-5 cursor-pointer items-center rounded-md border border-border/65 bg-card/80 px-1.5 text-3xs font-medium tabular-nums text-muted-foreground outline-none transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              >
                {modeLabel}
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                <T>Alternar entre % usado e % livre</T>
              </TooltipPopup>
            </Tooltip>
          </div>

          <button
            type="button"
            onClick={toggleLimitsCollapsed}
            aria-label={gt`Recolher barra de limites`}
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-md px-1 text-3xs font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronUpIcon className="size-3" aria-hidden />
            <T>Ocultar</T>
          </button>
        </div>
      </div>

      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverPopup
          anchor={deckRef}
          side="bottom"
          align="start"
          sideOffset={8}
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
