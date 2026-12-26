import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'An unexpected error occurred.' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Uncaught app error:', error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    let friendly = this.state.message;
    try {
      const parsed = JSON.parse(this.state.message) as { error?: string; operationType?: string; path?: string };
      if (parsed?.error) {
        friendly = `Database ${parsed.operationType || 'operation'} failed on ${parsed.path || 'workspace'}: ${parsed.error}`;
      }
    } catch {
      // keep raw message
    }
    return (
      <div className="min-h-screen bg-[#0C0E12] text-[#F3F4F6] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#14171E] border border-[#232833] rounded-xl p-6">
          <div className="flex items-center gap-2.5 text-[#EF4444] mb-3">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h2 className="font-display text-lg font-semibold">Something went wrong</h2>
          </div>
          <p className="text-sm text-[#949DB0] leading-relaxed mb-5 break-words">{friendly}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#E04F3E] hover:bg-[#C84031] text-white rounded-lg transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-4 h-4" />
            Reload Studio
          </button>
        </div>
      </div>
    );
  }
}
