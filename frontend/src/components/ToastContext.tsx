import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

interface ToastItem {
  id: number;
  message: string;
  kind: "info" | "ok" | "err";
}

interface UiContextValue {
  notify: (message: string, kind?: "info" | "ok" | "err") => void;
  globalLoading: boolean;
  setGlobalLoading: (loading: boolean) => void;
}

const UiContext = createContext<UiContextValue>({
  notify: () => {},
  globalLoading: false,
  setGlobalLoading: () => {},
});

export function UiProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    if (globalLoading) {
      setVisible(true);
      setProgress((prev) => (prev > 5 && prev < 95 ? prev : 6));
      const interval = window.setInterval(() => {
        setProgress((prev) => {
          if (prev >= 94) return 94;
          const step = prev < 40 ? 7 : prev < 75 ? 3 : 1;
          return Math.min(94, prev + step);
        });
      }, 140);
      return () => window.clearInterval(interval);
    } else if (visible) {
      setProgress(100);
      hideTimerRef.current = window.setTimeout(() => {
        setVisible(false);
        setProgress(0);
      }, 320);
    }
  }, [globalLoading, visible]);

  const toastIdRef = useRef(0);

  const notify = useCallback((message: string, kind: "info" | "ok" | "err" = "info") => {
    toastIdRef.current += 1;
    const id = toastIdRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3500);
  }, []);

  return (
    <UiContext.Provider value={{ notify, globalLoading, setGlobalLoading }}>
      {visible && (
        <>
          <div className="top-loader">
            <div className="top-loader-bar" style={{ width: `${progress}%` }} />
          </div>
          <div className="global-progress-pill" aria-live="polite">
            <span className="global-progress-dot" />
            <span>{progress >= 100 ? "DONE · 100%" : `PROCESSING · ${progress}%`}</span>
          </div>
        </>
      )}
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </UiContext.Provider>
  );
}

export function useUi() {
  return useContext(UiContext);
}
