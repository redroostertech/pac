import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Generic error boundary so a thrown render error in one section doesn't
 * unmount the whole renderer (the white-screen failure mode). Wrap any
 * subtree where a render-time crash should degrade locally instead of
 * tearing down the app.
 *
 * Keep this dumb and dependency-free — the only thing it does is catch,
 * log, and render a recovery affordance. The actual UI for the fallback is
 * passed in via `fallback` so each call site can match its own visual
 * language (e.g. the agents panel renders a tighter card than a full page).
 */

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Optional human label included in the default fallback + console log. */
  label?: string;
  /**
   * Custom fallback. Receives the caught error + a `reset` function the
   * fallback can wire to a "Try again" button. If omitted, a minimal
   * inline default is rendered.
   */
  fallback?: (info: { error: Error; reset: () => void; label?: string }) => ReactNode;
  /** Optional side-channel hook for telemetry / Sentry / etc. */
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const label = this.props.label ?? 'ErrorBoundary';
    // eslint-disable-next-line no-console
    console.error(`[${label}] caught render error:`, error, info.componentStack);
    this.props.onError?.(error, info);
  }

  reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    if (this.state.error) {
      if (this.props.fallback) {
        return this.props.fallback({
          error: this.state.error,
          reset: this.reset,
          label: this.props.label,
        });
      }
      return (
        <div className="rounded-md border border-danger/40 bg-danger/5 p-4 text-sm text-fg">
          <div className="font-medium text-danger">
            {this.props.label ? `${this.props.label} crashed` : 'Something went wrong'}
          </div>
          <div className="mt-1 font-mono text-[11px] text-fg-muted break-all">
            {this.state.error.message}
          </div>
          <button
            type="button"
            onClick={this.reset}
            className="mt-3 inline-flex items-center rounded-md border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-hover"
          >
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
