"use client";

import { useEffect, useState } from "react";

type CursorMode = "default" | "hand" | "text";

export function AccentCursor() {
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<CursorMode>("default");

  useEffect(() => {
    const mediaQuery = window.matchMedia("(pointer: fine) and (prefers-reduced-motion: no-preference)");
    const updateEnabled = () => setEnabled(mediaQuery.matches);
    updateEnabled();
    mediaQuery.addEventListener("change", updateEnabled);
    return () => mediaQuery.removeEventListener("change", updateEnabled);
  }, []);

  useEffect(() => {
    if (!enabled) return;

    let frame = 0;
    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    let targetX = x;
    let targetY = y;

    const render = () => {
      x += (targetX - x) * 0.16;
      y += (targetY - y) * 0.16;
      document.documentElement.style.setProperty("--cursor-x", `${x}px`);
      document.documentElement.style.setProperty("--cursor-y", `${y}px`);
      frame = requestAnimationFrame(render);
    };

    const updateMode = (clientX: number, clientY: number, fallbackTarget: EventTarget | null = null) => {
      const pointedElement = document.elementFromPoint(clientX, clientY);
      const target = pointedElement ?? (fallbackTarget instanceof Element ? fallbackTarget : null);

      if (target?.closest("input, textarea, [contenteditable='true']")) {
        setMode("text");
      } else if (target?.closest("a, button, [role='button'], select, summary, .react-flow__node")) {
        setMode("hand");
      } else {
        setMode("default");
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      targetX = event.clientX;
      targetY = event.clientY;
      updateMode(event.clientX, event.clientY, event.target);
    };

    const handlePointerLeave = (event: PointerEvent) => {
      if (!event.relatedTarget) setMode("default");
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerout", handlePointerLeave, { passive: true });
    frame = requestAnimationFrame(render);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerout", handlePointerLeave);
      cancelAnimationFrame(frame);
      document.documentElement.style.removeProperty("--cursor-x");
      document.documentElement.style.removeProperty("--cursor-y");
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div className={`accent-cursor accent-cursor--${mode}`} aria-hidden="true">
      <span className="accent-cursor__glow" />
      <span className="accent-cursor__ring" />
      <span className="accent-cursor__dot" />
    </div>
  );
}
