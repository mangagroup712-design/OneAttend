import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  detail: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', detail: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let message = error.message || '予期しないエラーが発生しました。';
    let detail = '';
    try {
      const parsed = JSON.parse(error.message) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed && parsed.error) {
        message = parsed.error.includes('permission') || parsed.error.includes('insufficient')
          ? 'アクセス権限が不足しているため操作を完了できませんでした。'
          : parsed.error;
        detail = `${parsed.operationType ?? ''} ${parsed.path ?? ''}`.trim();
      }
    } catch {
      // Plain error string
    }
    return { hasError: true, message, detail };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="oa-page items-center justify-center p-6">
          <div className="relative z-10 max-w-md w-full oa-surface p-6 space-y-4">
            <div className="flex items-center gap-3 text-[color:var(--error)]">
              <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
              <h1 className="text-base font-semibold text-[color:var(--ink)]">
                エラーが発生しました
              </h1>
            </div>
            <p className="text-sm text-[color:var(--moss)] leading-relaxed">{this.state.message}</p>
            {this.state.detail && (
              <p className="text-xs font-mono text-[color:color-mix(in_srgb,var(--ink)_55%,transparent)] break-all">
                {this.state.detail}
              </p>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="oa-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              画面を再読み込み
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
