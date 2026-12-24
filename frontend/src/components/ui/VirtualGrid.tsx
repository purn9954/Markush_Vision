import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

interface VirtualGridProps<T> {
  items: T[];
  minColWidth?: number;
  gap?: number;
  estimateRowHeight?: number;
  maxHeight?: number | string;
  renderItem: (item: T, index: number) => ReactNode;
  getKey?: (item: T, index: number) => string | number;
}

export function VirtualGrid<T>({
  items,
  minColWidth = 240,
  gap = 14,
  estimateRowHeight = 360,
  maxHeight = "72vh",
  renderItem,
  getKey,
}: VirtualGridProps<T>) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columnCount = useMemo(() => {
    if (containerWidth <= 0) return 1;
    return Math.max(1, Math.floor((containerWidth + gap) / (minColWidth + gap)));
  }, [containerWidth, minColWidth, gap]);

  const rowCount = Math.ceil(items.length / columnCount);

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimateRowHeight + gap,
    overscan: 2,
  });

  return (
    <div
      ref={parentRef}
      style={{
        maxHeight,
        overflowY: "auto",
        overflowX: "hidden",
        width: "100%",
        paddingRight: 4,
      }}
    >
      <div
        style={{
          height: `${rowVirtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
          const rowStart = virtualRow.index * columnCount;
          const rowItems = items.slice(rowStart, rowStart + columnCount);

          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start}px)`,
                display: "grid",
                gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
                gap: `${gap}px`,
                paddingBottom: `${gap}px`,
              }}
            >
              {rowItems.map((item, colIdx) => {
                const idx = rowStart + colIdx;
                return (
                  <div key={getKey ? getKey(item, idx) : idx} style={{ minWidth: 0 }}>
                    {renderItem(item, idx)}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

