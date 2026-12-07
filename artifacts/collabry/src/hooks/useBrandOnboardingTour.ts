import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TourStep } from "@/components/BrandOnboardingTour";

/* Orchestrates the brand first-time onboarding tour:
 *  - runs only when the account has never seen it (brand.onboardingTourSeenAt
 *    is NULL) and there's no local "seen" mirror,
 *  - loads the admin-managed steps (enabled only, fixed order),
 *  - drops the desktop-only "nav-connect" step on mobile,
 *  - on finish/skip, POSTs the seen flag and writes the local mirror so a
 *    refresh can't re-show it. If no enabled steps resolve, nothing shows and
 *    the flag is NOT set (so it can run later if admin re-enables). */

const MOBILE_ONLY_EXCLUDED = new Set(["nav-connect"]); // desktop-only targets

interface ApiStep { id: string; title: string; message: string; enabled: boolean }

function mirrorKey(brandId: string) { return `collabry_tour_seen_${brandId}`; }
function hasLocalMirror(brandId: string): boolean {
  try { return localStorage.getItem(mirrorKey(brandId)) === "1"; } catch { return false; }
}

export function useBrandOnboardingTour(
  brandId: string | null,
  apiFetch: (url: string, opts?: RequestInit) => Promise<Response>,
  seenAt: string | null | undefined,
) {
  const [steps, setSteps] = useState<TourStep[] | null>(null);
  const [done, setDone] = useState(false);
  const fetchedRef = useRef(false);

  // Eligible when the account has an explicit NULL seen flag (not loading) and
  // no local mirror. `seenAt === null` means loaded-and-unseen; undefined = still
  // loading the profile.
  const eligible =
    !!brandId && seenAt === null && !done && !hasLocalMirror(brandId);

  const isMobile = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;

  useEffect(() => {
    if (!eligible || fetchedRef.current) return;
    fetchedRef.current = true;
    apiFetch("/api/platform-config/onboarding-tour")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: { steps?: ApiStep[] }) => {
        const list = (d.steps ?? [])
          .filter((s) => s.enabled)
          .filter((s) => !(isMobile && MOBILE_ONLY_EXCLUDED.has(s.id)))
          .map((s) => ({ id: s.id, title: s.title, message: s.message }));
        setSteps(list);
      })
      .catch(() => setSteps([]));
  }, [eligible, apiFetch, isMobile]);

  const finish = useCallback(
    ({ completed }: { completed: boolean }) => {
      setDone(true);
      if (!completed || !brandId) return; // nothing shown → don't mark seen
      try { localStorage.setItem(mirrorKey(brandId), "1"); } catch { /* ignore */ }
      apiFetch("/api/brand/onboarding-tour/seen", { method: "POST" }).catch(() => {});
    },
    [apiFetch, brandId],
  );

  // Active only when eligible AND there is at least one runnable step.
  const active = useMemo(
    () => eligible && Array.isArray(steps) && steps.length > 0,
    [eligible, steps],
  );

  return { active, steps: steps ?? [], finish };
}
