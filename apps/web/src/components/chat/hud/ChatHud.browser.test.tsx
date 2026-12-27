import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { AuthProvidersManageScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import { serverEnvironment } from "../../../state/server";
import { environmentSession } from "../../../state/session";
import { ChatContextHud } from "./ChatContextHud";
import { ChatGlobalLimitsHud } from "./ChatGlobalLimitsHud";
import { HudErrorBoundary } from "./HudErrorBoundary";
import { HUD_PREFERENCES_STORAGE_KEY } from "./hudPreferencesStore";

const ENV_ID = EnvironmentId.make("env-hud-browser");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const AGY_DRIVER = ProviderDriverKind.make("antigravity");

const CODEX_ID = ProviderInstanceId.make("codex-main");
const CLAUDE_ID = ProviderInstanceId.make("claude-main");
const AGY_ID = ProviderInstanceId.make("agy-main");

const CHECKED_AT = "2026-12-26T18:00:00.000Z";
const SESSION_RESET = "2027-01-01T20:00:00.000Z";
const WEEKLY_RESET = "2027-01-08T20:00:00.000Z";

function makeProviders(): readonly ServerProvider[] {
  return [
    {
      instanceId: CODEX_ID,
      driver: CODEX_DRIVER,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", type: "subscription" },
      checkedAt: CHECKED_AT,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: CHECKED_AT,
        credentialFingerprint: "fp-codex",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: SESSION_RESET,
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 47,
            windowDurationMins: 10_080,
            resetsAt: WEEKLY_RESET,
          },
        ],
      },
    },
    {
      instanceId: CLAUDE_ID,
      driver: CLAUDE_DRIVER,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", type: "subscription" },
      checkedAt: CHECKED_AT,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: CHECKED_AT,
        credentialFingerprint: "fp-claude",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 19,
            windowDurationMins: 300,
            resetsAt: SESSION_RESET,
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 6,
            windowDurationMins: 10_080,
            resetsAt: WEEKLY_RESET,
          },
        ],
      },
    },
    {
      instanceId: AGY_ID,
      driver: AGY_DRIVER,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", type: "subscription" },
      checkedAt: CHECKED_AT,
      models: [
        {
          slug: "gemini-2.5-pro",
          name: "Gemini 2.5 Pro",
          aliases: ["gemini-pro"],
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: CHECKED_AT,
        credentialFingerprint: "fp-agy",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 91,
            windowDurationMins: 300,
            resetsAt: SESSION_RESET,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 30,
            windowDurationMins: 10_080,
            resetsAt: WEEKLY_RESET,
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT session",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT weekly",
            usedPercent: 0,
            windowDurationMins: 10_080,
          },
        ],
      },
    },
  ];
}

function makeRegistry() {
  const sessionState: AuthSessionState = {
    authenticated: true,
    scopes: [AuthProvidersManageScope],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
  return AtomRegistry.make({
    initialValues: [
      [serverEnvironment.providersValueAtom(ENV_ID), makeProviders()],
      [environmentSession.sessionStateAtom(ENV_ID), AsyncResult.success(sessionState)],
    ],
  });
}

function makeContextSnapshot(
  overrides: Partial<ContextWindowSnapshot> = {},
): ContextWindowSnapshot {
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
    updatedAt: CHECKED_AT,
    ...overrides,
  };
}

function useHudCleanup() {
  window.localStorage.removeItem(HUD_PREFERENCES_STORAGE_KEY);
  return {
    [Symbol.dispose]() {
      window.localStorage.removeItem(HUD_PREFERENCES_STORAGE_KEY);
    },
  };
}

describe("HUD components in Chromium", () => {
  it("renders compact multi-provider cards, toggles mode, opens popover, and collapses", async () => {
    using _cleanup = useHudCleanup();
    await page.viewport(1280, 720);
    const registry = makeRegistry();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext value={registry}>
        <ChatGlobalLimitsHud
          environmentId={ENV_ID}
          cwd={null}
          activeProviderInstanceId={AGY_ID}
          activeModel="gemini-pro"
          sources={[]}
        />
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Codex", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Claude", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Antigravity", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Gemini", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Claude/GPT", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("100%")).toBeVisible();
    await expect.element(screen.getByText("19%")).toBeVisible();
    await expect.element(screen.getByText("91%")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Session");
    expect(screen.container.textContent).not.toContain("Weekly");

    const bar = screen.container.querySelector("[data-custom-limits-hud='expanded']");
    expect(bar).not.toBeNull();
    const barHeight = bar!.getBoundingClientRect().height;
    console.info(`[HUD] compact global bar height at 1280px: ${barHeight}px`);
    expect(barHeight).toBeLessThanOrEqual(64);

    await screen.getByRole("button", { name: /Modo atual: % usado/i }).click();
    await expect.element(screen.getByText("81%")).toBeVisible();
    await expect.element(screen.getByText("9%")).toBeVisible();

    await screen.getByRole("button", { name: /Abrir detalhes de limites de Codex/i }).click();
    await expect.element(page.getByText("Limites de todos os providers")).toBeVisible();
    await expect.element(page.getByText("Nesta conversa")).toBeVisible();
    await expect.element(page.getByText("Uso de hoje")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: /Recolher barra de limites/i }).click();
    await expect
      .element(screen.getByRole("button", { name: /Expandir barra de limites/i }))
      .toBeVisible();
  });

  it("renders per-conversation context bar, empty state, popover, and collapse toggle", async () => {
    using _cleanup = useHudCleanup();
    await page.viewport(1280, 720);
    const registry = makeRegistry();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext value={registry}>
        <ChatContextHud
          environmentId={ENV_ID}
          cwd={null}
          providerInstanceId={CLAUDE_ID}
          model="claude-sonnet-4-6"
          contextWindow={makeContextSnapshot()}
          liveTokenUsage={null}
          isWorking
        />
      </RegistryContext>,
    );

    await expect.element(screen.getByText("Contexto", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("25%")).toBeVisible();
    await expect.element(screen.getByText("50k / 200k")).toBeVisible();
    await expect.element(screen.getByText("Sonnet 4.6")).toBeVisible();

    await screen.getByRole("button", { name: /Abrir detalhes do contexto/i }).click();
    await expect.element(page.getByText("Contexto da conversa")).toBeVisible();
    await expect.element(page.getByText("50.000 / 200.000")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: /Recolher barra de contexto/i }).click();
    await expect
      .element(screen.getByRole("button", { name: /Expandir barra de contexto/i }))
      .toBeVisible();

    await screen.rerender(
      <RegistryContext value={registry}>
        <ChatContextHud
          environmentId={ENV_ID}
          cwd={null}
          providerInstanceId={CLAUDE_ID}
          model="claude-sonnet-4-6"
          contextWindow={null}
          liveTokenUsage={null}
        />
      </RegistryContext>,
    );
    await screen.getByRole("button", { name: /Expandir barra de contexto/i }).click();
    await expect.element(screen.getByText(/Contexto disponível após a 1ª resposta/i)).toBeVisible();
  });

  it("recovers cleanly via HudErrorBoundary when a child throws", async () => {
    using _cleanup = useHudCleanup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    using _restore = { [Symbol.dispose]: () => vi.restoreAllMocks() };
    let shouldThrow = true;

    function MaybeBoom() {
      if (shouldThrow) throw new Error("boom");
      return <span>HUD restaurado</span>;
    }

    await using screen = await render(
      <HudErrorBoundary>
        <MaybeBoom />
      </HudErrorBoundary>,
    );

    await expect.element(screen.getByText("HUD pausado por erro")).toBeVisible();
    shouldThrow = false;
    await screen.getByRole("button", { name: /Tentar novamente/i }).click();
    await expect.element(screen.getByText("HUD restaurado")).toBeVisible();
  });
});
