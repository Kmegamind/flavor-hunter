"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { OriginLine, type OriginFields } from "./origin";

/**
 * The card's one-line place line (`data-part="origin"`, AC-02-14, AC-02-45). For a shared dish with exactly 3 places
 * it shows "A, B and C" only when that fits: after layout it compares the line's scrollWidth with its clientWidth,
 * and on overflow falls back to the first 2 places and "+1". No layout (both 0, as in jsdom) counts as fitting. The
 * check runs again after a window resize. The screen-reader text always lists every place (./origin.tsx).
 */
export function CardOriginLine({ origin, className }: { origin: OriginFields; className: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const placesKey = origin.inspiredBy.map((p) => p.name).join("\u0000");
  const [fit, setFit] = useState({ key: placesKey, three: true });
  const threeFit = fit.key === placesKey ? fit.three : true;
  const measured = origin.originKind === "shared" && origin.inspiredBy.length === 3;

  useLayoutEffect(() => {
    if (!measured || !threeFit) return;
    const el = ref.current;
    if (el && el.scrollWidth > el.clientWidth) setFit({ key: placesKey, three: false });
  }, [measured, threeFit, placesKey]);

  useLayoutEffect(() => {
    if (!measured) return;
    const again = () => setFit({ key: placesKey, three: true });
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, [measured, placesKey]);

  return (
    <p ref={ref} data-part="origin" className={className}>
      <OriginLine origin={origin} spoken threeFit={threeFit} />
    </p>
  );
}
