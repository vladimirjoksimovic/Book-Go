import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Došlo je do greške pri učitavanju podataka.',
    };
  }

  componentDidCatch(error: Error): void {
    console.error('Admin ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#f4f7f5] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-[#dfe7e2] rounded-2xl p-6 text-center">
            <h2 className="font-display font-extrabold text-lg text-[#0d261c] mb-2">
              Greška pri učitavanju Admin panela
            </h2>
            <p className="text-sm text-[#5a6b63] mb-5">
              Proverite da li ste prijavljeni sa ovlašćenim Google nalogom i pokušajte ponovo.
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                this.props.onReset?.();
              }}
              className="inline-flex items-center justify-center bg-[#0d261c] hover:bg-[#153a2b] text-[#ffd43b] px-5 py-2.5 rounded-xl font-bold text-sm cursor-pointer"
            >
              Pokušaj ponovo
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
