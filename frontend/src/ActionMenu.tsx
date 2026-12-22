import { useEffect, useState, type ReactNode, type Ref } from "react";

export function useDesktop() {
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 851px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 851px)");
    const sync = () => setDesktop(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return desktop;
}

// Native disclosure: Tab follows the buttons in document order, Escape returns to the summary.
export function ActionMenu({ label, children, text, triggerRef }: {
  label: string; children: ReactNode; text?: string; triggerRef?: Ref<HTMLElement>;
}) {
  return (
    <details className={"action-menu" + (text ? " action-menu-labeled" : "")}
      onToggle={event => {
        const menu = event.currentTarget;
        if (menu.open) menu.dataset.above = String(menu.getBoundingClientRect().bottom + 166 > innerHeight);
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}>
      <summary ref={triggerRef} title={label} aria-label={label}>{text ?? "•••"}</summary>
      <div onClick={event => {
        const menu = event.currentTarget.closest("details");
        if (menu && (event.target as Element).closest("button")) {
          menu.open = false;
          menu.querySelector("summary")?.focus();
        }
      }}>{children}</div>
    </details>
  );
}
