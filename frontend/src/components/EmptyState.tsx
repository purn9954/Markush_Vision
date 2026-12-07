import { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div
      className="card"
      style={{
        textAlign: "center",
        padding: "42px 24px",
        borderStyle: "dashed",
        borderColor: "var(--border-strong)",
      }}
    >
      <div className="mono" style={{ fontSize: "0.72rem", color: "var(--accent)", marginBottom: 6 }}>
        NO RECORDS
      </div>
      <div style={{ fontWeight: 600, fontSize: "1rem", marginBottom: 6 }}>{title}</div>
      <div style={{ color: "var(--muted)", fontSize: "0.85rem", maxWidth: 460, margin: "0 auto" }}>
        {description}
      </div>
      {action && <div style={{ marginTop: 16 }}>{action}</div>}
    </div>
  );
}

