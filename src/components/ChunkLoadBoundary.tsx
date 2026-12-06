import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface WorkspaceSuspenseFallbackProps {
  title?: string;
  subtitle?: string;
}

export const WorkspaceSuspenseFallback: React.FC<WorkspaceSuspenseFallbackProps> = ({
  title = 'Preparing Atelier Workspace',
  subtitle = 'Loading requested module securely…',
}) => {
  return (
    <div
      className="max-w-3xl mx-auto px-6 py-24 flex flex-col items-center justify-center text-center"
      role="status"
      aria-live="polite"
    >
      <div className="relative w-12 h-12 mb-5 flex items-center justify-center">
        <div className="absolute inset-0 rounded-full border-2 border-[#221C16]/10" />
        <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-[#C5A059] border-r-[#8B4513]/60 animate-spin" />
        <div className="w-2 h-2 rounded-full bg-[#C5A059]" />
      </div>
      <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-[#16120E]">
        {title}
      </h2>
      <p className="mt-1.5 text-xs text-[#5C4D3E] max-w-sm">
        {subtitle}
      </p>
    </div>
  );
};

interface ChunkLoadErrorBoundaryProps {
  resetKey: string;
  sectionLabel?: string;
  onRetry?: () => void;
  children: React.ReactNode;
}

interface ChunkLoadErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ChunkLoadErrorBoundary extends React.Component<
  ChunkLoadErrorBoundaryProps,
  ChunkLoadErrorBoundaryState
> {
  constructor(props: ChunkLoadErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ChunkLoadErrorBoundaryState {
    const message =
      error instanceof Error && error.message
        ? error.message
        : typeof error === 'string' && error.trim()
        ? error.trim()
        : 'Unable to load the requested view module.';
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    console.error('[ChunkLoadErrorBoundary] Lazy module load failed:', error, errorInfo.componentStack);
  }

  componentDidUpdate(prevProps: ChunkLoadErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
      // Also bump parent retry nonce so React.lazy discards any cached rejected promise
      this.props.onRetry?.();
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onRetry?.();
  };

  render() {
    if (this.state.hasError) {
      const label = this.props.sectionLabel || 'this workspace';
      return (
        <div className="max-w-xl mx-auto px-6 py-20" role="alert" aria-live="assertive">
          <div className="bg-white border border-[#221C16]/15 rounded-xl p-8 text-center shadow-sm">
            <div className="w-11 h-11 mx-auto mb-4 rounded-full bg-[#FAF7F2] border border-[#C5A059]/40 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5 text-[#8B4513]" />
            </div>
            <h2 className="text-sm font-semibold uppercase tracking-[0.15em] text-[#16120E]">
              Could Not Load {label}
            </h2>
            <p className="mt-2 text-xs text-[#5C4D3E] leading-relaxed">
              A temporary network interruption or a recent platform update prevented this module from loading.
            </p>
            {this.state.errorMessage && (
              <p className="mt-2 text-[11px] font-mono text-[#5C4D3E]/80 bg-[#FAF7F2] border border-[#221C16]/10 rounded px-3 py-1.5 break-words">
                {this.state.errorMessage}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#FAF7F2] bg-[#16120E] hover:bg-[#2E261E] rounded transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#C5A059]" />
                Retry Loading View
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-[#16120E] bg-[#FAF7F2] hover:bg-[#EBE4D5] border border-[#221C16]/20 rounded transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#8B4513]" />
                Refresh Page
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
