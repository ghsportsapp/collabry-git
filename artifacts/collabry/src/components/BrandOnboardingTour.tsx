import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { POPPINS, PINK } from "@/components/BrandLayout";

/* Brand first-time onboarding tour — a custom spotlight / coachmark walkthrough.
 *
 * A dimmed backdrop with a rounded spotlight cut-out around the current target
 * (the real element shows through at full brightness), a message bubble
 * auto-positioned beside it, and Back / Next / Done controls plus a Skip button
 * that ends the whole tour. The overlay captures pointer events, so highlighted
 * nav buttons can't navigate — they're highlighted in place and only "Next"
 * advances. Targets are resolved by `data-tour="<id>"`; a step whose target
 * can't be found (hidden, not-yet-rendered, or ineligible like the first-deal
 * card) is skipped cleanly. framer-motion springs the spotlight + bubble between
 * steps. Collabry pink/dark theme. */

export interface TourStep { id: string; title: string; message: string }

interface Rect { top: number; left: number; width: number; height: number }

const PAD = 8;           // spotlight padding around the target
const BUBBLE_W = 320;    // max bubble width
const MARGIN = 14;       // viewport / target clearance
const MAX_WAIT_MS = 2500; // how long to wait for an async/not-yet-rendered target

/** First visible element matching the data-tour id (desktop vs mobile nav copies). */
function findTarget(id: string): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`));
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && el.offsetParent !== null) return el;
  }
  return null;
}

export default function BrandOnboardingTour({
  steps,
  onClose,
}: {
  steps: TourStep[];
  onClose: (opts: { completed: boolean }) => void;
}) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [targetEl, setTargetEl] = useState<HTMLElement | null>(null);
  const [bubbleSize, setBubbleSize] = useState<{ w: number; h: number }>({ w: BUBBLE_W, h: 140 });
  const bubbleRef = useRef<HTMLDivElement>(null);
  const shownAnyRef = useRef(false);

  const end = useCallback((completed: boolean) => onClose({ completed }), [onClose]);

  // Resolve the current step's target (waiting for async / not-yet-rendered
  // elements). If it never appears, advance to the next step. Past the last
  // step, finish — marking seen only if at least one step was actually shown.
  useEffect(() => {
    if (index >= steps.length) {
      end(shownAnyRef.current);
      return;
    }
    let cancelled = false;
    const start = Date.now();
    const step = steps[index]!;
    const attempt = () => {
      if (cancelled) return;
      const el = findTarget(step.id);
      if (el) {
        shownAnyRef.current = true;
        setTargetEl(el);
        try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch { /* older browsers */ }
        return;
      }
      if (Date.now() - start >= MAX_WAIT_MS) {
        setTargetEl(null);
        setIndex((i) => i + 1); // give up on this step
        return;
      }
      setTimeout(attempt, 100);
    };
    attempt();
    return () => { cancelled = true; };
  }, [index, steps, end]);

  // Live-track the target: measure now and on every scroll / resize / layout
  // change so the spotlight + bubble follow it (incl. during the smooth scroll).
  useEffect(() => {
    if (!targetEl) return;
    let raf = 0;
    const measure = () => {
      const r = targetEl.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    const onScrollResize = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
    measure();
    // Follow the smooth-scroll for a short burst, then rely on listeners.
    let ticks = 0;
    const burst = () => { measure(); if (++ticks < 40) raf = requestAnimationFrame(burst); };
    raf = requestAnimationFrame(burst);
    window.addEventListener("scroll", onScrollResize, true);
    window.addEventListener("resize", onScrollResize);
    const ro = new ResizeObserver(onScrollResize);
    ro.observe(targetEl);
    ro.observe(document.body);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScrollResize, true);
      window.removeEventListener("resize", onScrollResize);
      ro.disconnect();
    };
  }, [targetEl]);

  // Measure the bubble so we can clamp/flip it accurately.
  useLayoutEffect(() => {
    if (bubbleRef.current) {
      const r = bubbleRef.current.getBoundingClientRect();
      setBubbleSize({ w: r.width, h: r.height });
    }
  }, [index, rect]);

  // Esc ends the tour (same as Skip).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") end(true); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [end]);

  if (index >= steps.length || !rect) return null;
  const step = steps[index]!;

  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Spotlight rect (clamped to viewport).
  const sTop = Math.max(0, rect.top - PAD);
  const sLeft = Math.max(0, rect.left - PAD);
  const sW = Math.min(vw, rect.width + PAD * 2);
  const sH = Math.min(vh, rect.height + PAD * 2);

  // Bubble placement: below the target if it fits, else above.
  const below = rect.top + rect.height + MARGIN + bubbleSize.h <= vh;
  const bubbleTop = below
    ? rect.top + rect.height + MARGIN
    : Math.max(MARGIN, rect.top - MARGIN - bubbleSize.h);
  const targetCenterX = rect.left + rect.width / 2;
  const bubbleLeft = Math.min(
    Math.max(MARGIN, targetCenterX - bubbleSize.w / 2),
    Math.max(MARGIN, vw - bubbleSize.w - MARGIN),
  );
  // Arrow x within the bubble, pointing at the target centre.
  const arrowLeft = Math.min(Math.max(16, targetCenterX - bubbleLeft), bubbleSize.w - 16);

  const isLast = index === steps.length - 1;

  return (
    <div className="fixed inset-0 z-[100]" style={{ fontFamily: POPPINS }} aria-live="polite">
      {/* Spotlight cut-out: the huge box-shadow IS the dim; a soft pink ring frames
          the target. pointerEvents:auto so a click on the target is swallowed
          (the highlighted nav button never navigates during the tour). */}
      <motion.div
        initial={false}
        animate={{ top: sTop, left: sLeft, width: sW, height: sH }}
        transition={{ type: "spring", stiffness: 300, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "fixed",
          borderRadius: 16,
          pointerEvents: "auto",
          boxShadow:
            "0 0 0 9999px rgba(0,0,0,0.72), 0 0 0 2px rgba(225,79,105,0.95), 0 0 26px 6px rgba(225,79,105,0.45)",
        }}
      />

      {/* Message bubble */}
      <AnimatePresence mode="wait">
        <motion.div
          key={step.id}
          ref={bubbleRef}
          initial={{ opacity: 0, y: below ? -8 : 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          style={{
            position: "fixed",
            top: bubbleTop,
            left: bubbleLeft,
            width: `min(${BUBBLE_W}px, calc(100vw - ${MARGIN * 2}px))`,
            pointerEvents: "auto",
            background: "#15151D",
            border: "1px solid rgba(225,79,105,0.45)",
            borderRadius: 18,
            boxShadow: "0 24px 60px rgba(0,0,0,0.6), 0 0 40px rgba(225,79,105,0.14)",
            padding: 18,
          }}
        >
          {/* Arrow */}
          <div style={{
            position: "absolute",
            left: arrowLeft - 7,
            [below ? "top" : "bottom"]: -7,
            width: 14, height: 14,
            background: "#15151D",
            borderLeft: "1px solid rgba(225,79,105,0.45)",
            borderTop: "1px solid rgba(225,79,105,0.45)",
            transform: `rotate(${below ? 45 : 225}deg)`,
          } as React.CSSProperties} />

          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-semibold" style={{ color: PINK }}>
              Step {index + 1} of {steps.length}
            </span>
          </div>
          <h3 className="text-white font-bold text-[15px] leading-snug mb-1.5">{step.title}</h3>
          <p className="text-white/80 text-[13px] leading-relaxed mb-4">{step.message}</p>

          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1.5">
              {steps.map((_, i) => (
                <span key={i} style={{
                  width: i === index ? 18 : 6, height: 6, borderRadius: 999,
                  background: i === index ? PINK : "rgba(255,255,255,0.25)",
                  transition: "all .25s",
                }} />
              ))}
            </div>
            <div className="flex items-center gap-2">
              {index > 0 && (
                <button
                  onClick={() => setIndex((i) => Math.max(0, i - 1))}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold text-white/80 transition-colors hover:text-white"
                  style={{ background: "rgba(255,255,255,0.08)" }}
                >
                  Back
                </button>
              )}
              <button
                onClick={() => (isLast ? end(true) : setIndex((i) => i + 1))}
                className="px-4 py-1.5 rounded-full text-xs font-semibold text-white transition-opacity hover:opacity-90"
                style={{ background: PINK }}
              >
                {isLast ? "Done" : "Next"}
              </button>
            </div>
          </div>
        </motion.div>
      </AnimatePresence>

      {/* Skip — fixed top-right, ends the whole tour */}
      <button
        onClick={() => end(true)}
        className="fixed top-4 right-4 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold text-white/85 transition-colors hover:text-white"
        style={{ pointerEvents: "auto", background: "rgba(0,0,0,0.55)", border: "1px solid rgba(255,255,255,0.18)" }}
      >
        Skip tour <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
