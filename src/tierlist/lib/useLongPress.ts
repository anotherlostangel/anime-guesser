import { useCallback, useRef } from "react";
import type { PointerEvent } from "react";

type LongPressOptions = {
  delay?: number;
  moveThreshold?: number;
};

export function useLongPress(callback: () => void, options?: LongPressOptions) {
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const delay = options?.delay ?? 500;
  const moveThreshold = options?.moveThreshold ?? 8;

  const clear = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }, []);

  const start = useCallback(
    (event: PointerEvent) => {
      if (event.pointerType && event.pointerType !== "touch") {
        return;
      }
      startRef.current = { x: event.clientX, y: event.clientY };
      timerRef.current = window.setTimeout(() => {
        callback();
        timerRef.current = null;
      }, delay);
    },
    [callback, delay]
  );

  const move = useCallback(
    (event: PointerEvent) => {
      if (!startRef.current) {
        return;
      }
      const dx = Math.abs(event.clientX - startRef.current.x);
      const dy = Math.abs(event.clientY - startRef.current.y);
      if (dx > moveThreshold || dy > moveThreshold) {
        clear();
      }
    },
    [clear, moveThreshold]
  );

  return {
    onPointerDown: start,
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
    onPointerMove: move
  };
}
