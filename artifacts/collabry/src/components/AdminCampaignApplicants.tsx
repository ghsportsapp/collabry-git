import { useCallback, useEffect, useState } from "react";
import { X, Search, Download } from "lucide-react";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import { useCampaignApplicants } from "@/hooks/useCampaignApplicants";
import ApplicantCard, { type Applicant } from "@/components/ApplicantCard";
import CreatorFilterBar, { type FilterOptions, creatorFilterParams } from "@/components/CreatorFilterBar";
import AdminCreatorProfileModal from "@/components/AdminCreatorProfileModal";
import PaginationBar from "@/components/PaginationBar";
import { POPPINS, PINK } from "@/components/BrandLayout";

/* Admin read-only applicants view. Reuses the brand ApplicantCard + filter bar +
   paging hook verbatim; the only difference is the API namespace (/api/admin/…)
   and an All / Selected tab split instead of brand's PENDING/SHORTLISTED/SELECTED.
   Cards render with no footer, so there are no brand-only actions. */

const ADMIN_STATUSES = ["ALL", "SHORTLISTED", "SELECTED"]; // module-level: stable identity for the hook

/** Shared with the creator-list export: an admin who has entered the export
 *  passphrase once (there) can download here without re-entering it. */
const EXPORT_SECRET_KEY = "collabry_admin_export_secret";

export default function AdminCampaignApplicants({ kind, campaignId, campaignName, onClose }: {
  kind: "paid" | "barter";
  campaignId: string;
  campaignName?: string;
  onClose: () => void;
}) {
  const { adminFetch, isSuperAdmin, allowedSections } = useAdminAuth();
  // Opening a creator's full profile is gated by the creator-onboarding section
  // (cross-link rule). Without it the username stays visible but non-clickable,
  // and /admin/creators/:id would 403 anyway.
  const canViewCreatorProfile = isSuperAdmin || allowedSections.includes("creator-onboarding");
  const [tab, setTab] = useState(0); // 0 = All, 1 = Shortlisted, 2 = Selected
  const [filterOpts, setFilterOpts] = useState<FilterOptions | null>(null);
  const [counts, setCounts] = useState<{ applied: number; shortlisted: number; selected: number } | null>(null);
  // @handle search: typed value + the debounced value actually sent to the API.
  const [usernameSearch, setUsernameSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  // CSV export (passphrase flow shared with the creator-list export).
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [askSecret, setAskSecret] = useState(false);
  const [secretInput, setSecretInput] = useState("");
  // Creator profile opened on top of this list. Keeping this list mounted while
  // the profile overlay shows preserves its filters, tab, page and scroll — so
  // "back" returns to exactly the same state.
  const [profileCreatorId, setProfileCreatorId] = useState<string | null>(null);

  const base = kind === "paid" ? "campaigns" : "barter";

  const { apps, page, totalPages, loading, filters, setFilters, setPage } = useCampaignApplicants({
    kind, campaignId, tab, apiFetch: adminFetch, enabled: true,
    apiRole: "admin", statuses: ADMIN_STATUSES, search: debouncedSearch,
  });

  // Debounce the typed @handle search (300ms), like the brand WG search.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(usernameSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [usernameSearch]);

  useEffect(() => {
    adminFetch("/api/admin/search/filter-options")
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setFilterOpts(d); })
      .catch(() => {});
  }, [adminFetch]);

  useEffect(() => {
    adminFetch(`/api/admin/${base}/${campaignId}/applicant-counts`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setCounts(d); })
      .catch(() => {});
  }, [adminFetch, base, campaignId]);

  // Close on Escape, like the other admin modals.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* ── CSV export (current slab, honouring the active @handle search + filters,
     so the file matches the screen). Unpaginated on the server. The passphrase
     is held in sessionStorage so repeat exports don't re-prompt. ── */
  const runExport = useCallback(async (secret: string) => {
    setExporting(true);
    setExportError(null);
    try {
      const qs = creatorFilterParams(filters);
      qs.set("status", ADMIN_STATUSES[tab]!);
      const trimmed = debouncedSearch.trim();
      if (trimmed) qs.set("username", trimmed);
      const r = await adminFetch(`/api/admin/${base}/${campaignId}/applications/export?${qs}`, { headers: { "x-admin-secret": secret } });
      if (r.status === 401) {
        sessionStorage.removeItem(EXPORT_SECRET_KEY);
        setAskSecret(true);
        setExportError("Incorrect passphrase.");
        return;
      }
      if (!r.ok) {
        setExportError(r.status === 503
          ? "Export isn't configured on the server (ADMIN_API_SECRET is unset)."
          : "Export failed. Please try again.");
        return;
      }
      sessionStorage.setItem(EXPORT_SECRET_KEY, secret);
      const suggested = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1];
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = suggested ?? `collabry_${base}_${ADMIN_STATUSES[tab]!.toLowerCase()}_applicants.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setAskSecret(false);
      setSecretInput("");
    } catch {
      setExportError("Export failed. Please try again.");
    } finally {
      setExporting(false);
    }
  }, [adminFetch, base, campaignId, tab, filters, debouncedSearch]);

  const onDownloadCsv = useCallback(() => {
    const cached = sessionStorage.getItem(EXPORT_SECRET_KEY);
    if (cached) { runExport(cached); return; }
    setExportError(null);
    setSecretInput("");
    setAskSecret(true);
  }, [runExport]);

  const list = (apps ?? []) as Applicant[];
  const slabCount = counts ? [counts.applied, counts.shortlisted, counts.selected][tab] ?? 0 : null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "#0A0A0F", fontFamily: POPPINS }}>
      {/* Header */}
      <div className="flex-shrink-0 px-4 py-3 flex items-center gap-3" style={{ borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
        <button onClick={onClose} className="text-white/70 hover:text-white p-1" aria-label="Close">
          <X className="w-5 h-5" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="text-white font-bold text-base truncate">{campaignName ?? "Applicants"}</h2>
          <p className="text-white/50 text-xs">
            {counts ? `${counts.applied} applied · ${counts.shortlisted} shortlisted · ${counts.selected} selected` : "Loading…"}
            <span className="text-white/30"> · {kind === "paid" ? "Paid campaign" : "Barter campaign"}</span>
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex-shrink-0 flex gap-2 px-4 pt-3">
        {["All", "Shortlisted", "Selected"].map((label, i) => {
          const active = tab === i;
          const n = counts ? [counts.applied, counts.shortlisted, counts.selected][i] ?? null : null;
          return (
            <button key={label} onClick={() => setTab(i)}
              className="px-4 py-2 rounded-full text-xs font-semibold transition-colors"
              style={active
                ? { background: PINK, color: "#fff" }
                : { background: "rgba(255,255,255,0.05)", color: "rgba(255,255,255,0.8)", border: "1px solid rgba(255,255,255,0.1)" }}>
              {label}{n !== null ? ` (${n})` : ""}
            </button>
          );
        })}
      </div>

      {/* @handle search + CSV export (all three slabs) */}
      <div className="flex-shrink-0 px-4 pt-3 flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
          <input
            value={usernameSearch}
            onChange={e => setUsernameSearch(e.target.value)}
            placeholder="Search by @username"
            className="w-full rounded-full pl-9 pr-3 py-2 text-sm text-white placeholder:text-white/40 outline-none"
            style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)" }}
          />
        </div>
        <button
          onClick={onDownloadCsv}
          disabled={exporting || slabCount === 0}
          title={slabCount === 0 ? "No creators in this slab" : "Download this slab as CSV"}
          className="flex-shrink-0 flex items-center gap-1.5 text-xs px-3 py-2 rounded-full font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          style={{ background: PINK }}>
          <Download className="w-4 h-4" />
          {exporting ? "Exporting…" : "Download CSV"}
        </button>
      </div>
      {exportError && !askSecret && <p className="flex-shrink-0 px-4 pt-1.5 text-red-400 text-xs">{exportError}</p>}

      {/* Filters */}
      <div className="flex-shrink-0 px-4 pt-3">
        <CreatorFilterBar opts={filterOpts} filters={filters} onChange={setFilters} isAdmin />
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="max-w-2xl mx-auto">
          {loading && list.length === 0 ? (
            <div className="space-y-3">
              {[0, 1, 2].map(i => <div key={i} className="h-40 rounded-2xl animate-pulse" style={{ background: "rgba(255,255,255,0.04)" }} />)}
            </div>
          ) : list.length === 0 ? (
            <p className="text-white/50 text-sm text-center py-16">
              {debouncedSearch.trim()
                ? "No creators match your search."
                : tab === 2 ? "No creators selected for this campaign yet."
                : tab === 1 ? "No creators shortlisted for this campaign yet."
                : "No applicants yet."}
            </p>
          ) : (
            <>
              {list.map(app => (
                <ApplicantCard
                  key={app.id}
                  app={app}
                  username={app.instagramHandle}
                  onUsernameClick={canViewCreatorProfile && app.creatorId ? () => setProfileCreatorId(app.creatorId!) : undefined}
                />
              ))}
              <PaginationBar page={page} totalPages={totalPages} loading={loading} onChange={setPage} />
            </>
          )}
        </div>
      </div>

      {/* Creator profile overlay — the list above stays mounted, so closing this
          returns to it with filters, tab, page and scroll exactly as left. */}
      {profileCreatorId && (
        <AdminCreatorProfileModal creatorId={profileCreatorId} onBack={() => setProfileCreatorId(null)} />
      )}

      {/* Export passphrase prompt — the CSV returns phone + email in bulk, so the
          server gates it on ADMIN_API_SECRET. Entered once per browser session. */}
      {askSecret && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }}>
          <div className="w-full max-w-sm rounded-2xl p-5" style={{ background: "#16161D", border: "1px solid rgba(255,255,255,0.1)" }}>
            <h3 className="text-white font-bold text-sm mb-1">Export passphrase</h3>
            <p className="text-white/50 text-xs mb-3">This download includes creator phone numbers and emails. Enter the admin export passphrase to continue.</p>
            <input
              type="password"
              autoFocus
              value={secretInput}
              onChange={e => setSecretInput(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && secretInput.trim()) runExport(secretInput); }}
              placeholder="Passphrase"
              className="w-full rounded-xl px-3 py-2.5 text-sm text-white placeholder:text-white/40 outline-none mb-2"
              style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)" }}
            />
            {exportError && <p className="text-red-400 text-xs mb-2">{exportError}</p>}
            <div className="flex gap-2 mt-1">
              <button onClick={() => { setAskSecret(false); setExportError(null); setSecretInput(""); }}
                className="flex-1 py-2 rounded-xl text-white/80 text-sm font-semibold"
                style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)" }}>
                Cancel
              </button>
              <button onClick={() => runExport(secretInput)} disabled={exporting || !secretInput.trim()}
                className="flex-1 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-50" style={{ background: PINK }}>
                {exporting ? "Exporting…" : "Download"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
