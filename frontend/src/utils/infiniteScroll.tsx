// ⚡ Infinite scroll helpers — show / load a few records at a time, more when the user scrolls down.
import React, { useEffect, useMemo, useState } from 'react';

/**
 * Calls `onReach` when the returned spot (put it under the list) comes near the screen.
 * `key` should change after each load, so it checks again if the spot is still visible.
 */
export function useScrollEnd(onReach: () => void, enabled: boolean, key?: unknown) {
  const [spot, setSpot] = useState<HTMLElement | null>(null);
  const cb = React.useRef(onReach);
  cb.current = onReach;

  useEffect(() => {
    if (!spot || !enabled || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) cb.current();
      },
      { rootMargin: '400px 0px' }
    );
    io.observe(spot);
    return () => io.disconnect();
  }, [spot, enabled, key]);

  return setSpot;
}

/** Data is already here, but only `step` rows are drawn at first; more appear on scroll. */
export function useShowMore<T>(items: T[], step = 15, resetKey?: unknown) {
  const [count, setCount] = useState(step);
  useEffect(() => setCount(step), [resetKey, step]);
  const visible = useMemo(() => items.slice(0, count), [items, count]);
  const hasMore = items.length > count;
  const spotRef = useScrollEnd(() => setCount((c) => c + step), hasMore, count);
  return { visible, hasMore, spotRef, showAll: () => setCount(items.length) };
}

/** The spot under a list: loads more when it is seen, or by clicking it. */
export function LoadMoreSpot({
  spotRef,
  loading,
  onClick,
  colSpan,
}: {
  spotRef: (el: HTMLElement | null) => void;
  loading?: boolean;
  onClick?: () => void;
  colSpan?: number; // use inside a <tbody>
}) {
  const inner = (
    <button
      type="button"
      onClick={onClick}
      className="mx-auto flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold text-slate-400 hover:text-slate-600"
    >
      {loading ? (
        <>
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-slate-500" />
          Loading more…
        </>
      ) : (
        'Scroll for more'
      )}
    </button>
  );
  if (colSpan) {
    return (
      <tr ref={spotRef as any}>
        <td colSpan={colSpan} className="py-3 text-center">{inner}</td>
      </tr>
    );
  }
  return (
    <div ref={spotRef as any} className="col-span-full py-3 text-center">
      {inner}
    </div>
  );
}