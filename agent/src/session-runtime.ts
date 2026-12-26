import { createHash } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { join } from "node:path";
import type {
  AgentSession,
  AgentSessionEvent,
  ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ProviderConfig, Publish, Start } from "./index.js";

export const DEFAULT_MODEL = "deepseek-v4.1-flash";
export const ENDPOINT = "https://docode.cc/v1";

export const DEFAULT_RETRY_SETTINGS = {
  enabled: true,
  maxRetries: 2,
  baseDelayMs: 800,
  maxAgentDelayMs: 4000,
  provider: {
    maxRetries: 0,
    maxRetryDelayMs: 4000,
  },
};

export type ProviderModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;

export interface UsageCounters {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ManagedResourceLoaderOptions {
  root: string;
  settingsManager: SettingsManager;
  systemPrompt: string;
  extensionFactories?: ExtensionFactory[];
}

export interface SessionRuntimeOptions {
  root: string;
  runtime: ModelRuntime;
  model: ProviderModel;
  systemPrompt: string;
  effectiveSystemPrompt?: string;
  settingsManager?: SettingsManager;
  sessionManager?: SessionManager;
  customTools?: ToolDefinition[];
  extensionFactories?: ExtensionFactory[];
}

export interface ObserveRunOptions {
  session: AgentSession;
  model: string;
  prompt: string;
  signal: AbortSignal;
  emit: Publish;
  allowedTools?: string[];
  forbidToolEvents?: boolean;
  onToolEvent?: (
    event: Extract<AgentSessionEvent, { type: "tool_execution_start" | "tool_execution_end" }>,
  ) => Promise<void> | void;
  onCompactionStart?: (
    event: Extract<AgentSessionEvent, { type: "compaction_start" }>,
  ) => Promise<void> | void;
  onCompactionEnd?: (
    event: Extract<AgentSessionEvent, { type: "compaction_end" }>,
  ) => Promise<void> | void;
  buildUsagePayload?: (
    usage: UsageCounters,
    usageSeen: boolean,
  ) => Record<string, unknown> | undefined;
}

export function compactionSettingsForWindow(contextWindow: number) {
  const safeWindow = Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 32768;
  const quarter = Math.round(safeWindow * 0.25);
  return {
    enabled: true,
    reserveTokens: quarter,
    keepRecentTokens: quarter,
  };
}

export function plainKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512) return undefined;
  if (trimmed.startsWith("!") || trimmed.startsWith("$")) return undefined;
  if (/\s/.test(trimmed)) return undefined;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed.charCodeAt(i) <= 0x1f) return undefined;
  }
  return trimmed;
}

const nonPublicV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) nonPublicV4.addSubnet(network, prefix);
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const nonPublicV6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) nonPublicV6.addSubnet(network, prefix, "ipv6");

export async function resolveProviderAddresses(
  url: URL,
  resolve: (host: string) => Promise<LookupAddress[]> = (host) => lookup(host, { all: true }),
): Promise<LookupAddress[]> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      !host || host.startsWith(".") || host.endsWith(".") || host.includes("..") ||
      [".localhost", ".local", ".internal"].some((suffix) => host.endsWith(suffix))) {
    throw new Error("provider_network");
  }
  if (host === "::1") return [{ address: "::1", family: 6 }];
  if (host === "127.0.0.1") return [{ address: "127.0.0.1", family: 4 }];
  if (host === "localhost") return [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }];
  const family = isIP(host);
  const addresses = family ? [{ address: host, family }] : await resolve(host);
  if (!addresses.length || addresses.some(({ address, family }) => {
    if (isIP(address) !== family) return true;
    return family === 4 ? nonPublicV4.check(address) :
      !publicV6.check(address, "ipv6") || nonPublicV6.check(address, "ipv6");
  })) throw new Error("provider_network");
  return addresses;
}

function providerTransport(baseUrl: string) {
  const url = new URL(baseUrl);
  // Resolve the HTTP client already bundled with the locked Pi SDK. Keep its dispatcher
  // scoped to this model so library defaults and any system proxies cannot reroute it.
  const sdkRequire = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const undici = sdkRequire("undici") as {
    Agent: new (opts: { connect: { lookup: LookupFunction } }) => { destroy(): Promise<void> };
    fetch: (input: RequestInfo | URL, init: RequestInit & { dispatcher: object }) => Promise<Response>;
  };
  let dispatcher: InstanceType<typeof undici.Agent> | undefined;
  let resolution: Promise<LookupAddress[]> | undefined;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (target.origin !== url.origin || target.username || target.password) throw new Error("provider_network");
    const addresses = await (resolution ??= resolveProviderAddresses(url));
    init?.signal?.throwIfAborted();
    dispatcher ??= new undici.Agent({ connect: { lookup: (host, options, callback) => {
      // Keep the configured DNS name for Host, TLS SNI and certificate verification.
      const records = host === url.hostname
        ? addresses.filter((entry) => !options.family || entry.family === options.family)
        : [];
      if (!records.length) callback(new Error("provider_network"), "");
      else if (options.all) callback(null, records);
      else callback(null, records[0].address, records[0].family);
    } } });
    return undici.fetch(input, { ...init, dispatcher, redirect: "error" });
  };
  return { fetch, close: () => dispatcher?.destroy() };
}

export async function createProviderRuntime(
  root: string,
  cmd: Pick<Start, "modelId" | "providerConfig" | "runtimeKey">,
) {
  const cfg: ProviderConfig = cmd.providerConfig ?? {
    provider: "do-code",
    baseUrl: ENDPOINT,
    modelId: cmd.modelId ?? DEFAULT_MODEL,
    contextWindow: 32768,
    requiresApiKey: true,
  };
  const providerId = cfg.provider?.trim() || "do-code";
  const modelId = (cfg.modelId || cmd.modelId || DEFAULT_MODEL).trim();
  const baseUrl = (cfg.baseUrl || ENDPOINT).trim().replace(/\/+$/, "");
  const contextWindow =
    Number.isFinite(cfg.contextWindow) && cfg.contextWindow >= 4096
      ? Math.round(cfg.contextWindow)
      : 32768;
  if (!modelId || !baseUrl) throw new Error("model_unavailable");

  const key = plainKey(cmd.runtimeKey) ?? (cfg.requiresApiKey ? undefined : "ollama");
  if (!key) throw new Error("missing_credential");
  const configPath = join(root, "models.json");
  await writeFile(configPath, JSON.stringify({
    providers: {
      [providerId]: {
        baseUrl,
        api: "openai-completions",
        apiKey: "$DEVLEARN_RUNTIME_KEY",
        models: [{
          id: modelId,
          input: ["text"],
          reasoning: false,
          contextWindow,
          maxTokens: Math.min(8192, Math.max(4096, Math.floor(contextWindow / 4))),
        }],
      },
    },
  }));
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({
    credentials: {
      read: async () => undefined,
      list: async () => [],
      modify: async () => { throw new Error("credential_store_read_only"); },
      delete: async () => { throw new Error("credential_store_read_only"); },
    },
    modelsPath: configPath,
    allowModelNetwork: false,
  });
  await runtime.setRuntimeApiKey(providerId, key);
  const model = runtime.getModel(providerId, modelId);
  if (!model) throw new Error("model_unavailable");
  const transport = providerTransport(baseUrl);
  const stream = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (target, context, options) => stream(target, context, { ...options, fetch: transport.fetch });
  return { runtime, model, closeTransport: transport.close };
}

export async function learningSession(
  root: string,
  project: string,
  workspace: string,
  packVersion?: string,
  policyScope?: string,
  canonical?: { scope: string; epoch: number; skillVersion?: string },
) {
  const keyInput = canonical
    ? (canonical.skillVersion
      ? [canonical.scope, canonical.epoch, canonical.skillVersion]
      : [canonical.scope, canonical.epoch])
    : (() => {
        const scopeParts = packVersion
          ? [project, workspace, packVersion]
          : [project, workspace];
        return policyScope ? [...scopeParts, policyScope] : scopeParts;
      })();
  const scope = createHash("sha256")
    .update(JSON.stringify(keyInput))
    .digest("hex");
  const dir = join(root, "sessions", scope);
  await mkdir(dir, { recursive: true });
  if (canonical) {
    try {
      const marker = {
        scope: canonical.scope,
        epoch: canonical.epoch,
        ...(canonical.skillVersion ? { skillVersion: canonical.skillVersion } : {}),
      };
      await writeFile(join(dir, "scope.json"), JSON.stringify(marker), "utf8");
    } catch {
      // Metadata marker is best-effort; backend also derives hashes deterministically.
    }
  }
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  return SessionManager.continueRecent(root, dir);
}

export async function createManagedResourceLoader(options: ManagedResourceLoaderOptions) {
  const { DefaultResourceLoader } = await import("@earendil-works/pi-coding-agent");
  const resourceLoader = new DefaultResourceLoader({
    cwd: options.root,
    agentDir: options.root,
    settingsManager: options.settingsManager,
    noExtensions: true,
    noSkills: true,
    noContextFiles: true,
    noThemes: true,
    noPromptTemplates: true,
    systemPrompt: options.systemPrompt,
    appendSystemPrompt: [],
    extensionFactories: options.extensionFactories ?? [],
  });
  await resourceLoader.reload();
  return resourceLoader;
}

export async function sessionRuntime(options: SessionRuntimeOptions) {
  const { createAgentSession, SessionManager, SettingsManager } =
    await import("@earendil-works/pi-coding-agent");
  const settingsManager =
    options.settingsManager ?? SettingsManager.inMemory({ retry: DEFAULT_RETRY_SETTINGS });
  const effectivePrompt = options.effectiveSystemPrompt ?? options.systemPrompt;
  const extensionFactories: ExtensionFactory[] = [
    (pi) => {
      // Pi normally appends cwd. This trusted hook projects the exact per-turn system prompt
      // (including dynamic transient contexts) without persisting them to the .jsonl transcript.
      pi.on("before_agent_start", () => ({ systemPrompt: effectivePrompt }));
    },
    ...(options.extensionFactories ?? []),
  ];
  const resourceLoader = await createManagedResourceLoader({
    root: options.root,
    settingsManager,
    systemPrompt: options.systemPrompt,
    extensionFactories,
  });
  const customTools = options.customTools ?? [];
  return createAgentSession({
    cwd: options.root,
    agentDir: options.root,
    model: options.model,
    modelRuntime: options.runtime,
    settingsManager,
    resourceLoader,
    sessionManager: options.sessionManager ?? SessionManager.inMemory(options.root),
    tools: customTools.map((tool) => tool.name),
    customTools,
    thinkingLevel: "off",
  });
}

export async function withManagedSession(
  cmd: Pick<Start, "modelId" | "providerConfig" | "runtimeKey">,
  create: (
    root: string,
    runtime: ModelRuntime,
    model: ProviderModel,
  ) => Promise<{ session: AgentSession }>,
  run: (session: AgentSession) => Promise<void>,
) {
  const root = process.cwd();
  const { runtime, model, closeTransport } = await createProviderRuntime(root, cmd);
  let session: AgentSession | undefined;
  try {
    ({ session } = await create(root, runtime, model));
    await run(session);
  } finally {
    session?.dispose();
    await closeTransport();
  }
}

export function classifyProviderError(errorMessage: string): string | undefined {
  if (/\b(?:401|403)\b|unauthoriz|invalid[\s_-]?api[\s_-]?key|api.key/i.test(errorMessage)) {
    return "provider_auth";
  }
  if (/\b404\b|model[_\s-]?not[_\s-]?found|does not exist|unknown model/i.test(errorMessage)) {
    return "provider_model";
  }
  if (/\b429\b|rate.?limit|too many requests/i.test(errorMessage)) {
    return "rate_limit";
  }
  if (
    /fetch|network|connection|timeout|timed?\s*out|econnreset|socket|terminated|stream|premature close|other side closed/i.test(
      errorMessage,
    )
  ) {
    return "provider_network";
  }
  return undefined;
}

export async function observeRun(options: ObserveRunOptions) {
  const { session, signal, emit } = options;
  const allowed = options.allowedTools ?? [];
  if (session.getActiveToolNames().some((name) => !allowed.includes(name))) {
    throw new Error("tool_policy");
  }
  if (signal.aborted) throw new Error("cancelled");

  let lastStop = "";
  let errorCode = "provider_error";
  let settled = false;
  let sdkAborted = false;
  let toolViolation = false;
  let textDeltaSeen = false;
  let autoRetryDisabled = false;
  const usage: UsageCounters = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let usageSeen = false;
  const counted = new WeakSet<object>();
  const abort = () => {
    session.abortRetry?.();
    void session.abort();
    queueMicrotask(() => {
      if (signal.aborted) session.abortRetry?.();
    });
  };
  const unsubscribe = session.subscribe(async (event) => {
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    ) {
      const deltaText = event.assistantMessageEvent.delta;
      if (!textDeltaSeen && deltaText.length > 0) {
        textDeltaSeen = true;
        if (session.autoRetryEnabled !== false && typeof session.setAutoRetryEnabled === "function") {
          session.setAutoRetryEnabled(false);
          autoRetryDisabled = true;
        }
      }
      await emit("delta", { text: deltaText });
    }
    if (event.type === "auto_retry_start") {
      const reason = classifyProviderError(event.errorMessage ?? "") ?? "provider_error";
      await emit("retry", {
        stage: "start",
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        reason,
      });
    }
    if (event.type === "auto_retry_end") {
      await emit("retry", {
        stage: "end",
        attempt: event.attempt,
        success: event.success,
      });
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      const message = event.message;
      lastStop = message.stopReason;
      if (message.errorMessage) {
        errorCode = classifyProviderError(message.errorMessage) ?? "provider_error";
      }
      if (message.usage && message.usage.totalTokens > 0 && !counted.has(message)) {
        counted.add(message);
        usageSeen = true;
        for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) {
          usage[k] += message.usage[k];
        }
      }
    }
    if (
      event.type === "tool_execution_start" ||
      event.type === "tool_execution_end"
    ) {
      if (options.forbidToolEvents) {
        toolViolation = true;
        void session.abort();
      } else if (options.onToolEvent) {
        await options.onToolEvent(event);
      }
    }
    if (event.type === "compaction_start" && options.onCompactionStart) {
      await options.onCompactionStart(event);
    }
    if (event.type === "compaction_end" && options.onCompactionEnd) {
      await options.onCompactionEnd(event);
    }
    if (event.type === "agent_settled") {
      settled = true;
      sdkAborted = event.aborted;
    }
  });
  try {
    signal.addEventListener("abort", abort, { once: true });
    await emit("session", {
      piSession: session.sessionId,
      model: options.model,
    });
    await session.prompt(options.prompt);
    await session.waitForIdle();
    if (toolViolation) throw new Error("tool_policy");
    if (signal.aborted || sdkAborted || lastStop === "aborted") throw new Error("cancelled");
    if (!settled || lastStop === "error" || !lastStop) {
      throw new Error(errorCode);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    unsubscribe();
    if (autoRetryDisabled) {
      session.setAutoRetryEnabled?.(true);
    }
    const payload = options.buildUsagePayload
      ? options.buildUsagePayload(usage, usageSeen)
      : (usageSeen ? { usage, cost: null, usageSource: "pi" } : undefined);
    if (payload) await emit("usage", payload);
  }
}
