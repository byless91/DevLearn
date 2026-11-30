let csrf = sessionStorage.getItem("devlearn.csrf") ?? "";
export const authorizationRejected = "devlearn:authorization-rejected";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function api(path: string, data?: unknown, method: "POST" | "PUT" | "DELETE" = "POST") {
  const response = await fetch(
    "/api" + path,
    data === undefined
      ? {}
      : {
          method,
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(data),
        },
  );
  const result = await response.json();
  if (!response.ok) {
    const message = typeof result.detail === "string" ? result.detail : "请求参数无效";
    if (response.status === 403 && message === "本机授权无效" && path !== "/health" && path !== "/pair") {
      window.dispatchEvent(new Event(authorizationRejected));
    }
    throw new ApiError(message, response.status);
  }
  if (path === "/health" && result.csrf) {
    csrf = result.csrf;
    sessionStorage.setItem("devlearn.csrf", csrf);
  }
  return result;
}
export async function pair(code: string) {
  csrf = (await api("/pair", { code })).csrf;
  sessionStorage.setItem("devlearn.csrf", csrf);
}
