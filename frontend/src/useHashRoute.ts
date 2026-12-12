import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  formatHashRoute,
  parseHashRoute,
  sameHashRoute,
  type HashRoute,
} from "./hashRoute";

export {
  extractAutoPairCode,
  formatHashRoute,
  parseHashRoute,
  sameHashRoute,
  VALID_LESSON_TABS,
  type HashRoute,
  type LessonTab,
} from "./hashRoute";

export interface NavigateOptions {
  replace?: boolean;
}

type Action = () => void;
type Save = () => Promise<string | undefined>;
export type EditGuard = { current: Save | null };

export function useUnsavedEdits(guard: EditGuard, dirty: boolean, busy: boolean, save: Save) {
  useLayoutEffect(() => {
    if (!dirty) return;
    guard.current = busy ? async () => "操作进行中，请稍后重试。" : save;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      guard.current = null;
      window.removeEventListener("beforeunload", warn);
    };
  }, [guard, dirty, busy, save]);
}

export function useHashRoute(initialFallback: HashRoute) {
  const guard = useRef<Save | null>(null);
  const [pending, setPending] = useState<Action>();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const requestLeave = useCallback((action: Action) => {
    if (!guard.current) return action();
    setPending((prev: Action | undefined) => prev ?? action);
  }, []);

  async function decide(choice: "save" | "discard" | "stay") {
    if (saving || !pending) return;
    if (choice === "save" && guard.current) {
      setSaving(true);
      const message = await guard.current();
      setSaving(false);
      if (message) {
        setFailure(message);
        return;
      }
    }
    setFailure("");
    setPending(undefined);
    if (choice !== "stay") pending();
  }

  const position = useRef<number>(window.history.state?.devlearnIndex ?? 0);
  const fallbackRef = useRef(initialFallback);
  fallbackRef.current = initialFallback;

  const [initial] = useState(() => {
    const parsed = typeof window !== "undefined" ? parseHashRoute(window.location.hash) : null;
    return {
      route: parsed ?? initialFallback,
      hasExplicitHash: parsed !== null,
    };
  });

  const [route, setRoute] = useState<HashRoute>(initial.route);
  const routeRef = useRef<HashRoute>(initial.route);
  routeRef.current = route;

  const navigate = useCallback((next: HashRoute, options?: NavigateOptions) => {
    const targetHash = formatHashRoute(next);
    if (typeof window !== "undefined" && window.location.hash !== targetHash) {
      if (options?.replace) {
        window.history.replaceState({ devlearnIndex: position.current }, "", targetHash);
      } else {
        window.history.pushState({ devlearnIndex: ++position.current }, "", targetHash);
      }
    }
    if (!sameHashRoute(routeRef.current, next)) {
      routeRef.current = next;
      setRoute(next);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // Restore the original entry before asking. Replaying the exact delta preserves forward history.
    const stamp = () => history.replaceState({ ...history.state, devlearnIndex: position.current }, "");
    stamp();
    let restoring = false;
    let approved: number | undefined;
    const syncFromLocation = () => {
      const parsed = parseHashRoute(window.location.hash) ?? fallbackRef.current;
      const index = history.state?.devlearnIndex ?? position.current + 1;
      if (restoring) {
        if (index === position.current) restoring = false;
        return;
      }
      const changed = !sameHashRoute(routeRef.current, parsed);
      if (changed && guard.current && approved !== index && index !== position.current) {
        const delta = index - position.current;
        restoring = true;
        history.go(-delta);
        requestLeave(() => {
          approved = index;
          history.go(delta);
        });
        return;
      }
      approved = undefined;
      position.current = index;
      if (history.state?.devlearnIndex == null) stamp();
      if (changed) {
        routeRef.current = parsed;
        setRoute(parsed);
      }
    };
    window.addEventListener("popstate", syncFromLocation);
    window.addEventListener("hashchange", syncFromLocation);
    return () => {
      window.removeEventListener("popstate", syncFromLocation);
      window.removeEventListener("hashchange", syncFromLocation);
    };
  }, [requestLeave]);

  return {
    guard, requestLeave, confirming: Boolean(pending), saving, failure, decide,
    route,
    hasExplicitHash: initial.hasExplicitHash,
    navigate,
  };
}
