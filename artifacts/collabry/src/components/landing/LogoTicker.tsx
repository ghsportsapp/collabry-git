import { useState, useEffect, useRef, useCallback } from "react";

/**
 * Brand-logo ticker — a seamless, infinite horizontal marquee shown on the public
 * landing pages. Logos are admin-managed (upload + reorder + active toggle) and
 * fetched once from GET /api/brand-logos.
 *
 * Seamless loop: the sequence is rendered TWICE side by side and the track is
 * animated translateX(0 → -50%) linearly, so when the first copy has fully
 * scrolled off, the second copy is exactly where the first began — no gap, no jump.
 * With few logos the base list is first repeated enough times to exceed the
 * viewport width, so even a single logo fills the strip and still wraps cleanly.
 *
 * Speed is constant: the animation duration scales with the measured content
 * width (px ÷ px-per-second). Pauses on hover (desktop) and touch (mobile).
 * prefers-reduced-motion → a static, scrollable row. Hidden entirely when there
 * are no active logos.
 */

const BASE_URL = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");
const STRIP_BG = "#FCEEF4";      // faint pink — ~5% Collabry pink over white
const PX_PER_SECOND = 55;        // constant scroll speed
const STRIP_HEIGHT = 96;         // medium strip height (incl. padding)
const CHIP_HEIGHT = 56;          // logo chip height
const EST_CHIP_WIDTH = 150;      // rough per-chip width, used to decide repeats

interface Logo { id: string; imageUrl: string; altText: string | null }

function prefersReducedMotion(): boolean {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
}

export default function LogoTicker({ className = "" }: { className?: string }) {
  const [logos, setLogos] = useState<Logo[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [durationSec, setDurationSec] = useState(30);
  const [viewportW, setViewportW] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1280));

  const reduced = useRef(prefersReducedMotion()).current;
  const seqRef = useRef<HTMLDivElement | null>(null);

  // Fetch active logos once.
  useEffect(() => {
    let alive = true;
    fetch(`${BASE_URL}/api/brand-logos`).then(r => r.ok ? r.json() : { logos: [] })
      .then(d => { if (alive) setLogos(Array.isArray(d.logos) ? d.logos : []); })
      .catch(() => { if (alive) setLogos([]); });
    return () => { alive = false; };
  }, []);

  // Track viewport width so the repeat count keeps the strip full on resize.
  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Measure one sequence's width → set duration for a constant px/s speed.
  const measure = useCallback(() => {
    const w = seqRef.current?.scrollWidth ?? 0;
    if (w > 0) setDurationSec(Math.max(8, w / PX_PER_SECOND));
  }, []);

  useEffect(() => { measure(); }, [measure, logos, viewportW]);

  if (logos === null || logos.length === 0) return null;

  // Repeat the base list enough that ONE sequence already exceeds the viewport,
  // so there is never a visible gap — even with a single logo.
  const repeat = Math.max(1, Math.ceil((viewportW * 1.3) / (logos.length * EST_CHIP_WIDTH)));
  const sequence: Logo[] = [];
  for (let i = 0; i < repeat; i++) sequence.push(...logos);

  const Chip = ({ logo, k }: { logo: Logo; k: string }) => (
    <div
      key={k}
      className="flex items-center justify-center flex-shrink-0 bg-white"
      style={{
        height: CHIP_HEIGHT,
        margin: "0 10px",
        padding: "8px 16px",
        borderRadius: 12,
        border: "1px solid rgba(0,0,0,0.08)",
        boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
      }}
    >
      <img
        src={logo.imageUrl}
        alt={logo.altText ?? ""}
        loading="lazy"
        style={{ height: "100%", width: "auto", maxWidth: 160, objectFit: "contain", display: "block" }}
      />
    </div>
  );

  // Reduced motion: a static, manually-scrollable row (no animation).
  if (reduced) {
    return (
      <section className={className} aria-label="Trusted brands">
        <div style={{ background: STRIP_BG, height: STRIP_HEIGHT, overflowX: "auto" }}>
          <div className="flex items-center h-full" style={{ width: "max-content", padding: "0 10px" }}>
            {logos.map((logo, i) => <Chip key={`s-${logo.id}-${i}`} k={`s-${logo.id}-${i}`} logo={logo} />)}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={className} aria-label="Trusted brands">
      <style>{`
        @keyframes collabry-logo-scroll {
          from { transform: translateX(0); }
          to   { transform: translateX(-50%); }
        }
      `}</style>
      <div
        style={{ background: STRIP_BG, height: STRIP_HEIGHT, overflow: "hidden" }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onTouchStart={() => setPaused(true)}
        onTouchEnd={() => setPaused(false)}
        onTouchCancel={() => setPaused(false)}
      >
        <div
          className="flex items-center h-full"
          style={{
            width: "max-content",
            animation: `collabry-logo-scroll ${durationSec}s linear infinite`,
            animationPlayState: paused ? "paused" : "running",
            willChange: "transform",
          }}
        >
          {/* Two identical sequences → translateX(-50%) wraps seamlessly. */}
          <div ref={seqRef} className="flex items-center h-full">
            {sequence.map((logo, i) => <Chip key={`a-${logo.id}-${i}`} k={`a-${logo.id}-${i}`} logo={logo} />)}
          </div>
          <div className="flex items-center h-full" aria-hidden="true">
            {sequence.map((logo, i) => <Chip key={`b-${logo.id}-${i}`} k={`b-${logo.id}-${i}`} logo={logo} />)}
          </div>
        </div>
      </div>
    </section>
  );
}
