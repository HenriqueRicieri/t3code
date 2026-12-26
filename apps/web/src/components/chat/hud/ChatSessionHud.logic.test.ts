import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  clampPercent,
  deriveAllProviderHudGroups,
  deriveHudContext,
  deriveHudLimits,
  formatPercentPt,
  formatSpanPt,
  formatTokensPt,
  formatUsdPt,
  safeNonNegInt,
  selectPrimaryHudLimits,
  shortModelLabel,
  shortProviderLabel,
} from "./ChatSessionHud.logic";

const NOW = Date.parse("2026-12-26T18:00:00.000Z");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const AGY_DRIVER = ProviderDriverKind.make("antigravity");
const INSTANCE_ID = ProviderInstanceId.make("claude-main");

function makeSnapshot(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  return {
    usedTokens: 50_000,
    totalProcessedTokens: null,
    maxTokens: 200_000,
    remainingTokens: 150_000,
    usedPercentage: 25,
    remainingPercentage: 75,
    inputTokens: 45_000,
    cachedInputTokens: 36_000,
    outputTokens: 5_000,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: 160_000,
    cost: null,
    updatedAt: "2026-12-26T17:55:00.000Z",
    ...overrides,
  };
}

function makeProvider(
  driver: ProviderDriverKind,
  models: ServerProvider["models"] = [],
): ServerProvider {
  return {
    instanceId: INSTANCE_ID,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", type: "apiKey" },
    checkedAt: "2026-12-26T17:59:00.000Z",
    models,
    slashCommands: [],
    skills: [],
  };
}

function makeWindow(
  overrides: Partial<ServerProviderUsageWindow> &
    Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent">,
): ServerProviderUsageWindow {
  return {
    windowDurationMins: 300,
    resetsAt: "2026-12-26T20:00:00.000Z",
    ...overrides,
  };
}

describe("sanitizers", () => {
  it("clamps invalid and out-of-range percentages safely", () => {
    expect(clampPercent(null)).toBeNull();
    expect(clampPercent(undefined)).toBeNull();
    expect(clampPercent(Number.NaN)).toBeNull();
    expect(clampPercent(Number.POSITIVE_INFINITY)).toBeNull();
    expect(clampPercent(-12)).toBe(0);
    expect(clampPercent(145)).toBe(100);
    expect(clampPercent(42.5)).toBe(42.5);
  });

  it("sanitizes token counts to non-negative integers", () => {
    expect(safeNonNegInt(-1)).toBeNull();
    expect(safeNonNegInt(Number.NaN)).toBeNull();
    expect(safeNonNegInt(123.6)).toBe(124);
  });
});

describe("deriveHudContext", () => {
  it("returns null when snapshot is missing or invalid", () => {
    expect(deriveHudContext(null, null, NOW, "used")).toBeNull();
    expect(
      deriveHudContext(makeSnapshot({ usedTokens: Number.NaN }), null, NOW, "used"),
    ).toBeNull();
  });

  it("computes used vs remaining display percent and aligned compaction tick", () => {
    const used = deriveHudContext(makeSnapshot(), null, NOW, "used");
    const remaining = deriveHudContext(makeSnapshot(), null, NOW, "remaining");
    expect(used?.displayPercent).toBe(25);
    expect(used?.compactTickPercent).toBe(80);
    expect(used?.tokensUntilCompact).toBe(110_000);
    expect(used?.isPastCompact).toBe(false);
    expect(used?.cacheHitPercent).toBe(80);
    expect(used?.uncachedInputTokens).toBe(9_000);

    expect(remaining?.displayPercent).toBe(75);
    expect(remaining?.compactTickPercent).toBe(20);
  });

  it("judges tone against autoCompactThreshold when present", () => {
    // 120k / 160k = 75% (warning), even though 120k / 200k = 60%
    expect(
      deriveHudContext(makeSnapshot({ usedTokens: 120_000, usedPercentage: 60 }), null, NOW, "used")
        ?.tone,
    ).toBe("warning");
    // 144k / 160k = 90% (error)
    expect(
      deriveHudContext(makeSnapshot({ usedTokens: 144_000, usedPercentage: 72 }), null, NOW, "used")
        ?.tone,
    ).toBe("error");
    // Without compactAt, uses maxTokens
    expect(
      deriveHudContext(
        makeSnapshot({ usedTokens: 120_000, usedPercentage: 60, autoCompactThreshold: null }),
        null,
        NOW,
        "used",
      )?.tone,
    ).toBe("ok");
  });

  it("tracks prompt cache warm and cold TTL states", () => {
    const warmUsage: OrchestrationV2ProviderTurnTokenUsage = {
      usedTokens: 50_000,
      maxTokens: 200_000,
      inputTokens: 45_000,
      cachedInputTokens: 36_000,
      promptCacheTtlMs: 15 * 60_000,
      updatedAt: "2026-12-26T17:55:00.000Z",
    };
    const warm = deriveHudContext(makeSnapshot(), warmUsage, NOW, "used");
    expect(warm?.cacheState).toBe("warm");
    expect(warm?.cacheExpiresInMs).toBe(10 * 60_000);

    const coldUsage: OrchestrationV2ProviderTurnTokenUsage = {
      ...warmUsage,
      promptCacheTtlMs: 3 * 60_000,
    };
    const cold = deriveHudContext(makeSnapshot(), coldUsage, NOW, "used");
    expect(cold?.cacheState).toBe("cold");
    expect(cold?.cacheExpiresInMs).toBe(0);
  });
});

describe("deriveHudLimits", () => {
  it("resets expired windows cleanly with zero negative countdown", () => {
    const items = deriveHudLimits({
      resolved: {
        kind: "instance",
        limits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [
            makeWindow({
              id: "five_hour",
              kind: "session",
              label: "5h",
              usedPercent: 92,
              resetsAt: "2026-12-26T17:30:00.000Z",
            }),
          ],
        },
      },
      quotas: [],
      provider: makeProvider(CLAUDE_DRIVER),
      now: NOW,
      mode: "used",
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.isReset).toBe(true);
    expect(items[0]?.usedPercent).toBe(0);
    expect(items[0]?.remainingPercent).toBe(100);
    expect(items[0]?.displayPercent).toBe(0);
    expect(items[0]?.resetInMs).toBe(0);
    expect(items[0]?.tone).toBe("ok");
  });

  it("shows burn-rate ETA only when ahead, >= 60% used, and ETA precedes reset", () => {
    // Window is 300min (5h). Resets in 180min (60% left => 40% elapsed = 120min).
    // At 80% used => pace is 0.8 / 120min => remaining 20% burns in 30min (< 180min).
    const fast = deriveHudLimits({
      resolved: {
        kind: "instance",
        limits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [
            makeWindow({
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 80,
              windowDurationMins: 300,
              resetsAt: "2026-12-26T21:00:00.000Z",
            }),
          ],
        },
      },
      quotas: [],
      provider: makeProvider(CLAUDE_DRIVER),
      now: NOW,
      mode: "used",
    });
    expect(fast[0]?.isAheadWarning).toBe(true);
    expect(fast[0]?.tone).toBe("warning");
    expect(fast[0]?.estimatedExhaustionMs).toBeCloseTo(30 * 60_000, -3);
    expect(fast[0]?.paceTickPercent).toBe(40);

    // Same elapsed ratio, but only 55% used (< 60%) => no ETA shown
    const lower = deriveHudLimits({
      resolved: {
        kind: "instance",
        limits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [
            makeWindow({
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 55,
              windowDurationMins: 300,
              resetsAt: "2026-12-26T21:00:00.000Z",
            }),
          ],
        },
      },
      quotas: [],
      provider: makeProvider(CLAUDE_DRIVER),
      now: NOW,
      mode: "remaining",
    });
    expect(lower[0]?.estimatedExhaustionMs).toBeNull();
    expect(lower[0]?.paceTickPercent).toBe(60);
    expect(lower[0]?.displayPercent).toBe(45);
  });

  it("includes HTTP quotas alongside instance limits", () => {
    const items = deriveHudLimits({
      resolved: null,
      quotas: [
        {
          key: "q1",
          accountLabel: "Proxy",
          window: {
            id: "daily",
            kind: "other",
            label: "Daily",
            usedPercent: 35,
            resetsAt: "2026-12-27T00:00:00.000Z",
          },
        },
      ],
      provider: makeProvider(CLAUDE_DRIVER),
      now: NOW,
      mode: "used",
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.accountLabel).toBe("Proxy");
    expect(items[0]?.displayPercent).toBe(35);
  });
});

describe("selectPrimaryHudLimits", () => {
  it("prioritizes Claude 5h and 7d, promoting an error window", () => {
    const items = deriveHudLimits({
      resolved: {
        kind: "instance",
        limits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [
            makeWindow({ id: "monthly_spend", kind: "monthly", label: "Extra", usedPercent: 10 }),
            makeWindow({ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 25 }),
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 30 }),
            makeWindow({
              id: "seven_day_sonnet",
              kind: "weekly",
              label: "Sonnet",
              usedPercent: 95,
            }),
          ],
        },
      },
      quotas: [],
      provider: makeProvider(CLAUDE_DRIVER),
      now: NOW,
      mode: "used",
    });
    const picked = selectPrimaryHudLimits(items, CLAUDE_DRIVER, "claude-sonnet-4-6", 2);
    expect(picked.map((entry) => entry.id)).toEqual(["five_hour", "seven_day_sonnet"]);
  });

  it("matches Antigravity model family pools", () => {
    const agyProvider = makeProvider(AGY_DRIVER, [
      {
        slug: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        aliases: ["gemini-pro"],
        isCustom: false,
        capabilities: null,
      },
    ]);
    const items = deriveHudLimits({
      resolved: {
        kind: "instance",
        limits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [
            makeWindow({ id: "3p-5h", kind: "session", label: "3p 5h", usedPercent: 15 }),
            makeWindow({ id: "3p-7d", kind: "weekly", label: "3p 7d", usedPercent: 20 }),
            makeWindow({ id: "gemini-5h", kind: "session", label: "Gemini 5h", usedPercent: 40 }),
          ],
        },
      },
      quotas: [],
      provider: agyProvider,
      now: NOW,
      mode: "used",
    });
    const picked = selectPrimaryHudLimits(items, AGY_DRIVER, "gemini-pro", 2, agyProvider);
    expect(picked.map((entry) => entry.id)).toEqual(["gemini-5h", "3p-5h"]);
  });
});

describe("PT-BR formatters", () => {
  it("formats spans, tokens, percent, USD, and model labels", () => {
    expect(formatSpanPt(15_000)).toBe("<1min");
    expect(formatSpanPt(45 * 60_000)).toBe("45min");
    expect(formatSpanPt(130 * 60_000)).toBe("2h10");
    expect(formatSpanPt((3 * 24 + 4) * 60 * 60_000)).toBe("3d4h");
    expect(formatSpanPt(Number.NaN)).toBe("-");

    expect(formatTokensPt(850)).toBe("850");
    expect(formatTokensPt(4_200)).toBe("4,2k");
    expect(formatTokensPt(54_000)).toBe("54k");
    expect(formatTokensPt(1_200_000)).toBe("1,2M");

    expect(formatPercentPt(42.4)).toBe("42%");
    expect(formatPercentPt(null)).toBe("-");

    expect(formatUsdPt(0.003)).toBe("<$0,01");
    expect(formatUsdPt(1.42)).toBe("$1,42");
    expect(formatUsdPt(null)).toBe("-");

    expect(shortModelLabel("claude-sonnet-4-6-20251022")).toBe("Sonnet 4.6");
    expect(shortModelLabel("anthropic/claude-3-5-sonnet-20241022")).toBe("Sonnet 3.5");
  });
});

describe("hudPreferencesStore", () => {
  it("persists and toggles mode and independent bar collapse states safely", async () => {
    const store = await import("./hudPreferencesStore");
    const { readLocalStorageValue } = await import("../../../hooks/useLocalStorage");
    store.setHudPreferences(store.DEFAULT_HUD_PREFERENCES);
    expect(
      readLocalStorageValue(
        store.HUD_PREFERENCES_STORAGE_KEY,
        store.DEFAULT_HUD_PREFERENCES,
        store.HudPreferencesSchema,
      ),
    ).toEqual({ mode: "used", limitsCollapsed: false, contextCollapsed: false });

    store.toggleHudMode();
    store.toggleLimitsCollapsed();
    store.toggleContextCollapsed();
    expect(
      readLocalStorageValue(
        store.HUD_PREFERENCES_STORAGE_KEY,
        store.DEFAULT_HUD_PREFERENCES,
        store.HudPreferencesSchema,
      ),
    ).toEqual({ mode: "remaining", limitsCollapsed: true, contextCollapsed: true });

    store.setHudPreferences(store.DEFAULT_HUD_PREFERENCES);
  });
});

describe("deriveAllProviderHudGroups", () => {
  const codexDriver = ProviderDriverKind.make("codex");
  const opencodeDriver = ProviderDriverKind.make("opencode");
  const claudeId = ProviderInstanceId.make("claude-main");
  const claudeDupId = ProviderInstanceId.make("claude-dup");
  const codexId = ProviderInstanceId.make("codex-main");
  const agyId = ProviderInstanceId.make("agy-main");
  const disabledId = ProviderInstanceId.make("codex-off");
  const apiOnlyId = ProviderInstanceId.make("opencode-api");

  function providerWithLimits(
    instanceId: ProviderInstanceId,
    driver: ProviderDriverKind,
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider {
    return {
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", type: "subscription" },
      checkedAt: "2026-12-26T17:59:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      ...overrides,
    };
  }

  it("shows all enabled providers side by side in stable order and marks active thread provider", () => {
    const providers: ServerProvider[] = [
      providerWithLimits(claudeId, CLAUDE_DRIVER, {
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          credentialFingerprint: "fp-claude-1",
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 40 }),
            makeWindow({ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 18 }),
          ],
        },
      }),
      providerWithLimits(codexId, codexDriver, {
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          credentialFingerprint: "fp-codex-1",
          windows: [
            makeWindow({ id: "primary", kind: "session", label: "Session", usedPercent: 25 }),
            makeWindow({ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 47 }),
          ],
        },
      }),
      providerWithLimits(agyId, AGY_DRIVER, {
        models: [
          {
            slug: "gemini-2.5-pro",
            name: "Gemini 2.5 Pro",
            aliases: ["gemini-pro"],
            isCustom: false,
            capabilities: null,
          },
        ],
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          credentialFingerprint: "fp-agy-1",
          windows: [
            makeWindow({ id: "gemini-5h", kind: "session", label: "Session", usedPercent: 55 }),
            makeWindow({ id: "gemini-weekly", kind: "weekly", label: "Weekly", usedPercent: 28 }),
            makeWindow({
              id: "3p-5h",
              kind: "session",
              label: "Claude and GPT session",
              usedPercent: 12,
            }),
            makeWindow({
              id: "3p-weekly",
              kind: "weekly",
              label: "Claude and GPT weekly",
              usedPercent: 9,
            }),
          ],
        },
      }),
      providerWithLimits(disabledId, codexDriver, { enabled: false }),
      providerWithLimits(apiOnlyId, opencodeDriver, {
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported" },
        },
      }),
    ];

    const result = deriveAllProviderHudGroups({
      providers,
      activeProviderInstanceId: agyId,
      activeModel: "gemini-pro",
      sources: [],
      now: NOW,
      mode: "used",
      resolveNotice: (limits) => (limits.unavailable ? "Sem assinatura" : null),
    });

    expect(result.barGroups.map((group) => group.instanceId)).toEqual([claudeId, codexId, agyId]);
    expect(result.barGroups.map((group) => group.isActiveThreadProvider)).toEqual([
      false,
      false,
      true,
    ]);
    expect(result.barGroups[0]?.sections).toHaveLength(1);
    expect(result.barGroups[0]?.sections[0]?.title).toBeNull();
    expect(result.barGroups[1]?.sections).toHaveLength(1);
    expect(result.barGroups[1]?.sections[0]?.limits.map((limit) => limit.shortLabel)).toEqual([
      "5h",
      "7d",
    ]);
    expect(result.barGroups[2]?.sections.map((section) => section.key)).toEqual(["gemini", "3p"]);
    expect(result.barGroups[2]?.sections.map((section) => section.isActiveFamily)).toEqual([
      true,
      false,
    ]);
    expect(result.barGroups[2]?.sections[0]?.limits.map((limit) => limit.shortLabel)).toEqual([
      "5h",
      "7d",
    ]);
    expect(result.barGroups[2]?.sections[1]?.limits.map((limit) => limit.shortLabel)).toEqual([
      "5h",
      "7d",
    ]);
    expect(result.barGroups[2]?.primaryLimits.map((limit) => limit.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
    ]);
    expect(result.unavailableGroups.map((group) => group.instanceId)).toEqual([apiOnlyId]);
    expect(result.unavailableGroups[0]?.notice).toBe("Sem assinatura");
    expect(shortProviderLabel(codexDriver)).toBe("Codex");
  });

  it("deduplicates instances sharing the same credentialFingerprint and prefers the active one", () => {
    const providers: ServerProvider[] = [
      providerWithLimits(claudeId, CLAUDE_DRIVER, {
        displayName: "Claude A",
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          credentialFingerprint: "shared-fp",
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 30 }),
          ],
        },
      }),
      providerWithLimits(claudeDupId, CLAUDE_DRIVER, {
        displayName: "Claude B",
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          credentialFingerprint: "shared-fp",
          windows: [
            makeWindow({ id: "five_hour", kind: "session", label: "Session", usedPercent: 30 }),
          ],
        },
      }),
      providerWithLimits(codexId, codexDriver, {
        usageLimits: {
          checkedAt: "2026-12-26T17:59:00.000Z",
          windows: [],
          needsUsageAccess: true,
        },
      }),
    ];

    const result = deriveAllProviderHudGroups({
      providers,
      activeProviderInstanceId: claudeDupId,
      activeModel: null,
      sources: [],
      now: NOW,
      mode: "used",
      resolveNotice: () => null,
    });

    expect(result.barGroups.map((group) => group.instanceId)).toEqual([claudeDupId, codexId]);
    expect(result.barGroups[0]?.isActiveThreadProvider).toBe(true);
    expect(result.barGroups[1]?.needsUsageAccess).toBe(true);
  });
});
