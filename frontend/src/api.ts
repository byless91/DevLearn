let csrf = typeof sessionStorage !== "undefined" ? (sessionStorage.getItem("devlearn.csrf") ?? "") : "";
export const authorizationRejected = "devlearn:authorization-rejected";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_BLOB_TIMEOUT_MS = 35_000;
const FALLBACK_BUNDLE_FILENAME = "zone-bundle.devlearn-zone.zip";

export interface ApiOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function errorMessage(cause: unknown, fallback = "操作失败，请稍后重试。"): string {
  if (cause instanceof Error) {
    const cleaned = cause.message.replace(/^Error:\s*/i, "").trim();
    return cleaned || fallback;
  }
  if (typeof cause === "string") {
    const cleaned = cause.replace(/^Error:\s*/i, "").trim();
    return cleaned || fallback;
  }
  return fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function parseJsonBody(rawText: string, status: number) {
  try {
    return rawText ? JSON.parse(rawText) : {};
  } catch {
    throw new ApiError(`本地服务返回了异常响应（HTTP ${status}），请稍后重试。`, status);
  }
}

function throwApiFailure(path: string, status: number, result: unknown): never {
  const message =
    isRecord(result) && typeof result.detail === "string"
      ? result.detail
      : "请求参数无效";
  if (status === 403 && message === "本机授权无效" && path !== "/health" && path !== "/pair") {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(authorizationRejected));
    }
  }
  throw new ApiError(message, status);
}

async function withTimeout<T>(
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const signal = externalSignal ? AbortSignal.any([externalSignal, controller.signal]) : controller.signal;
  let timedOut = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : undefined;
  try {
    return await task(signal);
  } catch (cause) {
    if (cause instanceof ApiError) throw cause;
    if (timedOut || (cause instanceof Error && cause.name === "AbortError")) {
      throw new ApiError("请求超时，请检查本地服务是否正常响应后重试。", 408);
    }
    throw new ApiError("无法连接本地服务，请确认服务仍在运行后重试。", 0);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function api(
  path: string,
  data?: unknown,
  method: "POST" | "PUT" | "DELETE" = "POST",
  options?: ApiOptions,
) {
  const { response, rawText } = await withTimeout(
    options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options?.signal,
    async (signal) => {
      const response = await fetch(
        "/api" + path,
        data === undefined
          ? { signal }
          : {
              method,
              headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
              body: JSON.stringify(data),
              signal,
            },
      );
      return { response, rawText: await response.text() };
    },
  );
  const result = parseJsonBody(rawText, response.status);
  if (!response.ok) {
    throwApiFailure(path, response.status, result);
  }
  if (path === "/health" && isRecord(result) && typeof result.csrf === "string") {
    csrf = result.csrf;
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem("devlearn.csrf", csrf);
    }
  }
  return result;
}

export async function pair(code: string) {
  csrf = (await api("/pair", { code })).csrf;
  if (typeof sessionStorage !== "undefined") {
    sessionStorage.setItem("devlearn.csrf", csrf);
  }
}

function parseDownloadFilename(header: string | null): string {
  if (!header) return FALLBACK_BUNDLE_FILENAME;
  const quoted = header.match(/filename\s*=\s*"([^"]+)"/i);
  const raw = quoted?.[1] ?? header.match(/filename\s*=\s*([^;\s]+)/i)?.[1] ?? "";
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").replace(/[\\/:*?"<>|\r\n]+/g, "");
  return cleaned || FALLBACK_BUNDLE_FILENAME;
}

export async function apiBlob(
  path: string,
  data?: unknown,
  options?: ApiOptions,
): Promise<{ blob: Blob; filename: string }> {
  return withTimeout(
    options?.timeoutMs ?? DEFAULT_BLOB_TIMEOUT_MS,
    options?.signal,
    async (signal) => {
      const headers: Record<string, string> = { "X-CSRF-Token": csrf };
      const init: RequestInit = { method: "POST", headers, signal };
      if (data !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(data);
      }
      const response = await fetch("/api" + path, init);
      if (!response.ok) {
        const result = parseJsonBody(await response.text(), response.status);
        throwApiFailure(path, response.status, result);
      }
      const blob = await response.blob();
      const filename = parseDownloadFilename(response.headers.get("Content-Disposition"));
      return { blob, filename };
    },
  );
}

export async function apiUploadBinary(
  path: string,
  body: Blob | ArrayBuffer,
  options?: ApiOptions & { contentType?: string },
) {
  const { response, rawText } = await withTimeout(
    options?.timeoutMs ?? DEFAULT_BLOB_TIMEOUT_MS,
    options?.signal,
    async (signal) => {
      const response = await fetch("/api" + path, {
        method: "POST",
        headers: {
          "Content-Type": options?.contentType ?? "application/zip",
          "X-CSRF-Token": csrf,
        },
        body,
        signal,
      });
      return { response, rawText: await response.text() };
    },
  );
  const result = parseJsonBody(rawText, response.status);
  if (!response.ok) {
    throwApiFailure(path, response.status, result);
  }
  return result;
}
