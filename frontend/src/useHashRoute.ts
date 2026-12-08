import { useCallback, useEffect, useRef, useState } from "react";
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

export interface UseHashRouteResult {
  route: HashRoute;
  hasExplicitHash: boolean;
  navigate: (next: HashRoute, options?: NavigateOptions) => void;
}

export function useHashRoute(initialFallback: HashRoute): UseHashRouteResult {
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
        window.history.replaceState(null, "", targetHash);
      } else {
        window.history.pushState(null, "", targetHash);
      }
    }
    if (!sameHashRoute(routeRef.current, next)) {
      routeRef.current = next;
      setRoute(next);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromLocation = () => {
      const parsed = parseHashRoute(window.location.hash) ?? fallbackRef.current;
      if (!sameHashRoute(routeRef.current, parsed)) {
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
  }, []);

  return {
    route,
    hasExplicitHash: initial.hasExplicitHash,
    navigate,
  };
}
