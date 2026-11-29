import type { ReactNode, RefObject } from "react";

export interface AppHeaderProps {
  contextLabel: string;
  actionLabel?: string;
  actionRef?: RefObject<HTMLButtonElement | null>;
  onAction?: () => void;
  rightSlot?: ReactNode;
}

export function AppHeader({
  contextLabel,
  actionLabel,
  actionRef,
  onAction,
  rightSlot,
}: AppHeaderProps) {
  return (
    <header className="app-header">
      <div className="app-header-left">
        <span className="brand app-header-brand">
          <span className="brand-mark" aria-hidden="true" />
          DevLearn
        </span>
        <span className="app-header-divider" aria-hidden="true" />
        <span className="app-header-crumb" title={contextLabel}>{contextLabel}</span>
      </div>
      <div className="app-header-actions">
        {rightSlot}
        {actionLabel && onAction && (
          <button type="button" className="app-header-back" ref={actionRef} onClick={onAction}>
            {actionLabel}
          </button>
        )}
      </div>
    </header>
  );
}
