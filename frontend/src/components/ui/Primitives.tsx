import React, { ReactNode } from "react";

export function Card({
  children,
  className = "",
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div className={`card ${className}`.trim()} style={style}>
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = "neutral",
  className = "",
}: {
  children: ReactNode;
  tone?: "neutral" | "ok" | "warn" | "danger";
  className?: string;
}) {
  const toneClass = tone === "neutral" ? "" : `badge-${tone}`;
  return <span className={`badge ${toneClass} ${className}`.trim()}>{children}</span>;
}

export function Button({
  variant = "primary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger";
}) {
  const vClass = variant === "primary" ? "btn" : variant === "secondary" ? "btn btn-secondary" : "btn btn-danger";
  return <button className={`${vClass} ${className}`.trim()} {...props} />;
}

export function Input({ className = "", ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`input ${className}`.trim()} {...props} />;
}

export function Table({
  headers,
  children,
}: {
  headers: string[];
  children: ReactNode;
}) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.86rem" }}>
        <thead>
          <tr style={{ borderBottom: "2px solid var(--border-strong)", textAlign: "left" }}>
            {headers.map((h) => (
              <th key={h} className="mono" style={{ padding: "8px 10px", fontSize: "0.72rem", color: "var(--muted)", textTransform: "uppercase" }}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function FaceCrop({
  src,
  alt,
  size = 112,
  onClick,
}: {
  src?: string | null;
  alt: string;
  size?: number;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      style={{
        width: size,
        height: size,
        borderRadius: "var(--radius)",
        border: "1px solid var(--border-strong)",
        background: "var(--surface-alt)",
        overflow: "hidden",
        flexShrink: 0,
        cursor: onClick ? "pointer" : "default",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {src ? (
        <img src={src} alt={alt} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
      ) : (
        <span className="mono" style={{ fontSize: "0.68rem", color: "var(--muted)" }}>NO CROP</span>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="card" style={{ textAlign: "center", padding: "36px 24px", borderStyle: "dashed", borderColor: "var(--border-strong)" }}>
      <div className="mono" style={{ fontSize: "0.72rem", color: "var(--accent)", marginBottom: 6 }}>NO RECORDS</div>
      <div className="serif" style={{ fontSize: "1.05rem", marginBottom: 6 }}>{title}</div>
      <div style={{ color: "var(--muted)", fontSize: "0.86rem", maxWidth: 460, margin: "0 auto" }}>{description}</div>
      {action && <div style={{ marginTop: 16 }}>{action}</div>}
    </div>
  );
}

export function SkeletonGrid({ count = 8 }: { count?: number }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 14 }}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ height: 170, background: "var(--surface-alt)" }} />
          <div style={{ padding: 12 }}>
            <div style={{ height: 13, width: "72%", background: "var(--surface-alt)", marginBottom: 8 }} />
            <div style={{ height: 10, width: "44%", background: "var(--surface-alt)" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

