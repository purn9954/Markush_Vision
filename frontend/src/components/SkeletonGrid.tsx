export function SkeletonGrid({ count = 8 }: { count?: number }) {
  return (
    <div className="grid">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="person-card" style={{ pointerEvents: "none" }}>
          <div className="skeleton" style={{ height: 180, borderRadius: 0 }} />
          <div className="person-meta">
            <div className="skeleton" style={{ height: 14, width: "70%", marginBottom: 8 }} />
            <div className="skeleton" style={{ height: 11, width: "45%" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

