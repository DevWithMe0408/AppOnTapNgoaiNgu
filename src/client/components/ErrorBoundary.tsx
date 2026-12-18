import React from 'react';
import { AlertOctagon, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="bg-white border-2 border-rose-300 rounded-3xl max-w-lg w-full p-7 shadow-lg space-y-4">
            <div className="flex items-center gap-3 text-rose-700">
              <AlertOctagon className="w-7 h-7 shrink-0" />
              <h1 className="text-lg font-bold">
                Giao diện gặp lỗi ngoài ý muốn
              </h1>
            </div>
            <p className="text-xs font-mono bg-rose-50 border border-rose-200 text-rose-900 rounded-xl p-3 break-words">
              {this.state.error.message}
            </p>
            <p className="text-xs text-slate-600">
              Dữ liệu học tập SQLite của bạn vẫn an toàn 100%. Nhấn nút bên dưới để khôi phục lại giao diện.
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                window.location.reload();
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Tải lại ứng dụng
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
