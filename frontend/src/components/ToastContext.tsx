import { createContext, useCallback, useContext, useState } from "react";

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

  const notify = useCallback((message: string, kind: "info" | "ok" | "err" = "info") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3500);
  }, []);

  return (
    <UiContext.Provider value={{ notify, globalLoading, setGlobalLoading }}>
      {globalLoading && (
        <div className="top-loader">
          <div className="top-loader-bar" />
        </div>
      )}
      {children}
      <div className="toast-stack">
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

