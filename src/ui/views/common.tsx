import type { ReactNode } from "react";

export function Loading({ label }: { label?: string }) {
  return (
    <div className="loading" role="status" aria-label={label ?? "Loading"}>
      <div className="spinner" aria-hidden />
      {label && <div className="muted small">{label}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : String(error);
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return (
    <div className="empty" role="alert">
      <div>Couldn't load this page.</div>
      {/* The raw error stays out of the way: hover for it, or check the console. */}
      <div className="muted small" title={msg}>
        {offline ? "You're offline. It loads again when the connection is back." : "Apple Music didn't answer. Try again in a moment."}
      </div>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function PageTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-title">
      <h1>{children}</h1>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
