import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-react";
import {
  type LimitPace,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";

import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  type ThreadDetailsLimits,
} from "../ThreadDetailsUsage.logic";
import type { HudDisplayMode } from "./hudPreferencesStore";

export type HudTone = "ok" | "warning" | "error";

export interface HudContextMetrics {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercent: number | null;
  readonly remainingPercent: number | null;
  readonly displayPercent: number | null;
  readonly compactAt: number | null;
  readonly compactTickPercent: number | null;
  readonly tokensUntilCompact: number | null;
  readonly isPastCompact: boolean;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly uncachedInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheHitPercent: number | null;
  readonly cacheExpiresInMs: number | null;
  readonly cacheState: "warm" | "cold" | null;
  readonly tone: HudTone;
}

export interface HudHttpQuotaInput {
  readonly key: string;
  readonly accountLabel: string;
  readonly window: Pick<
    ServerProviderUsageWindow,
    "id" | "kind" | "label" | "usedPercent" | "resetsAt"
  >;
}

export interface HudLimitMemberInfo {
  readonly key: string;
  readonly label: string;
  readonly email: string | null;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly displayPercent: number;
  readonly resetsAt: string | null;
  readonly resetInMs: number | null;
  readonly isReset: boolean;
}

export interface HudLimitItem {
  readonly key: string;
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly accountLabel: string | null;
  readonly sourceLabels: readonly string[];
  readonly isPool: boolean;
  readonly memberCount: number;
  readonly members: readonly HudLimitMemberInfo[];
  readonly restoresPercent: number | null;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly displayPercent: number;
  readonly resetsAt: string | null;
  readonly resetInMs: number | null;
  readonly isReset: boolean;
  readonly pace: LimitPace | null;
  readonly paceRemainingPercent: number | null;
  readonly paceTickPercent: number | null;
  readonly isAheadWarning: boolean;
  readonly estimatedExhaustionMs: number | null;
  readonly overageAllowed: boolean;
  readonly tone: HudTone;
}

const MINUTE_MS = 60_000;

export function clampPercent(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

export function safeNonNegInt(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function parseFiniteTimestamp(iso: string | null | undefined): number | null {
  if (typeof iso !== "string" || iso.trim().length === 0) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function toneFromRatio(ratioPercent: number | null): HudTone {
  if (ratioPercent === null) return "ok";
  if (ratioPercent >= 90) return "error";
  if (ratioPercent >= 75) return "warning";
  return "ok";
}

function resolveCacheState(input: {
  readonly snapshotUpdatedAt: string | null | undefined;
  readonly liveTokenUsage: OrchestrationV2ProviderTurnTokenUsage | null | undefined;
  readonly cachedInputTokens: number | null;
  readonly now: number;
}): { readonly cacheExpiresInMs: number | null; readonly cacheState: "warm" | "cold" | null } {
  if (input.cachedInputTokens === null || input.cachedInputTokens <= 0) {
    return { cacheExpiresInMs: null, cacheState: null };
  }
  const explicitExpiresMs = parseFiniteTimestamp(input.liveTokenUsage?.promptCacheExpiresAt);
  let expiresAtMs = explicitExpiresMs;
  if (expiresAtMs === null) {
    const ttlMs = safeNonNegInt(input.liveTokenUsage?.promptCacheTtlMs);
    const updatedMs =
      parseFiniteTimestamp(input.liveTokenUsage?.updatedAt) ??
      parseFiniteTimestamp(input.snapshotUpdatedAt);
    if (ttlMs !== null && ttlMs > 0 && updatedMs !== null) {
      expiresAtMs = updatedMs + ttlMs;
    }
  }
  if (expiresAtMs === null) {
    return { cacheExpiresInMs: null, cacheState: null };
  }
  const remaining = expiresAtMs - input.now;
  if (!Number.isFinite(remaining)) {
    return { cacheExpiresInMs: null, cacheState: null };
  }
  if (remaining > 0) {
    return { cacheExpiresInMs: remaining, cacheState: "warm" };
  }
  return { cacheExpiresInMs: 0, cacheState: "cold" };
}

export function deriveHudContext(
  snapshot: ContextWindowSnapshot | null | undefined,
  liveTokenUsage: OrchestrationV2ProviderTurnTokenUsage | null | undefined,
  now: number,
  mode: HudDisplayMode,
): HudContextMetrics | null {
  const usedTokens = safeNonNegInt(snapshot?.usedTokens);
  if (usedTokens === null) return null;

  const rawMax = safeNonNegInt(snapshot?.maxTokens);
  const maxTokens = rawMax !== null && rawMax > 0 ? rawMax : null;
  const rawCompactAt = safeNonNegInt(
    snapshot?.autoCompactThreshold ?? liveTokenUsage?.autoCompactThreshold,
  );
  const compactAt = rawCompactAt !== null && rawCompactAt > 0 ? rawCompactAt : null;

  const computedUsedPercent =
    maxTokens !== null
      ? clampPercent(snapshot?.usedPercentage ?? (usedTokens / maxTokens) * 100)
      : null;
  const computedRemainingPercent =
    computedUsedPercent !== null ? clampPercent(100 - computedUsedPercent) : null;
  const displayPercent =
    computedUsedPercent === null
      ? null
      : mode === "used"
        ? computedUsedPercent
        : computedRemainingPercent;

  const compactTickPercent =
    maxTokens !== null && compactAt !== null && compactAt < maxTokens
      ? mode === "used"
        ? clampPercent((compactAt / maxTokens) * 100)
        : clampPercent(100 - (compactAt / maxTokens) * 100)
      : null;

  const tokensUntilCompact = compactAt !== null ? Math.max(0, compactAt - usedTokens) : null;
  const isPastCompact = compactAt !== null && usedTokens >= compactAt;

  const inputTokens = safeNonNegInt(snapshot?.inputTokens ?? liveTokenUsage?.inputTokens);
  const rawCached = safeNonNegInt(snapshot?.cachedInputTokens ?? liveTokenUsage?.cachedInputTokens);
  const cachedInputTokens =
    rawCached !== null && inputTokens !== null ? Math.min(rawCached, inputTokens) : rawCached;
  const uncachedInputTokens =
    inputTokens !== null ? Math.max(0, inputTokens - (cachedInputTokens ?? 0)) : null;
  const outputTokens = safeNonNegInt(snapshot?.outputTokens ?? liveTokenUsage?.outputTokens);

  const cacheHitPercent =
    inputTokens !== null && inputTokens > 0 && cachedInputTokens !== null
      ? clampPercent((cachedInputTokens / inputTokens) * 100)
      : null;

  const { cacheExpiresInMs, cacheState } = resolveCacheState({
    snapshotUpdatedAt: snapshot?.updatedAt,
    liveTokenUsage,
    cachedInputTokens,
    now,
  });

  const toneDenominator = compactAt ?? maxTokens;
  const toneRatio =
    toneDenominator !== null && toneDenominator > 0
      ? Math.max(0, (usedTokens / toneDenominator) * 100)
      : null;

  return {
    usedTokens,
    maxTokens,
    usedPercent: computedUsedPercent,
    remainingPercent: computedRemainingPercent,
    displayPercent,
    compactAt,
    compactTickPercent,
    tokensUntilCompact,
    isPastCompact,
    inputTokens,
    cachedInputTokens,
    uncachedInputTokens,
    outputTokens,
    cacheHitPercent,
    cacheExpiresInMs,
    cacheState,
    tone: toneFromRatio(toneRatio),
  };
}

function cleanWindowShortLabel(
  id: string,
  kind: ServerProviderUsageWindow["kind"],
  label: string,
  driver: ProviderDriverKind | null,
): string {
  if (id === "five_hour") return "5h";
  if (id === "seven_day") return "7d";
  if (id === "monthly_spend") return mSource(msg("Extra"));
  if (id === "totalPercentUsed") return mSource(msg("Total"));
  if (id === "autoPercentUsed") return "Cursor";
  if (id === "apiPercentUsed") return "3p";
  const trimmed = label.trim();
  if (driver === "claudeAgent" && id.startsWith("seven_day_")) {
    return trimmed.slice(0, 10) || "7d";
  }
  if (driver === "codex" || driver === "antigravity" || driver === "claudeAgent") {
    if (kind === "session") return "5h";
    if (kind === "weekly") return "7d";
    if (kind === "monthly") return mSource(msg("Mês"));
  }
  if (trimmed.length > 0 && trimmed.length <= 10) return trimmed;
  if (kind === "session") return "5h";
  if (kind === "weekly") return "7d";
  if (kind === "monthly") return mSource(msg("Mês"));
  return trimmed.slice(0, 10) || mSource(msg("Limite"));
}

function computeExhaustionEtaMs(input: {
  readonly isReset: boolean;
  readonly isAheadWarning: boolean;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly resetInMs: number | null;
  readonly paceRemainingPercent: number | null;
}): number | null {
  const { isReset, isAheadWarning, usedPercent, remainingPercent, resetInMs } = input;
  const paceLeft = input.paceRemainingPercent;
  if (
    isReset ||
    !isAheadWarning ||
    usedPercent < 60 ||
    resetInMs === null ||
    resetInMs <= 0 ||
    paceLeft === null ||
    paceLeft <= 0 ||
    paceLeft >= 95
  ) {
    return null;
  }
  const remainingFrac = paceLeft / 100;
  const elapsedFrac = 1 - remainingFrac;
  const totalWindowMs = resetInMs / remainingFrac;
  const elapsedMs = totalWindowMs * elapsedFrac;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  const burnRatePerMs = usedPercent / elapsedMs;
  if (!Number.isFinite(burnRatePerMs) || burnRatePerMs <= 0) return null;
  const etaMs = remainingPercent / burnRatePerMs;
  if (!Number.isFinite(etaMs) || etaMs <= 0 || etaMs >= resetInMs) return null;
  return etaMs;
}

function limitToneFromState(remaining: number, isAheadWarning: boolean): HudTone {
  if (remaining <= 10) return "error";
  if (remaining <= 25 || isAheadWarning) return "warning";
  return "ok";
}

function resolveResetState(
  resetsAt: string | undefined,
  now: number,
): {
  readonly resetsAt: string | null;
  readonly resetInMs: number | null;
  readonly isReset: boolean;
} {
  if (!resetsAt) {
    return { resetsAt: null, resetInMs: null, isReset: false };
  }
  const parsed = parseFiniteTimestamp(resetsAt);
  if (parsed === null) {
    return { resetsAt: null, resetInMs: null, isReset: false };
  }
  const diff = parsed - now;
  if (diff <= 0) {
    return { resetsAt, resetInMs: 0, isReset: true };
  }
  return { resetsAt, resetInMs: diff, isReset: false };
}

function buildInstanceItem(
  window: ServerProviderUsageWindow,
  driver: ProviderDriverKind | null,
  now: number,
  mode: HudDisplayMode,
): HudLimitItem {
  const reset = resolveResetState(window.resetsAt, now);
  const rawUsed = clampPercent(window.usedPercent) ?? 0;
  const used = reset.isReset ? 0 : rawUsed;
  const remaining = reset.isReset ? 100 : remainingPercent({ ...window, usedPercent: rawUsed });
  const display = usageLimitDisplayPercent(remaining, mode === "used");
  const pace = reset.isReset ? null : paceOf(window, now);
  const paceLeft = reset.isReset ? null : paceRemainingPercent(window, now);
  const paceTick = paceLeft === null ? null : usageLimitDisplayPercent(paceLeft, mode === "used");
  const isAheadWarning =
    !reset.isReset &&
    pace === "ahead" &&
    remaining > 0 &&
    paceLeft !== null &&
    remaining < paceLeft &&
    paceLeft < 100;
  const estimatedExhaustionMs = computeExhaustionEtaMs({
    isReset: reset.isReset,
    isAheadWarning,
    usedPercent: used,
    remainingPercent: remaining,
    resetInMs: reset.resetInMs,
    paceRemainingPercent: paceLeft,
  });

  return {
    key: `instance:${window.kind}:${window.id}`,
    id: window.id,
    kind: window.kind,
    shortLabel: cleanWindowShortLabel(window.id, window.kind, window.label, driver),
    fullLabel: window.label,
    accountLabel: null,
    sourceLabels: [],
    isPool: false,
    memberCount: 1,
    members: [],
    restoresPercent: null,
    usedPercent: used,
    remainingPercent: remaining,
    displayPercent: display,
    resetsAt: reset.resetsAt,
    resetInMs: reset.resetInMs,
    isReset: reset.isReset,
    pace,
    paceRemainingPercent: paceLeft,
    paceTickPercent: paceTick,
    isAheadWarning,
    estimatedExhaustionMs,
    overageAllowed: window.overageAllowed === true,
    tone: reset.isReset ? "ok" : limitToneFromState(remaining, isAheadWarning),
  };
}

function buildPoolItem(
  pool: LimitPoolWindow,
  fallbackDriver: ProviderDriverKind | null,
  now: number,
  mode: HudDisplayMode,
): HudLimitItem {
  const driver = pool.members[0]?.account.driver ?? fallbackDriver;
  const next = nextPoolReset(pool, now);
  const reset = resolveResetState(next?.member.window.resetsAt, now);

  const memberInfos: HudLimitMemberInfo[] = pool.members.map((member) => {
    const memberReset = resolveResetState(member.window.resetsAt, now);
    const rawMemberUsed = clampPercent(member.window.usedPercent) ?? 0;
    const memberUsed = memberReset.isReset ? 0 : rawMemberUsed;
    const memberLeft = memberReset.isReset ? 100 : (clampPercent(100 - rawMemberUsed) ?? 0);
    const email = member.account.email?.trim() || null;
    const label =
      member.account.displayName?.trim() || email || member.account.sourceLabel || "Conta";
    return {
      key: `${pool.id}:${member.account.key}`,
      label,
      email,
      usedPercent: memberUsed,
      remainingPercent: memberLeft,
      displayPercent: usageLimitDisplayPercent(Math.round(memberLeft), mode === "used"),
      resetsAt: memberReset.resetsAt,
      resetInMs: memberReset.resetInMs,
      isReset: memberReset.isReset,
    };
  });

  const weeklyMembers =
    pool.kind === "weekly" && pool.columns.length > 1
      ? pool.columns.filter((column) => column.window !== null)
      : null;
  let left = clampPercent(pool.remainingPercent) ?? 0;
  if (weeklyMembers && weeklyMembers.length > 0) {
    const usedSum = weeklyMembers.reduce(
      (sum, member) => sum + (clampPercent(member.window.usedPercent) ?? 0),
      0,
    );
    left = Math.round(100 - usedSum / weeklyMembers.length);
  }
  const allReset = memberInfos.length > 0 && memberInfos.every((member) => member.isReset);
  const finalLeft = allReset ? 100 : Math.round(clampPercent(left) ?? 0);
  const finalUsed = allReset ? 0 : Math.max(0, 100 - finalLeft);
  const display = usageLimitDisplayPercent(finalLeft, mode === "used");

  const pace = allReset ? null : pool.pace;
  const paceLeft = allReset ? null : pool.paceRemainingPercent;
  const untilResetPace = allReset
    ? null
    : next
      ? paceRemainingPercent(next.member.window, now)
      : paceLeft;
  const paceTick = paceLeft === null ? null : usageLimitDisplayPercent(paceLeft, mode === "used");
  const isAheadWarning =
    !allReset &&
    pace === "ahead" &&
    finalLeft > 0 &&
    untilResetPace !== null &&
    finalLeft < untilResetPace &&
    untilResetPace < 100;
  const estimatedExhaustionMs = computeExhaustionEtaMs({
    isReset: allReset,
    isAheadWarning,
    usedPercent: finalUsed,
    remainingPercent: finalLeft,
    resetInMs: reset.resetInMs,
    paceRemainingPercent: untilResetPace,
  });

  const from = poolSources(pool);
  const sourceLabels = [...from.hubs, ...(from.signedIn ? ["Contas conectadas"] : [])];

  return {
    key: `pool:${pool.kind}:${pool.id}`,
    id: pool.id,
    kind: pool.kind,
    shortLabel: cleanWindowShortLabel(pool.id, pool.kind, pool.label, driver),
    fullLabel: pool.label,
    accountLabel: null,
    sourceLabels,
    isPool: true,
    memberCount: Math.max(1, pool.columns.length),
    members: memberInfos,
    restoresPercent: next ? next.restoresPercent : null,
    usedPercent: finalUsed,
    remainingPercent: finalLeft,
    displayPercent: display,
    resetsAt: reset.resetsAt,
    resetInMs: reset.resetInMs,
    isReset: allReset,
    pace,
    paceRemainingPercent: paceLeft,
    paceTickPercent: paceTick,
    isAheadWarning,
    estimatedExhaustionMs,
    overageAllowed: false,
    tone: allReset ? "ok" : limitToneFromState(finalLeft, isAheadWarning),
  };
}

function buildHttpQuotaItem(
  quota: HudHttpQuotaInput,
  driver: ProviderDriverKind | null,
  now: number,
  mode: HudDisplayMode,
): HudLimitItem {
  const window: ServerProviderUsageWindow = {
    id: quota.window.id,
    kind: quota.window.kind,
    label: quota.window.label,
    usedPercent: quota.window.usedPercent,
    ...(quota.window.resetsAt !== undefined ? { resetsAt: quota.window.resetsAt } : {}),
  };
  const base = buildInstanceItem(window, driver, now, mode);
  return {
    ...base,
    key: `http:${quota.key}`,
    accountLabel: quota.accountLabel,
    sourceLabels: [quota.accountLabel],
  };
}

export function deriveHudLimits(input: {
  readonly resolved: ThreadDetailsLimits | null;
  readonly quotas: readonly HudHttpQuotaInput[];
  readonly provider: ServerProvider | null | undefined;
  readonly now: number;
  readonly mode: HudDisplayMode;
}): readonly HudLimitItem[] {
  const driver = input.provider?.driver ?? null;
  const items: HudLimitItem[] = [];

  if (input.resolved?.kind === "pool") {
    for (const poolWindow of input.resolved.windows) {
      items.push(buildPoolItem(poolWindow, driver, input.now, input.mode));
    }
  } else if (input.resolved?.kind === "instance" && !input.resolved.limits.needsUsageAccess) {
    for (const window of input.resolved.limits.windows) {
      if (!Number.isFinite(window.usedPercent)) continue;
      items.push(buildInstanceItem(window, driver, input.now, input.mode));
    }
  }

  for (const quota of input.quotas) {
    if (!Number.isFinite(quota.window.usedPercent)) continue;
    items.push(buildHttpQuotaItem(quota, driver, input.now, input.mode));
  }

  return items;
}

function scopeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function antigravityFamily(
  provider: ServerProvider | null | undefined,
  model: string | null,
): "gemini" | "3p" | null {
  if (!model) return null;
  const slug = provider?.models.find((entry) => entry.aliases?.includes(model))?.slug ?? model;
  const match = /^(gemini|claude|gpt)-/i.exec(slug);
  if (!match?.[1]) return null;
  return match[1].toLowerCase() === "gemini" ? "gemini" : "3p";
}

function promoteErrorItems(
  selected: readonly HudLimitItem[],
  all: readonly HudLimitItem[],
  maxCount: number,
): readonly HudLimitItem[] {
  if (maxCount <= 0 || all.length === 0) return [];
  const chosen = selected.slice(0, maxCount);
  const chosenKeys = new Set(chosen.map((item) => item.key));
  const missingErrors = all.filter((item) => item.tone === "error" && !chosenKeys.has(item.key));
  if (missingErrors.length === 0) return chosen;

  for (const errItem of missingErrors) {
    if (chosen.length < maxCount) {
      chosen.push(errItem);
      chosenKeys.add(errItem.key);
      continue;
    }
    const replaceIndex = chosen.findLastIndex((item) => item.tone !== "error");
    if (replaceIndex >= 0) {
      chosenKeys.delete(chosen[replaceIndex]!.key);
      chosen[replaceIndex] = errItem;
      chosenKeys.add(errItem.key);
    }
  }
  return chosen;
}

export function selectPrimaryHudLimits(
  items: readonly HudLimitItem[],
  driver: ProviderDriverKind | null,
  model: string | null,
  maxCount = 2,
  provider?: ServerProvider | null,
): readonly HudLimitItem[] {
  if (items.length === 0 || maxCount <= 0) return [];
  if (items.length <= maxCount) return items;

  let ordered: HudLimitItem[];
  if (driver === "claudeAgent") {
    const modelNorm = model ? scopeToken(model) : "";
    const fiveHour = items.filter((item) => item.id === "five_hour");
    const sevenDay = items.filter((item) => item.id === "seven_day");
    const matchingScopedWarning = items.filter(
      (item) =>
        item.id.startsWith("seven_day_") &&
        item.tone !== "ok" &&
        modelNorm.length > 0 &&
        modelNorm.includes(scopeToken(item.id.slice("seven_day_".length))),
    );
    const rest = items.filter(
      (item) =>
        item.id !== "five_hour" &&
        item.id !== "seven_day" &&
        !matchingScopedWarning.some((scoped) => scoped.key === item.key),
    );
    ordered = [...fiveHour, ...matchingScopedWarning, ...sevenDay, ...rest];
  } else if (driver === "antigravity") {
    const family = antigravityFamily(provider, model);
    if (family !== null) {
      const prefix = `${family}-`;
      const matching = items.filter((item) => item.id.startsWith(prefix));
      const others = items.filter((item) => !item.id.startsWith(prefix));
      ordered = [...matching, ...others];
    } else {
      ordered = [...items];
    }
  } else {
    ordered = [...items];
  }

  return promoteErrorItems(ordered, items, maxCount);
}

export function formatSpanPt(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "-";
  const safe = Math.max(0, ms);
  if (safe > 0 && safe < MINUTE_MS) return "<1min";
  const totalMinutes = Math.round(safe / MINUTE_MS);
  if (totalMinutes < 60) return `${totalMinutes}min`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}h${String(totalMinutes % 60).padStart(2, "0")}`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
}

export function formatTokensPt(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  const safe = Math.max(0, value);
  if (safe < 1_000) return String(Math.round(safe));
  if (safe < 10_000) {
    return `${(safe / 1_000).toFixed(1).replace(".", ",")}k`;
  }
  if (safe < 999_500) {
    return `${Math.round(safe / 1_000)}k`;
  }
  const millions = safe / 1_000_000;
  return `${(millions < 10 ? millions.toFixed(1) : Math.round(millions).toString()).replace(".", ",")}M`;
}

export function formatPercentPt(value: number | null | undefined): string {
  const clamped = clampPercent(value);
  if (clamped === null) return "-";
  return `${Math.round(clamped)}%`;
}

export function formatUsdPt(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "-";
  const safe = Math.max(0, value);
  if (safe > 0 && safe < 0.01) return "<$0,01";
  return `$${safe.toFixed(2).replace(".", ",")}`;
}

export function shortModelLabel(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (trimmed.length === 0) return null;
  const stripped = trimmed
    .replace(/^(anthropic|openai|google|openrouter|opencode-go)\//i, "")
    .replace(/\[.*\]$/, "")
    .replace(/-\d{8}$/, "");
  const claudeNew = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-[a-z0-9-]+)?$/i.exec(stripped);
  if (claudeNew?.[1] && claudeNew[2]) {
    const family = claudeNew[1].charAt(0).toUpperCase() + claudeNew[1].slice(1).toLowerCase();
    return `${family} ${claudeNew[2]}${claudeNew[3] ? `.${claudeNew[3]}` : ""}`;
  }
  const claudeOld = /^claude-(\d+)(?:-(\d+))?-([a-z]+)(?:-[a-z0-9-]+)?$/i.exec(stripped);
  if (claudeOld?.[3] && claudeOld[1]) {
    const family = claudeOld[3].charAt(0).toUpperCase() + claudeOld[3].slice(1).toLowerCase();
    return `${family} ${claudeOld[1]}${claudeOld[2] ? `.${claudeOld[2]}` : ""}`;
  }
  return stripped.length > 22 ? `${stripped.slice(0, 21)}…` : stripped;
}

export function paceLabelPt(pace: LimitPace): string {
  switch (pace) {
    case "ahead":
      return mSource(msg("Acima do ritmo"));
    case "on":
      return mSource(msg("No ritmo"));
    case "under":
      return mSource(msg("Abaixo do ritmo"));
  }
}

export function hudToneTextClass(tone: HudTone): string {
  switch (tone) {
    case "error":
      return "text-error-foreground";
    case "warning":
      return "text-warning-foreground";
    case "ok":
      return "text-foreground";
  }
}

export function hudToneBgClass(tone: HudTone): string {
  switch (tone) {
    case "error":
      return "bg-error";
    case "warning":
      return "bg-warning";
    case "ok":
      return "bg-success";
  }
}

export interface HudProviderSection {
  readonly key: string;
  readonly title: string | null;
  readonly isActiveFamily: boolean;
  readonly limits: readonly HudLimitItem[];
}

export interface HudProviderGroup {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly accentColor: string | undefined;
  readonly isActiveThreadProvider: boolean;
  readonly allLimits: readonly HudLimitItem[];
  readonly primaryLimits: readonly HudLimitItem[];
  readonly sections: readonly HudProviderSection[];
  readonly needsUsageAccess: boolean;
  readonly notice: string | null;
  readonly resetCredits: ServerProviderResetCredits | null;
  readonly worstTone: HudTone;
}

export interface HudProviderGroupsResult {
  readonly barGroups: readonly HudProviderGroup[];
  readonly unavailableGroups: readonly HudProviderGroup[];
}

export function shortProviderLabel(driver: ProviderDriverKind): string {
  switch (driver) {
    case "claudeAgent":
      return "Claude";
    case "codex":
      return "Codex";
    case "antigravity":
      return "Antigravity";
    case "cursor":
      return "Cursor";
    case "opencode":
      return "OpenCode";
    case "grok":
      return "Grok";
    case "githubCopilot":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product brand name
      return "Copilot";
    case "pi":
      return "Pi";
    case "muse":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product brand name
      return "Muse";
    default:
      return String(driver);
  }
}

function worstToneOf(items: readonly HudLimitItem[]): HudTone {
  if (items.some((item) => item.tone === "error")) return "error";
  if (items.some((item) => item.tone === "warning")) return "warning";
  return "ok";
}

function buildProviderSections(input: {
  readonly provider: ServerProvider;
  readonly allLimits: readonly HudLimitItem[];
  readonly primaryLimits: readonly HudLimitItem[];
  readonly isActive: boolean;
  readonly modelForProvider: string | null;
}): readonly HudProviderSection[] {
  if (input.provider.driver !== "antigravity") {
    return input.primaryLimits.length > 0
      ? [
          {
            key: "default",
            title: null,
            isActiveFamily: input.isActive,
            limits: input.primaryLimits,
          },
        ]
      : [];
  }

  const family = antigravityFamily(input.provider, input.modelForProvider);
  const geminiItems = input.allLimits.filter((item) => item.id.startsWith("gemini-"));
  const threePItems = input.allLimits.filter((item) => item.id.startsWith("3p-"));
  const otherItems = input.allLimits.filter(
    (item) => !item.id.startsWith("gemini-") && !item.id.startsWith("3p-"),
  );

  const sections: HudProviderSection[] = [];
  if (geminiItems.length > 0) {
    sections.push({
      key: "gemini",
      title: mSource(msg("Gemini")),
      isActiveFamily: input.isActive && family === "gemini",
      limits: selectPrimaryHudLimits(
        geminiItems,
        input.provider.driver,
        input.modelForProvider,
        2,
        input.provider,
      ),
    });
  }
  if (threePItems.length > 0) {
    sections.push({
      key: "3p",
      title: mSource(msg("Claude/GPT")),
      isActiveFamily: input.isActive && family === "3p",
      limits: selectPrimaryHudLimits(
        threePItems,
        input.provider.driver,
        input.modelForProvider,
        2,
        input.provider,
      ),
    });
  }
  if (otherItems.length > 0) {
    sections.push({
      key: "other",
      title: null,
      isActiveFamily: false,
      limits: selectPrimaryHudLimits(
        otherItems,
        input.provider.driver,
        input.modelForProvider,
        2,
        input.provider,
      ),
    });
  }
  return sections;
}

export function deriveAllProviderHudGroups(input: {
  readonly providers: readonly ServerProvider[];
  readonly activeProviderInstanceId: ProviderInstanceId | null;
  readonly activeModel: string | null;
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
  readonly mode: HudDisplayMode;
  readonly resolveNotice: (limits: ServerProviderUsageLimits) => string | null;
}): HudProviderGroupsResult {
  const candidates = input.providers.filter(
    (provider) =>
      (provider.enabled && provider.installed) ||
      provider.instanceId === input.activeProviderInstanceId,
  );

  const built: HudProviderGroup[] = [];
  const indexByFingerprint = new Map<string, number>();

  for (const provider of candidates) {
    const isActive = provider.instanceId === input.activeProviderInstanceId;
    const modelForProvider = isActive ? input.activeModel : null;
    const resolved = resolveThreadDetailsLimits(
      provider.instanceId,
      modelForProvider,
      input.providers,
      input.sources,
      input.now,
    );
    const quotas = resolveThreadHttpQuotas(provider.instanceId, input.sources);
    const instanceLimits = resolved?.kind === "instance" ? resolved.limits : undefined;
    const needsUsageAccess = Boolean(instanceLimits?.needsUsageAccess);
    const notice = instanceLimits ? input.resolveNotice(instanceLimits) : null;
    const allLimits = deriveHudLimits({
      resolved,
      quotas,
      provider,
      now: input.now,
      mode: input.mode,
    });
    const primaryLimits = selectPrimaryHudLimits(
      allLimits,
      provider.driver,
      modelForProvider,
      2,
      provider,
    );
    const resetCredits =
      instanceLimits?.resetCredits && instanceLimits.resetCredits.availableCount > 0
        ? instanceLimits.resetCredits
        : null;

    const group: HudProviderGroup = {
      instanceId: provider.instanceId,
      driver: provider.driver,
      label: provider.displayName?.trim() || shortProviderLabel(provider.driver),
      accentColor: provider.accentColor,
      isActiveThreadProvider: isActive,
      allLimits,
      primaryLimits,
      sections: buildProviderSections({
        provider,
        allLimits,
        primaryLimits,
        isActive,
        modelForProvider,
      }),
      needsUsageAccess,
      notice,
      resetCredits,
      worstTone: worstToneOf(allLimits),
    };

    const rawFingerprint =
      instanceLimits?.credentialFingerprint?.trim() ||
      provider.usageLimits?.credentialFingerprint?.trim() ||
      "";
    if (rawFingerprint.length > 0) {
      const dedupeKey = `${provider.driver}\u0000${rawFingerprint}`;
      const existingIndex = indexByFingerprint.get(dedupeKey);
      if (existingIndex !== undefined) {
        const existing = built[existingIndex];
        if (existing && !existing.isActiveThreadProvider && isActive) {
          built[existingIndex] = group;
        }
        continue;
      }
      indexByFingerprint.set(dedupeKey, built.length);
    }

    built.push(group);
  }

  const barGroups: HudProviderGroup[] = [];
  const unavailableGroups: HudProviderGroup[] = [];
  for (const group of built) {
    if (group.allLimits.length > 0 || group.needsUsageAccess) {
      barGroups.push(group);
    } else {
      unavailableGroups.push(group);
    }
  }

  return { barGroups, unavailableGroups };
}

export function hudToneBadgeClass(tone: HudTone): string {
  switch (tone) {
    case "error":
      return "bg-error-surface text-error-foreground";
    case "warning":
      return "bg-warning-surface text-warning-foreground";
    case "ok":
      return "bg-success/12 text-success-foreground";
  }
}
