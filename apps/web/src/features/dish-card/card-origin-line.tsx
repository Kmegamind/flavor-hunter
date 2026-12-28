"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { OriginLine, sharedMoreCount, type OriginFields } from "./origin";

/**
 * The card's one-line place line (`data-part="origin"`, AC-02-14, AC-02-45).
 *
 * A shared dish's line is always one line (nowrap, overflow hidden) in every card layout, so its width can be
 * measured: with exactly 3 places it shows "A, B and C" only when that fits (scrollWidth not above clientWidth after
 * layout), else the first 2 places and "+1". No layout (both 0, as in jsdom) counts as fitting. The check runs again
 * whenever the line's box changes size (ResizeObserver; window resize where it is missing), synchronously before
 * paint, so no wrong form flashes. In the "+N" form only the place names truncate; "+N" always shows.
 *
 * Any other line also truncates, except when `wrapSingle` is set (the Swipe card, DESIGN 5.8 and principle 7: a long
 * single place name wraps rather than being cut).
 */
export function CardOriginLine({
  origin,
  className,
  wrapSingle = false,
}: {
  origin: OriginFields;
  className: string;
  wrapSingle?: boolean;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const placesKey = origin.inspiredBy.map((p) => p.name).join("\u0000");
  const [fit, setFit] = useState({ key: placesKey, three: true });
  const threeFit = fit.key === placesKey ? fit.three : true;
  const threeFitRef = useRef(threeFit);
  const measured = origin.originKind === "shared" && origin.inspiredBy.length === 3;
  const shared = origin.originKind === "shared" && origin.inspiredBy.length > 0;
  const more = sharedMoreCount(origin, threeFit);

  // The size observer reads the current form from here.
  useLayoutEffect(() => {
    threeFitRef.current = threeFit;
  }, [threeFit]);

  // After each render that shows all 3 places: fall back to 2 + "+1" when they overflow.
  useLayoutEffect(() => {
    if (!measured || !threeFit) return;
    const el = ref.current;
    if (el && el.scrollWidth > el.clientWidth) setFit({ key: placesKey, three: false });
  }, [measured, threeFit, placesKey]);

  // On every size change: re-check the full form, or try it again (the effect above then re-checks it).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!measured || !el) return;
    const recheck = () => {
      if (threeFitRef.current) {
        if (el.scrollWidth > el.clientWidth) flushSync(() => setFit({ key: placesKey, three: false }));
      } else {
        flushSync(() => setFit({ key: placesKey, three: true }));
      }
    };
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", recheck);
      return () => window.removeEventListener("resize", recheck);
    }
    let first = true;
    const observer = new ResizeObserver(() => {
      // The first callback reports the size already measured by the effect above.
      if (first) {
        first = false;
        return;
      }
      recheck();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [measured, placesKey]);

  const oneLine = shared || !wrapSingle ? "truncate" : "";
  // The "+N" form lays out names and count side by side so only the names shrink.
  const layout = more > 0 ? "flex min-w-0" : "";
  return (
    <p ref={ref} data-part="origin" className={`${className} ${oneLine} ${layout}`.trim()}>
      <OriginLine origin={origin} spoken threeFit={threeFit} />
    </p>
  );
}
