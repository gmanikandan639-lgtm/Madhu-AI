import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'An unexpected error occurred.' };
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string; path?: string };
        if (parsed.error) {
          friendly = `Database access notice (${parsed.operationType || 'operation'} on ${parsed.path || 'record'}): ${parsed.error}`;
        }
      } catch {
        // plain string message
      }

      return (
        <div className="min-h-screen flex items-center justify-center madhu-cyber-canvas p-6">
          <div className="max-w-md w-full rounded-xl border border-neutral-200 dark:border-white/12 madhu-glass madhu-accent-top p-6 space-y-4 overflow-hidden">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 font-display">
              Something interrupted Madhu
            </h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-300 leading-relaxed break-words">
              {friendly}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="px-4 py-2 text-sm font-semibold rounded-lg madhu-btn-primary"
            >
              Recover Workspace
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
