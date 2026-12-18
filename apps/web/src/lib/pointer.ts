import type React from "react";

/**
 * Updates --mx and --my CSS custom properties on hover surfaces so optical
 * light refraction tracks the cursor with zero React re-renders.
 */
export function handlePointerOpticalMove(
  event: React.PointerEvent<HTMLElement>
): void {
  if (event.pointerType !== "mouse") return;
  const el = event.currentTarget;
  const rect = el.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  el.style.setProperty("--mx", `${x.toFixed(1)}px`);
  el.style.setProperty("--my", `${y.toFixed(1)}px`);
}
