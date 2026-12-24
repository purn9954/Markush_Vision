import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  API_BASE,
  LinkedPersonRecord,
  PersonGraphLink,
  PersonGraphNode,
  getPersonGraph,
} from "../api";

interface RelationshipGraphProps {
  centerName: string;
  personId?: string;
  userId?: string;
  links?: LinkedPersonRecord[];
}

interface SimNode {
  id: string;
  name: string;
  photo: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  isCenter: boolean;
  img?: HTMLImageElement | null;
}

export function RelationshipGraph({
  centerName,
  personId,
  userId,
  links = [],
}: RelationshipGraphProps) {
  const navigate = useNavigate();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [graphNodes, setGraphNodes] = useState<PersonGraphNode[]>([]);
  const [graphLinks, setGraphLinks] = useState<PersonGraphLink[]>([]);
  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    if (!personId || !userId) {
      // Fallback to static links prop
      const centerId = "__center__";
      const nodes: PersonGraphNode[] = [
        { id: centerId, name: centerName, photo: "" },
        ...links.map((l) => ({
          id: l.linked_person_id,
          name: l.name || "Unnamed",
          photo: l.primary_face_path ? `/api/v1/storage/${l.primary_face_path}` : "",
        })),
      ];
      const edges: PersonGraphLink[] = links.map((l) => ({
        source: centerId,
        target: l.linked_person_id,
        weight: 1,
      }));
      setGraphNodes(nodes);
      setGraphLinks(edges);
      return;
    }

    setLoading(true);
    void getPersonGraph(userId, personId)
      .then((res) => {
        if (!active) return;
        const mergedNodes = [...res.nodes];
        const mergedLinks = [...res.links];
        const existingNodeIds = new Set(mergedNodes.map((n) => n.id));
        const existingTargets = new Set(mergedLinks.map((e) => e.target));

        for (const l of links) {
          if (!existingNodeIds.has(l.linked_person_id)) {
            existingNodeIds.add(l.linked_person_id);
            mergedNodes.push({
              id: l.linked_person_id,
              name: l.name || "Unnamed",
              photo: l.primary_face_path ? `/api/v1/storage/${l.primary_face_path}` : "",
            });
          }
          if (!existingTargets.has(l.linked_person_id)) {
            existingTargets.add(l.linked_person_id);
            mergedLinks.push({
              source: personId,
              target: l.linked_person_id,
              weight: 1,
            });
          }
        }
        setGraphNodes(mergedNodes);
        setGraphLinks(mergedLinks);
      })
      .catch(() => {
        // Ignore network failure and keep empty/fallback
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [personId, userId, centerName, links]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || graphNodes.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.clientWidth || 680;
    const height = 320;
    canvas.width = width;
    canvas.height = height;

    const styles = getComputedStyle(canvas);
    const surfaceBg = styles.getPropertyValue("--surface").trim() || "#111827";
    const surfaceAltBg = styles.getPropertyValue("--surface-alt").trim() || "#0D131F";
    const inkColor = styles.getPropertyValue("--ink").trim() || "#E5E7EB";
    const mutedColor = styles.getPropertyValue("--muted").trim() || "#9CA3AF";
    const linkColor = styles.getPropertyValue("--link").trim() || "#60A5FA";
    const borderStrong = styles.getPropertyValue("--border-strong").trim() || "#374151";

    const visibleNodes = graphNodes.slice(0, 150);
    const simNodes: SimNode[] = visibleNodes.map((n, idx) => {
      const isCenter = idx === 0;
      const angle = (idx / Math.max(1, visibleNodes.length - 1)) * Math.PI * 2;
      const r = isCenter ? 0 : 115 + (idx % 2) * 30;
      const node: SimNode = {
        id: n.id,
        name: n.name,
        photo: n.photo,
        x: width / 2 + Math.cos(angle) * r,
        y: height / 2 + Math.sin(angle) * r,
        vx: 0,
        vy: 0,
        isCenter,
        img: null,
      };
      if (n.photo) {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = n.photo.startsWith("/") ? `${API_BASE}${n.photo}` : n.photo;
        img.onload = () => {
          node.img = img;
        };
      }
      return node;
    });

    const nodeMap = new Map(simNodes.map((n) => [n.id, n]));
    let dragNode: SimNode | null = null;
    let dragMoved = false;
    let hoverId: string | null = null;
    let animId = 0;

    const stepPhysics = () => {
      // Repulsion
      for (let i = 0; i < simNodes.length; i++) {
        for (let j = i + 1; j < simNodes.length; j++) {
          const a = simNodes[i];
          const b = simNodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distSq = dx * dx + dy * dy + 0.01;
          const dist = Math.sqrt(distSq);
          const force = 2200 / distSq;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          if (!a.isCenter && a !== dragNode) {
            a.vx -= fx;
            a.vy -= fy;
          }
          if (!b.isCenter && b !== dragNode) {
            b.vx += fx;
            b.vy += fy;
          }
        }
      }

      // Spring attraction along links
      for (const link of graphLinks) {
        const src = nodeMap.get(link.source);
        const dst = nodeMap.get(link.target);
        if (!src || !dst) continue;
        const dx = dst.x - src.x;
        const dy = dst.y - src.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const targetDist = 115;
        const pull = (dist - targetDist) * 0.035;
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        if (!src.isCenter && src !== dragNode) {
          src.vx += fx;
          src.vy += fy;
        }
        if (!dst.isCenter && dst !== dragNode) {
          dst.vx -= fx;
          dst.vy -= fy;
        }
      }

      // Center gravity + damping
      for (const n of simNodes) {
        if (n.isCenter && n !== dragNode) {
          n.x += (width / 2 - n.x) * 0.12;
          n.y += (height / 2 - n.y) * 0.12;
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        if (n === dragNode) continue;
        n.vx += (width / 2 - n.x) * 0.004;
        n.vy += (height / 2 - n.y) * 0.004;
        n.vx *= 0.84;
        n.vy *= 0.84;
        n.x = Math.max(32, Math.min(width - 32, n.x + n.vx));
        n.y = Math.max(32, Math.min(height - 32, n.y + n.vy));
      }
    };

    const draw = () => {
      if (document.hidden) {
        animId = requestAnimationFrame(draw);
        return;
      }
      stepPhysics();
      ctx.clearRect(0, 0, width, height);

      // Links
      for (const link of graphLinks) {
        const src = nodeMap.get(link.source);
        const dst = nodeMap.get(link.target);
        if (!src || !dst) continue;
        ctx.beginPath();
        ctx.moveTo(src.x, src.y);
        ctx.lineTo(dst.x, dst.y);
        ctx.strokeStyle = "rgba(88, 166, 255, 0.35)";
        ctx.lineWidth = Math.min(5, 1.2 + link.weight * 0.6);
        ctx.stroke();

        // Weight badge
        const mx = (src.x + dst.x) / 2;
        const my = (src.y + dst.y) / 2;
        ctx.fillStyle = surfaceAltBg;
        ctx.fillRect(mx - 12, my - 8, 24, 15);
        ctx.strokeStyle = borderStrong;
        ctx.lineWidth = 1;
        ctx.strokeRect(mx - 12, my - 8, 24, 15);
        ctx.fillStyle = mutedColor;
        ctx.font = "10px monospace";
        ctx.textAlign = "center";
        ctx.fillText(`${link.weight}x`, mx, my + 3);
      }

      // Nodes
      for (const n of simNodes) {
        const r = n.isCenter ? 22 : 17;
        const isHovered = hoverId === n.id;

        ctx.save();
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fillStyle = n.isCenter ? linkColor : surfaceBg;
        ctx.fill();
        ctx.lineWidth = isHovered ? 3 : 2;
        ctx.strokeStyle = n.isCenter ? linkColor : isHovered ? "#34D399" : borderStrong;
        ctx.stroke();
        ctx.clip();

        if (n.img) {
          ctx.drawImage(n.img, n.x - r, n.y - r, r * 2, r * 2);
        } else {
          ctx.fillStyle = inkColor;
          ctx.font = "bold 11px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText((n.name || "?").slice(0, 2).toUpperCase(), n.x, n.y + 4);
        }
        ctx.restore();

        ctx.fillStyle = isHovered ? inkColor : mutedColor;
        ctx.font = n.isCenter ? "bold 11px sans-serif" : "10px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(n.name.slice(0, 20), n.x, n.y + r + 13);
      }

      animId = requestAnimationFrame(draw);
    };

    const getPointerPos = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = width / rect.width;
      const scaleY = height / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
      };
    };

    const hitTest = (x: number, y: number): SimNode | null => {
      for (let i = simNodes.length - 1; i >= 0; i--) {
        const n = simNodes[i];
        const r = n.isCenter ? 24 : 19;
        const dx = n.x - x;
        const dy = n.y - y;
        if (dx * dx + dy * dy <= r * r) return n;
      }
      return null;
    };

    const onDown = (e: MouseEvent) => {
      const p = getPointerPos(e);
      dragNode = hitTest(p.x, p.y);
      dragMoved = false;
    };

    const onMove = (e: MouseEvent) => {
      const p = getPointerPos(e);
      if (dragNode) {
        dragNode.x = Math.max(24, Math.min(width - 24, p.x));
        dragNode.y = Math.max(24, Math.min(height - 24, p.y));
        dragMoved = true;
        return;
      }
      const hit = hitTest(p.x, p.y);
      hoverId = hit ? hit.id : null;
      canvas.style.cursor = hit && !hit.isCenter ? "pointer" : hit ? "grab" : "default";
      setHoveredName(hit ? hit.name : null);
    };

    const onUp = (e: MouseEvent) => {
      if (dragNode && !dragMoved && !dragNode.isCenter && dragNode.id !== "__center__") {
        navigate(`/persons/${dragNode.id}`);
      } else if (!dragMoved) {
        const p = getPointerPos(e);
        const hit = hitTest(p.x, p.y);
        if (hit && !hit.isCenter && hit.id !== "__center__") {
          navigate(`/persons/${hit.id}`);
        }
      }
      dragNode = null;
    };

    canvas.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    animId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(animId);
      canvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [graphNodes, graphLinks, navigate]);

  if (!loading && graphLinks.length === 0) return null;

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
      <div
        className="mono"
        style={{
          fontSize: "0.68rem",
          color: "var(--muted)",
          marginBottom: 6,
          display: "flex",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span>
          FORCE-DIRECTED RELATIONSHIP GRAPH ({graphLinks.length} CONNECTION
          {graphLinks.length === 1 ? "" : "S"})
        </span>
        <span>
          {hoveredName ? `Inspect: ${hoveredName} (click to open)` : "Drag nodes · Click to open profile"}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        style={{
          width: "100%",
          maxWidth: 680,
          height: "auto",
          display: "block",
          margin: "0 auto",
          borderRadius: 4,
          background: "#0b1017",
        }}
      />
    </div>
  );
}
