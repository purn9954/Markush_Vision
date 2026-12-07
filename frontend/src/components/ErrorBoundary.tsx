import { Component, ErrorInfo, ReactNode } from "react";

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Markush Vision UI Error:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div className="card panel-accent" style={{ maxWidth: 520, width: "100%" }}>
            <span className="badge failed" style={{ marginBottom: 10 }}>INTERFACE EXCEPTION</span>
            <h2 style={{ margin: "0 0 8px" }}>Something went wrong in this view</h2>
            <p className="mono" style={{ fontSize: "0.78rem", color: "var(--muted)", marginBottom: 16 }}>
              {this.state.error.message}
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  this.setState({ error: null });
                  window.location.href = "/";
                }}
              >
                Return to Dashboard
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => window.location.reload()}
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

