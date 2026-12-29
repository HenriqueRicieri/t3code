import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { MessageId, NodeId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { PROMPT_SUGGESTION_INSTRUCTION } from "@t3tools/provider-core/server/promptSuggestion";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as CodexSampleUsage from "../usage/CodexSampleUsage.ts";
import {
  buildCodexPromptSuggestionTurns,
  buildSyntheticCodexRollout,
  isCodexPromptSuggestionAvailable,
  isCodexRateLimitCause,
  makeCodexPromptSuggestionSampler,
  selectCodexPromptSuggestionModel,
} from "./CodexPromptSuggestion.ts";

class TestSampleError extends Schema.TaggedError<TestSampleError>()("TestSampleError", {
  message: Schema.String,
}) {}

const makeModel = (
  slug: string,
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...overrides,
});

const makeCodexSnapshot = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  status: "ready",
  version: "0.180.0",
  auth: { status: "authenticated", label: "ChatGPT" },
  checkedAt: "2026-12-29T12:00:00.000Z",
  models: [makeModel("gpt-6.3-astra", { isDefault: true })],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const makeMessage = (
  index: number,
  role: OrchestrationV2ConversationMessage["role"],
  text: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage => {
  const now = DateTime.makeUnsafe("2026-12-29T12:00:00.000Z");
  return {
    id: MessageId.make(`msg-${index}`),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make(`run-${Math.ceil(index / 2)}`),
    nodeId: NodeId.make(`node-${index}`),
    role,
    text,
    attachments: [],
    streaming: false,
    createdAt: now,
    updatedAt: now,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    ...overrides,
  };
};

describe("CodexPromptSuggestion", () => {
  it("selectCodexPromptSuggestionModel prefers current mini, then default, then non-legacy", () => {
    assert.equal(
      selectCodexPromptSuggestionModel([
        makeModel("gpt-5.4-mini", { isLegacy: true }),
        makeModel("gpt-6.3-astra", { isDefault: true }),
        makeModel("gpt-6-mini"),
        makeModel("custom-mini", { isCustom: true }),
      ]),
      "gpt-6-mini",
    );
    assert.equal(
      selectCodexPromptSuggestionModel([
        makeModel("gpt-5.4-mini", { isLegacy: true }),
        makeModel("gpt-6.3-astra", { isDefault: true }),
      ]),
      "gpt-6.3-astra",
    );
    assert.equal(
      selectCodexPromptSuggestionModel([
        makeModel("old-model", { isLegacy: true }),
        makeModel("new-model"),
      ]),
      "new-model",
    );
    assert.equal(
      selectCodexPromptSuggestionModel([makeModel("custom-only", { isCustom: true })]),
      "custom-only",
    );
    assert.isNull(selectCodexPromptSuggestionModel([]));
  });

  it("isCodexPromptSuggestionAvailable checks readiness and active usage windows", () => {
    const now = Date.parse("2026-12-29T12:00:00.000Z");
    assert.isTrue(isCodexPromptSuggestionAvailable(makeCodexSnapshot(), now, "gpt-6.3-astra"));
    assert.isFalse(
      isCodexPromptSuggestionAvailable(makeCodexSnapshot({ enabled: false }), now, "gpt-6.3-astra"),
    );
    assert.isFalse(
      isCodexPromptSuggestionAvailable(
        makeCodexSnapshot({ installed: false }),
        now,
        "gpt-6.3-astra",
      ),
    );
    assert.isFalse(
      isCodexPromptSuggestionAvailable(
        makeCodexSnapshot({ auth: { status: "unauthenticated" } }),
        now,
        "gpt-6.3-astra",
      ),
    );
    assert.isFalse(
      isCodexPromptSuggestionAvailable(
        makeCodexSnapshot({ status: "error" }),
        now,
        "gpt-6.3-astra",
      ),
    );
    assert.isFalse(
      isCodexPromptSuggestionAvailable(
        makeCodexSnapshot({ availability: "unavailable" }),
        now,
        "gpt-6.3-astra",
      ),
    );
    assert.isFalse(
      isCodexPromptSuggestionAvailable(
        makeCodexSnapshot({
          usageLimits: {
            checkedAt: "2026-12-29T12:00:00.000Z",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "Session",
                usedPercent: 100,
                resetsAt: "2026-12-29T15:00:00.000Z",
              },
            ],
          },
        }),
        now,
        "gpt-6.3-astra",
      ),
    );
    assert.isTrue(
      isCodexPromptSuggestionAvailable(
        makeCodexSnapshot({
          usageLimits: {
            checkedAt: "2026-12-29T12:00:00.000Z",
            windows: [
              {
                id: "primary",
                kind: "session",
                label: "Session",
                usedPercent: 100,
                resetsAt: "2026-12-29T11:00:00.000Z",
              },
            ],
          },
        }),
        now,
        "gpt-6.3-astra",
      ),
    );
  });

  it("buildCodexPromptSuggestionTurns filters noise, merges runs, keeps last 4, and preserves head/tail", () => {
    const longAssistant = `HEAD-${"x".repeat(3000)}-TAIL`;
    const messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [
      makeMessage(0, "assistant", "orphan opening"),
      makeMessage(1, "system", "system note"),
      makeMessage(2, "user", "u1 part 1"),
      makeMessage(3, "user", "u1 part 2"),
      makeMessage(4, "assistant", "a1"),
      makeMessage(5, "user", "u2"),
      makeMessage(6, "assistant", "a2", { streaming: true }),
      makeMessage(7, "assistant", "a2 final"),
      makeMessage(8, "user", "script", { workflowScript: true }),
      makeMessage(9, "user", "u3"),
      makeMessage(10, "assistant", "a3"),
      makeMessage(11, "user", "u4"),
      makeMessage(12, "assistant", "a4"),
      makeMessage(13, "user", "u5"),
      makeMessage(14, "assistant", longAssistant),
      makeMessage(15, "user", "unanswered tail"),
    ];

    const turns = buildCodexPromptSuggestionTurns(messages);
    assert.lengthOf(turns, 4);
    assert.equal(turns[0]?.user, "u2");
    assert.equal(turns[0]?.assistant, "a2 final");
    assert.equal(turns[1]?.user, "u3");
    assert.equal(turns[2]?.user, "u4");
    assert.equal(turns[3]?.user, "u5");
    assert.include(turns[3]?.assistant ?? "", "HEAD-");
    assert.include(turns[3]?.assistant ?? "", "\n...\n");
    assert.include(turns[3]?.assistant ?? "", "-TAIL");
    assert.isAtMost((turns[3]?.assistant ?? "").length, 2_200);
  });

  it("buildSyntheticCodexRollout emits valid rollout JSONL and expectedTurnId", () => {
    const { jsonl, expectedTurnId } = buildSyntheticCodexRollout({
      threadId: "thread-xyz",
      timestamp: "2026-12-29T12:00:00.000Z",
      cwd: "C:/repo",
      turns: [
        { user: "first question", assistant: "first answer" },
        { user: "second question", assistant: "second answer" },
      ],
      turnIds: ["turn-1", "turn-2"],
    });
    assert.equal(expectedTurnId, "turn-2");
    const entries = jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; payload: Record<string, unknown> });
    assert.equal(entries[0]?.type, "session_meta");
    assert.equal(entries[0]?.payload.id, "thread-xyz");
    assert.equal(entries[1]?.payload.type, "task_started");
    assert.equal(entries[1]?.payload.turn_id, "turn-1");
    assert.equal(entries[entries.length - 1]?.payload.type, "task_complete");
    assert.equal(entries[entries.length - 1]?.payload.turn_id, "turn-2");
    assert.equal(entries[entries.length - 1]?.payload.last_agent_message, "second answer");
  });

  it("isCodexRateLimitCause detects quota and rate limit errors", () => {
    assert.isTrue(isCodexRateLimitCause(Cause.fail(new Error("HTTP 429 rate limit reached"))));
    assert.isTrue(isCodexRateLimitCause(Cause.fail("subscription_sharing_usage_limit_exceeded")));
    assert.isFalse(isCodexRateLimitCause(Cause.fail(new Error("network reset"))));
  });

  it.effect(
    "makeCodexPromptSuggestionSampler runs resume/sample/unsubscribe, records usage, and cleans temp dir",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const random = yield* SecureRandom.SecureRandom;
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const recorded: Array<
          Parameters<CodexSampleUsage.CodexSampleUsage["Service"]["record"]>[0]
        > = [];
        let capturedRolloutPath = "";

        const sampler = makeCodexPromptSuggestionSampler({
          instanceId: ProviderInstanceId.make("codex"),
          getSnapshot: Effect.succeed(
            makeCodexSnapshot({
              models: [makeModel("gpt-6.3-astra", { isDefault: true }), makeModel("gpt-6-mini")],
            }),
          ),
          sampleUsage: {
            record: (sample) =>
              Effect.sync(() => {
                recorded.push(sample);
              }),
          },
          withClient: (use) =>
            use({
              client: {
                raw: {
                  request: (method, params) =>
                    Effect.gen(function* () {
                      requests.push({ method, params });
                      if (method === "thread/resume") {
                        capturedRolloutPath = String(params.path);
                        assert.isTrue(yield* fs.exists(capturedRolloutPath));
                        return { thread: { id: params.threadId } };
                      }
                      return {
                        text: "Roda os testes agora",
                        responseId: "resp-1",
                        inputTokens: 320,
                        cachedInputTokens: 0,
                        outputTokens: 6,
                      };
                    }),
                },
                request: (method, params) =>
                  Effect.sync(() => {
                    requests.push({ method, params });
                    return { status: "unloaded" };
                  }),
              },
            }),
          fileSystem: fs,
          pathService,
          random,
          fallbackCwd: process.cwd(),
        });

        const result = yield* sampler({
          cwd: "C:/nonexistent-cwd-for-suggestion-test",
          turns: [{ user: "Implementa X", assistant: "Pronto, implementei X." }],
        });

        assert.equal(result, "Roda os testes agora");
        assert.deepEqual(
          requests.map((r) => r.method),
          ["thread/resume", "thread/sample", "thread/unsubscribe"],
        );
        assert.equal(requests[0]?.params.model, "gpt-6-mini");
        assert.equal(requests[1]?.params.prompt, PROMPT_SUGGESTION_INSTRUCTION);
        assert.equal(requests[1]?.params.effort, "low");
        assert.equal(requests[1]?.params.turnTrigger, "automation");
        assert.lengthOf(recorded, 1);
        assert.equal(recorded[0]?.model, "gpt-6-mini");
        assert.isFalse(yield* fs.exists(capturedRolloutPath));
      }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
  );

  it.effect("makeCodexPromptSuggestionSampler skips silently when Codex limits are exhausted", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      let clientCalls = 0;

      const sampler = makeCodexPromptSuggestionSampler({
        instanceId: ProviderInstanceId.make("codex"),
        getSnapshot: Effect.succeed(
          makeCodexSnapshot({
            usageLimits: {
              checkedAt: "2026-12-29T12:00:00.000Z",
              windows: [
                {
                  id: "primary",
                  kind: "session",
                  label: "Session",
                  usedPercent: 100,
                  resetsAt: "2099-01-01T00:00:00.000Z",
                },
              ],
            },
          }),
        ),
        sampleUsage: { record: () => Effect.void },
        withClient: () =>
          Effect.sync(() => {
            clientCalls++;
          }).pipe(Effect.as(null as never)),
        fileSystem: fs,
        pathService,
        random,
      });

      const result = yield* sampler({
        cwd: process.cwd(),
        turns: [{ user: "Oi", assistant: "Tudo certo!" }],
      });
      assert.isNull(result);
      assert.equal(clientCalls, 0);
    }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
  );

  it.effect(
    "makeCodexPromptSuggestionSampler handles rate-limit failure without failing withClient or skipping unsubscribe",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const random = yield* SecureRandom.SecureRandom;
        let withClientCalls = 0;
        let unsubscribed = false;
        let refreshCalls = 0;

        const sampler = makeCodexPromptSuggestionSampler({
          instanceId: ProviderInstanceId.make("codex"),
          getSnapshot: Effect.succeed(makeCodexSnapshot()),
          refreshSnapshot: Effect.sync(() => {
            refreshCalls++;
          }),
          sampleUsage: { record: () => Effect.void },
          withClient: (use) => {
            withClientCalls++;
            return use({
              client: {
                raw: {
                  request: (method) =>
                    method === "thread/resume"
                      ? Effect.succeed({})
                      : Effect.fail(new TestSampleError({ message: "429 usage limit exceeded" })),
                },
                request: () =>
                  Effect.sync(() => {
                    unsubscribed = true;
                    return {};
                  }),
              },
            });
          },
          fileSystem: fs,
          pathService,
          random,
        });

        const result = yield* sampler({
          cwd: process.cwd(),
          turns: [{ user: "Oi", assistant: "Pronto." }],
        });
        // Give the detached refresh fiber a tick to run.
        yield* Effect.yieldNow;
        assert.isNull(result);
        assert.equal(withClientCalls, 1);
        assert.isTrue(unsubscribed);
        assert.equal(refreshCalls, 1);
      }).pipe(Effect.provide(Layer.merge(NodeCrypto.layer, NodeServices.layer))),
  );
});
