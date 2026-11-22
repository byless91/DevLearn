let csrf = sessionStorage.getItem("devlearn.csrf") ?? "";
export async function api(path: string, data?: unknown) {
  const response = await fetch(
    "/api" + path,
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(data),
        },
  );
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      typeof result.detail === "string" ? result.detail : "请求参数无效",
    );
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
