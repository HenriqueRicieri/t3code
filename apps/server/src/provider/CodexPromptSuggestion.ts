import {
  isProviderAvailable,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts/server";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PromptSuggestionTurn } from "@t3tools/provider-core/server/driver";
import { PROMPT_SUGGESTION_INSTRUCTION } from "@t3tools/provider-core/server/promptSuggestion";
import { causeErrorTag } from "@t3tools/shared/observability";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import type * as CodexSampleUsage from "../usage/CodexSampleUsage.ts";

const DEFAULT_MAX_TURNS = 4;
const OLDER_USER_MAX_CHARS = 600;
const OLDER_ASSISTANT_MAX_CHARS = 800;
const OLDER_ASSISTANT_HEAD_CHARS = 200;
const LATEST_USER_MAX_CHARS = 1_500;
const LATEST_ASSISTANT_MAX_CHARS = 2_200;
const LATEST_ASSISTANT_HEAD_CHARS = 500;
const TRUNCATION_MARKER = "\n...\n";
const SAMPLE_TIMEOUT = "20 seconds";
const RATE_LIMIT_PATTERN =
  /(?:usage|rate)[\s_-]*limit|429|quota|too many requests|subscription_sharing_usage_limit_exceeded/i;

const CodexThreadSampleResponse = Schema.Struct({ text: Schema.NullOr(Schema.String) });
const decodeCodexThreadSampleResponse = Schema.decodeUnknownEffect(CodexThreadSampleResponse);

export interface CodexPromptSuggestionClientLike<RequestError = never> {
  readonly raw: {
    readonly request: (
      method: string,
      params: Record<string, unknown>,
    ) => Effect.Effect<unknown, RequestError>;
  };
  readonly request: (
    method: "thread/unsubscribe",
    params: { readonly threadId: string },
  ) => Effect.Effect<unknown, RequestError>;
}

/** Prefer a current mini model to minimize cost/latency, then the default, then any current model. */
export function selectCodexPromptSuggestionModel(
  models: ReadonlyArray<ServerProviderModel>,
): string | null {
  const listed = models.filter((model) => !model.isCustom);
  const pool = listed.length > 0 ? listed : models;
  return (
    pool.find((model) => !model.isLegacy && /(?:^|-)mini(?:$|-)/i.test(model.slug))?.slug ??
    pool.find((model) => model.isDefault)?.slug ??
    pool.find((model) => !model.isLegacy)?.slug ??
    pool[0]?.slug ??
    null
  );
}

/** Returns true only when Codex is ready to run and has quota remaining for prompt suggestions. */
export function isCodexPromptSuggestionAvailable(
  snapshot: ServerProvider,
  now: number,
  model: string | null,
): boolean {
  if (
    !snapshot.enabled ||
    !snapshot.installed ||
    snapshot.auth.status === "unauthenticated" ||
    !isProviderAvailable(snapshot) ||
    snapshot.status === "error"
  ) {
    return false;
  }
  return (
    exhaustedUsageWindow(snapshot, now, model) === undefined &&
    exhaustedUsageWindow(snapshot, now, null) === undefined
  );
}

function truncateTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - TRUNCATION_MARKER.length);
  return `${TRUNCATION_MARKER}${text.slice(text.length - keep)}`;
}

function truncateHeadAndTail(text: string, maxChars: number, headChars: number): string {
  if (text.length <= maxChars) return text;
  const tailChars = Math.max(0, maxChars - headChars - TRUNCATION_MARKER.length);
  return `${text.slice(0, headChars)}${TRUNCATION_MARKER}${text.slice(text.length - tailChars)}`;
}

/** Extracts recent completed user/assistant turn pairs from a thread's stored messages. */
export function buildCodexPromptSuggestionTurns(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  options?: { readonly maxTurns?: number },
): ReadonlyArray<PromptSuggestionTurn> {
  const maxTurns = options?.maxTurns ?? DEFAULT_MAX_TURNS;
  if (maxTurns <= 0) return [];

  const relevant = messages.filter(
    (message) =>
      (message.role === "user" || message.role === "assistant") &&
      !message.streaming &&
      message.workflowScript !== true &&
      message.idleCompaction === undefined &&
      message.notification === undefined &&
      message.delegatedCompletion === undefined &&
      message.text.trim().length > 0,
  );

  const pairs: Array<PromptSuggestionTurn> = [];
  let userParts: Array<string> = [];
  let assistantParts: Array<string> = [];

  const flushPair = () => {
    if (userParts.length > 0 && assistantParts.length > 0) {
      pairs.push({
        user: userParts.join("\n\n"),
        assistant: assistantParts.join("\n\n"),
      });
    }
    userParts = [];
    assistantParts = [];
  };

  for (const message of relevant) {
    const text = message.text.trim();
    if (message.role === "user") {
      if (assistantParts.length > 0) {
        flushPair();
      }
      userParts.push(text);
    } else if (userParts.length > 0) {
      assistantParts.push(text);
    }
  }
  flushPair();

  const recent = pairs.slice(-maxTurns);
  return recent.map((pair, index) => {
    const isLatest = index === recent.length - 1;
    return isLatest
      ? {
          user: truncateTail(pair.user, LATEST_USER_MAX_CHARS),
          assistant: truncateHeadAndTail(
            pair.assistant,
            LATEST_ASSISTANT_MAX_CHARS,
            LATEST_ASSISTANT_HEAD_CHARS,
          ),
        }
      : {
          user: truncateTail(pair.user, OLDER_USER_MAX_CHARS),
          assistant: truncateHeadAndTail(
            pair.assistant,
            OLDER_ASSISTANT_MAX_CHARS,
            OLDER_ASSISTANT_HEAD_CHARS,
          ),
        };
  });
}

/** Builds a temporary Codex rollout JSONL preserving message roles for `thread/sample`. */
export function buildSyntheticCodexRollout(input: {
  readonly threadId: string;
  readonly timestamp: string;
  readonly cwd: string;
  readonly turns: ReadonlyArray<PromptSuggestionTurn>;
  readonly turnIds: ReadonlyArray<string>;
}): { readonly jsonl: string; readonly expectedTurnId: string } {
  const row = (type: string, payload: unknown) => ({
    timestamp: input.timestamp,
    type,
    payload,
  });
  const rows: Array<unknown> = [
    row("session_meta", {
      id: input.threadId,
      timestamp: input.timestamp,
      cwd: input.cwd,
      originator: "t3_prompt_suggestion",
      cli_version: "0.0.0",
      source: "cli",
      model_provider: "openai",
      history_mode: "legacy",
    }),
  ];
  let expectedTurnId = "";
  for (let index = 0; index < input.turns.length; index++) {
    const turn = input.turns[index]!;
    expectedTurnId = input.turnIds[index]!;
    rows.push(
      row("event_msg", { type: "task_started", turn_id: expectedTurnId }),
      row("response_item", {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: turn.user }],
      }),
      row("response_item", {
        type: "message",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: turn.assistant }],
      }),
      row("event_msg", {
        type: "task_complete",
        turn_id: expectedTurnId,
        last_agent_message: turn.assistant,
      }),
    );
  }
  return {
    jsonl: rows.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
    expectedTurnId,
  };
}

export function isCodexRateLimitCause(cause: Cause.Cause<unknown>): boolean {
  const pretty = Cause.pretty(cause);
  if (RATE_LIMIT_PATTERN.test(pretty)) return true;
  const squashed = Cause.squash(cause);
  if (typeof squashed === "string") return RATE_LIMIT_PATTERN.test(squashed);
  if (squashed instanceof Error) return RATE_LIMIT_PATTERN.test(squashed.message);
  if (typeof squashed === "object" && squashed !== null && "message" in squashed) {
    const message = (squashed as { readonly message?: unknown }).message;
    if (typeof message === "string") return RATE_LIMIT_PATTERN.test(message);
  }
  return false;
}

export function makeCodexPromptSuggestionSampler<ClientError, RequestError>(input: {
  readonly instanceId: ProviderInstanceId;
  readonly getSnapshot: Effect.Effect<ServerProvider>;
  readonly refreshSnapshot?: Effect.Effect<unknown>;
  readonly sampleUsage: CodexSampleUsage.CodexSampleUsage["Service"];
  readonly withClient: <A, E>(
    use: (opened: {
      readonly client: CodexPromptSuggestionClientLike<RequestError>;
    }) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ClientError>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly pathService: Path.Path;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly fallbackCwd?: string;
}): (request: {
  readonly cwd: string;
  readonly turns: ReadonlyArray<PromptSuggestionTurn>;
}) => Effect.Effect<string | null> {
  const refreshIfRateLimited = (cause: Cause.Cause<unknown>) => {
    if (input.refreshSnapshot === undefined || !isCodexRateLimitCause(cause)) {
      return Effect.void;
    }
    return input.refreshSnapshot.pipe(
      Effect.ignoreCause({ log: false }),
      Effect.forkDetach,
      Effect.asVoid,
    );
  };

  return (request) =>
    Effect.gen(function* () {
      if (request.turns.length === 0) return null;

      const snapshot = yield* input.getSnapshot;
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const model = selectCodexPromptSuggestionModel(snapshot.models);
      if (!isCodexPromptSuggestionAvailable(snapshot, now, model)) {
        return null;
      }

      const cwdExists =
        request.cwd.length > 0 &&
        (yield* input.fileSystem.exists(request.cwd).pipe(Effect.orElseSucceed(() => false)));
      const effectiveCwd = cwdExists ? request.cwd : (input.fallbackCwd ?? process.cwd());

      const rawDir = yield* input.fileSystem.makeTempDirectoryScoped({
        prefix: "t3-codex-suggestion-",
      });
      const dir = yield* input.fileSystem.realPath(rawDir).pipe(Effect.orElseSucceed(() => rawDir));
      const syntheticThreadId = yield* input.random.uuidV4();
      const turnIds = yield* Effect.forEach(request.turns, () => input.random.uuidV4());
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      const { jsonl, expectedTurnId } = buildSyntheticCodexRollout({
        threadId: syntheticThreadId,
        timestamp,
        cwd: effectiveCwd,
        turns: request.turns,
        turnIds,
      });
      const rolloutFile = input.pathService.join(
        dir,
        `rollout-2026-01-01T00-00-00-${syntheticThreadId}.jsonl`,
      );
      yield* input.fileSystem.writeFileString(rolloutFile, jsonl);

      const sampleExit = yield* input.withClient(({ client }) =>
        Effect.gen(function* () {
          yield* client.raw.request("thread/resume", {
            threadId: syntheticThreadId,
            path: rolloutFile,
            cwd: effectiveCwd,
            ...(model !== null ? { model } : {}),
            sandbox: "read-only",
            approvalPolicy: "never",
          });
          // Capture thread/sample failures inside use so RcMap does not kill or retry the helper.
          return yield* Effect.exit(
            client.raw.request("thread/sample", {
              threadId: syntheticThreadId,
              expectedTurnId,
              turnTrigger: "automation",
              prompt: PROMPT_SUGGESTION_INSTRUCTION,
              effort: "low",
            }),
          ).pipe(
            Effect.ensuring(
              client
                .request("thread/unsubscribe", { threadId: syntheticThreadId })
                .pipe(Effect.ignore),
            ),
          );
        }),
      );

      if (Exit.isFailure(sampleExit)) {
        yield* Effect.logDebug("orchestration-v2.codex-cross-provider-prompt-suggestion-failed", {
          error: causeErrorTag(sampleExit.cause),
        });
        yield* refreshIfRateLimited(sampleExit.cause);
        return null;
      }

      yield* input.sampleUsage
        .record({
          instanceId: input.instanceId,
          nativeThreadId: syntheticThreadId,
          nativeTurnId: expectedTurnId,
          model: model ?? "",
          serviceTier: undefined,
          response: sampleExit.value,
        })
        .pipe(
          Effect.catchTags({
            CodexSampleUsageWriteError: (error) =>
              Effect.logWarning("orchestration-v2.codex-sample-usage-write-failed", {
                error,
              }),
          }),
        );
      return (yield* decodeCodexThreadSampleResponse(sampleExit.value)).text;
    }).pipe(
      Effect.scoped,
      Effect.timeout(SAMPLE_TIMEOUT),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logDebug("orchestration-v2.codex-cross-provider-prompt-suggestion-failed", {
              error: causeErrorTag(cause),
            }).pipe(Effect.andThen(refreshIfRateLimited(cause)), Effect.as(null)),
      ),
    );
}
