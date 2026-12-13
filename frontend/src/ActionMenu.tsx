import type { ReactNode } from "react";

// Native disclosure: Tab follows the buttons in document order, Escape returns to the summary.
export function ActionMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="action-menu"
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
      <summary title={label} aria-label={label}>•••</summary>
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
