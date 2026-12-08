import { useEffect, useState } from "react";

const SEEN_KEY = "collabry_lead_popup_seen";

/**
 * Desktop exit-intent trigger for the brand-landing lead popup.
 *
 * Arms a `mouseleave` listener that fires when the cursor leaves the viewport
 * through the TOP edge (clientY <= 0) — the classic "about to close the tab"
 * gesture. Returns `open` plus helpers; the caller decides what to render.
 *
 * Guards:
 *  - Desktop only: pointer:fine AND width >= 1024. Touch devices never arm it.
 *  - Once per visitor: localStorage flag set on first show, submit, and dismiss.
 *  - `enabled=false` (config disabled / still loading / fetch failed) never arms.
 *  - `skip=true` (e.g. a logged-in brand) never arms.
 */
export function useExitIntentPopup(opts: { enabled: boolean; skip: boolean }) {
  const { enabled, skip } = opts;
  const [open, setOpen] = useState(false);

  const markSeen = () => {
    try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* storage blocked */ }
  };

  useEffect(() => {
    if (!enabled || skip) return;

    // Already shown once to this visitor.
    try { if (localStorage.getItem(SEEN_KEY)) return; } catch { return; }

    // Desktop-only gate.
    const isDesktop =
      typeof window !== "undefined" &&
      window.matchMedia?.("(pointer: fine)").matches &&
      window.innerWidth >= 1024;
    if (!isDesktop) return;

    const onMouseLeave = (e: MouseEvent) => {
      // Only the top edge counts; relatedTarget null means it left the window.
      if (e.clientY > 0) return;
      markSeen();
      setOpen(true);
      document.removeEventListener("mouseleave", onMouseLeave);
    };

    document.addEventListener("mouseleave", onMouseLeave);
    return () => document.removeEventListener("mouseleave", onMouseLeave);
  }, [enabled, skip]);

  const dismiss = () => { markSeen(); setOpen(false); };

  return { open, dismiss };
}
