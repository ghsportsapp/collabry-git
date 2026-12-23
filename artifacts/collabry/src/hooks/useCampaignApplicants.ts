import { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import { useLocation } from "wouter";
import { type CreatorFilters, EMPTY_CREATOR_FILTERS, creatorFilterParams } from "@/components/CreatorFilterBar";
import {
  type CampaignKind, campaignScope, readCampaignCache, writeCampaignCache, clearCampaignCache,
} from "@/lib/campaignApplicantsCache";

/* Server-side paging + filter/page/scroll restore for a campaign's applicant
   list. Shared by the Paid and Barter detail pages so the two can't drift —
   they differ only in the endpoint segment and where a profile link points.

   Same mechanism as BrandSearch: the server filters and pages the full set, the
   client asks for one page, and the position is parked in sessionStorage on the
   way to a creator profile. */

export const APPLICANTS_PAGE_SIZE = 50;

const STATUSES = ["PENDING", "SHORTLISTED", "SELECTED"];

export function useCampaignApplicants({ kind, campaignId, tab, apiFetch, enabled, apiRole = "brand", statuses = STATUSES, search = "" }: {
  kind: CampaignKind;
  campaignId: string;
  tab: number;
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  enabled: boolean;
  /** API namespace: "brand" (default, unchanged) or "admin" (read-only view). */
  apiRole?: "brand" | "admin";
  /** Status per tab index. Defaults to the brand PENDING/SHORTLISTED/SELECTED tabs. */
  statuses?: string[];
  /** Optional @handle substring search (White Glove campaign applicants only).
   *  Sent as the `username` query param; the server ignores it for non-WG. */
  search?: string;
}) {
  const [, navigate] = useLocation();
  const scope = campaignScope(kind, campaignId, tab);

  /* Read once per scope, before first paint. Only a return trip from a profile
     restores; a fresh arrival or a different tab starts clean at page 1. */
  const [cached, setCached] = useState(() => readCampaignCache(scope));
  const restoring = cached?.returning === true && cached.scope === scope;

  const [apps, setApps] = useState<any[] | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [filters, setFiltersRaw] = useState<CreatorFilters>(restoring ? cached!.filters : EMPTY_CREATOR_FILTERS);
  const [page, setPage] = useState(restoring ? cached!.page : 1);

  /* A real page change scrolls back to the first applicant; seeded here so
     neither mount nor a restored page counts as a change. Declared early so the
     tab-switch effect below can suppress that jump when it restores a page. */
  const prevPage = useRef(page);

  /* Switching tabs is a different scope. Remember each tab's filters/page/scroll
     in memory so returning to a tab restores where the brand was instead of
     snapping back to page 1 / the top. A profile round-trip still restores via
     the sessionStorage cache (readCampaignCache); that takes precedence. */
  const tabSnapshots = useRef<Map<string, { filters: CreatorFilters; page: number; scrollY: number }>>(new Map());
  const pendingScroll = useRef<number | null>(null);
  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    // Park the tab we're leaving — its filters/page are still in state here.
    tabSnapshots.current.set(lastScope.current, { filters, page, scrollY: window.scrollY });
    lastScope.current = scope;
    setApps(null); // a different tab is a different list — show the skeleton
    const next = readCampaignCache(scope);
    setCached(next);
    const snap = next?.returning
      ? { filters: next.filters, page: next.page, scrollY: next.scrollY }
      : tabSnapshots.current.get(scope) ?? null;
    setFiltersRaw(snap ? snap.filters : EMPTY_CREATOR_FILTERS);
    setPage(snap ? snap.page : 1);
    prevPage.current = snap ? snap.page : 1; // don't let the page-change effect jump to top
    pendingScroll.current = snap ? snap.scrollY : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  /** A filter change re-selects the whole set, so restart at the first page. */
  const setFilters = useCallback((next: CreatorFilters) => {
    setFiltersRaw(next);
    setPage(1);
  }, []);

  /* A search-term change re-selects the whole set, so restart at the first page
     (mirrors setFilters). Skip the initial run so a restored page survives. */
  const prevSearch = useRef(search);
  useEffect(() => {
    if (prevSearch.current === search) return;
    prevSearch.current = search;
    setPage(1);
  }, [search]);

  const base = kind === "paid" ? "campaigns" : "barter";
  const reqId = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const myReq = ++reqId.current;
    setLoading(true);
    const qs = creatorFilterParams(filters);
    qs.set("status", statuses[tab]!);
    qs.set("page", String(page));
    qs.set("limit", String(APPLICANTS_PAGE_SIZE));
    const trimmedSearch = search.trim();
    if (trimmedSearch) qs.set("username", trimmedSearch);
    try {
      const r = await apiFetch(`/api/${apiRole}/${base}/${campaignId}/applications?${qs}`);
      if (myReq !== reqId.current) return; // a newer request already won
      if (!r.ok) { setApps([]); setTotal(0); setTotalPages(1); return; }
      const d = await r.json();
      /* Tolerate the pre-paging shape (a bare array) so a stale API server
         doesn't blank the page while a deploy rolls out. */
      if (Array.isArray(d)) {
        setApps(d); setTotal(d.length); setTotalPages(1);
        return;
      }
      setApps(d.applications ?? []);
      setTotal(d.total ?? 0);
      setTotalPages(Math.max(1, d.totalPages ?? 1));
      if (typeof d.page === "number" && d.page !== page) setPage(d.page); // server clamped
    } catch {
      if (myReq === reqId.current) { setApps([]); }
    } finally {
      if (myReq === reqId.current) setLoading(false);
    }
  }, [enabled, apiFetch, base, campaignId, tab, page, filters, apiRole, statuses, search]);

  /* Deliberately does NOT blank the list first. Setting apps back to null on
     every filter tweak or page turn swaps the whole tab body for a skeleton,
     which unmounts the filter bar mid-interaction — the dropdown vanishes under
     the cursor. The previous page stays on screen until the next one arrives;
     `loading` drives any affordance. Only a scope change clears it (below). */
  useEffect(() => { reload(); }, [reload]);

  /* ── Per-tab counts (for the tab labels) ──
     Each bucket's full total comes from the same paged endpoint with limit 1 —
     only `total` is read — so no new backend is needed. Unfiltered on purpose:
     the label should show the whole bucket, not the filtered subset. */
  const [counts, setCounts] = useState<Record<string, number>>({});
  const reloadCounts = useCallback(async () => {
    if (!enabled) return;
    const pairs = await Promise.all(statuses.map(async (st) => {
      try {
        const r = await apiFetch(`/api/${apiRole}/${base}/${campaignId}/applications?status=${encodeURIComponent(st)}&page=1&limit=1`);
        if (!r.ok) return [st, undefined] as const;
        const d = await r.json();
        const n = Array.isArray(d) ? d.length : (typeof d.total === "number" ? d.total : undefined);
        return [st, n] as const;
      } catch { return [st, undefined] as const; }
    }));
    setCounts(prev => {
      const next = { ...prev };
      for (const [st, n] of pairs) if (typeof n === "number") next[st] = n;
      return next;
    });
  }, [enabled, apiFetch, apiRole, base, campaignId, statuses]);

  useEffect(() => { reloadCounts(); }, [reloadCounts]);

  /* Keep the active tab's count exact from its live page total — so it updates
     instantly after a shortlist / un-shortlist removes a card in place, or when
     a fresh page loads, without waiting for a counts refetch. */
  useEffect(() => {
    if (apps === null) return;
    const st = statuses[tab];
    if (!st) return;
    setCounts(prev => (prev[st] === total ? prev : { ...prev, [st]: total }));
  }, [apps, total, tab, statuses]);

  const tabCounts = statuses.map(st => counts[st]);

  /* ── Persistence ── */

  const latest = useRef({ filters, page, scope });
  latest.current = { filters, page, scope };

  const leavingForProfile = useRef(false);

  /** Park the position, then navigate. The offset is read synchronously here
   *  because the app-wide <ScrollToTop> zeroes window.scrollY on every location
   *  change, so by unmount it is already gone. */
  const openProfile = useCallback((path: string, state?: Record<string, unknown>) => {
    const l = latest.current;
    writeCampaignCache({ scope: l.scope, filters: l.filters, page: l.page, scrollY: window.scrollY, returning: true });
    leavingForProfile.current = true;
    navigate(path, state ? { state } : undefined);
  }, [navigate]);

  useEffect(() => () => {
    // Left for anywhere but a profile — drop it so the next arrival is clean.
    if (leavingForProfile.current) return;
    clearCampaignCache();
  }, []);

  /* Reapply the saved offset. Mount-only: this polls for the document to be
     tall enough rather than depending on the list state, because a dependency
     changing mid-restore would cancel the in-flight loop. */
  useLayoutEffect(() => {
    if (!cached?.returning) {
      if (cached) clearCampaignCache(); // inert leftover
      return;
    }
    const target = cached.scrollY;
    const deadline = performance.now() + 3000;
    let cancelled = false;
    const done = () => writeCampaignCache({ ...cached, returning: false });

    let lastHeight = -1;
    let stableFrames = 0;
    const tick = () => {
      if (cancelled) return;
      const height = document.documentElement.scrollHeight;
      // Instant: index.css sets `html { scroll-behavior: smooth }`, which
      // "auto" would defer to and animate.
      if (height - window.innerHeight >= target) {
        window.scrollTo({ top: target, behavior: "instant" as ScrollBehavior });
      }
      const onTarget = Math.abs(window.scrollY - target) <= 1;
      stableFrames = height === lastHeight && onTarget ? stableFrames + 1 : 0;
      lastHeight = height;
      if (stableFrames < 8 && performance.now() < deadline) requestAnimationFrame(tick);
      else done();
    };
    tick();

    const stop = () => { cancelled = true; done(); };
    window.addEventListener("wheel", stop, { passive: true, once: true });
    window.addEventListener("touchstart", stop, { passive: true, once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchstart", stop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* A real page change starts at the first applicant. Seeded with the initial
     page so neither mount nor a restored page counts as a change. */
  useEffect(() => {
    if (prevPage.current === page) return;
    prevPage.current = page;
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [page]);

  /* Reapply a per-tab saved scroll offset once the restored list has painted.
     Set only when returning to a tab (or arriving fresh → 0); null on ordinary
     filter/page changes, so those keep their own scroll handling. */
  useEffect(() => {
    if (loading || pendingScroll.current == null) return;
    const target = pendingScroll.current;
    pendingScroll.current = null;
    requestAnimationFrame(() => window.scrollTo({ top: target, behavior: "instant" as ScrollBehavior }));
  }, [loading]);

  /* In-place list mutation after a shortlist / un-shortlist, so the action
     doesn't trigger a full refetch that would wipe filters, page and scroll.
     The creator leaves the current tab's list; the counterpart tab reloads with
     fresh data when the brand next opens it. */
  const removeApp = useCallback((appId: string) => {
    setApps(prev => (prev ? prev.filter(a => a.id !== appId) : prev));
    setTotal(t => Math.max(0, t - 1));
  }, []);

  return { apps, total, page, totalPages, loading, filters, setFilters, setPage, reload, openProfile, removeApp, tabCounts, reloadCounts };
}
