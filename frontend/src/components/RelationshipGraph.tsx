import { useNavigate } from "react-router-dom";
import { LinkedPersonRecord } from "../api";

interface RelationshipGraphProps {
  centerName: string;
  links: LinkedPersonRecord[];
}

export function RelationshipGraph({ centerName, links }: RelationshipGraphProps) {
  const navigate = useNavigate();
  if (links.length === 0) return null;

  const width = 620;
  const height = 240;
  const cx = width / 2;
  const cy = height / 2;
  const radiusX = 205;
  const radiusY = 82;

  return (
    <div
      style={{
        background: "var(--bg-elevated)",
        border: "1px solid var(--border)",
        borderRadius: 4,
        padding: 10,
        marginBottom: 14,
        overflowX: "auto",
      }}
    >
      <div className="mono" style={{ fontSize: "0.68rem", color: "var(--muted)", marginBottom: 6 }}>
        ENTITY RELATIONSHIP GRAPH ({links.length} STORED LINK{links.length === 1 ? "" : "S"})
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", maxWidth: width, height: "auto", display: "block", margin: "0 auto" }}
        role="img"
        aria-label="Related persons relationship graph"
      >
        {links.map((l, idx) => {
          const angle = (idx / links.length) * Math.PI * 2 - Math.PI / 2;
          const nx = cx + Math.cos(angle) * radiusX;
          const ny = cy + Math.sin(angle) * radiusY;
          const midX = (cx + nx) / 2;
          const midY = (cy + ny) / 2;

          return (
            <g key={l.linked_person_id}>
              <line
                x1={cx}
                y1={cy}
                x2={nx}
                y2={ny}
                stroke="var(--border-strong)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              <rect
                x={midX - 34}
                y={midY - 9}
                width="68"
                height="18"
                rx="3"
                fill="var(--surface)"
                stroke="var(--border)"
              />
              <text
                x={midX}
                y={midY + 4}
                textAnchor="middle"
                fill="var(--muted)"
                fontSize="9"
                fontFamily="var(--font-mono)"
              >
                {l.relation.slice(0, 11)}
              </text>
              <g
                style={{ cursor: "pointer" }}
                onClick={() => navigate(`/persons/${l.linked_person_id}`)}
              >
                <rect
                  x={nx - 62}
                  y={ny - 18}
                  width="124"
                  height="36"
                  rx="4"
                  fill="var(--surface-2)"
                  stroke="var(--accent-border)"
                />
                <text
                  x={nx}
                  y={ny + 4}
                  textAnchor="middle"
                  fill="var(--text)"
                  fontSize="11"
                  fontWeight="600"
                  fontFamily="var(--font-sans)"
                >
                  {(l.name || "Unnamed").slice(0, 16)}
                </text>
              </g>
            </g>
          );
        })}

        <g>
          <rect
            x={cx - 72}
            y={cy - 20}
            width="144"
            height="40"
            rx="4"
            fill="var(--surface)"
            stroke="var(--accent)"
            strokeWidth="1.6"
          />
          <text
            x={cx}
            y={cy + 4}
            textAnchor="middle"
            fill="var(--accent)"
            fontSize="11.5"
            fontWeight="700"
            fontFamily="var(--font-sans)"
          >
            {(centerName || "Subject").slice(0, 18)}
          </text>
        </g>
      </svg>
    </div>
  );
}

