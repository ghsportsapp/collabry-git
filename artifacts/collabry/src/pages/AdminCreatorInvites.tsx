import { useState, useEffect, useCallback, useRef } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Search, X, Send, Check, Trash2, History, Settings, ChevronDown, ChevronRight, Upload } from "lucide-react";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import { goBack } from "@/lib/adminReturnTo";

const POPPINS = "'Poppins', sans-serif";
const PINK = "#E14F69";
const inputClass = "w-full bg-transparent border border-white/20 rounded-lg px-3 py-2.5 text-white text-sm outline-none focus:border-[#E14F69] placeholder:text-white/70 transition-all";

type Creator = { id: string; fullName: string | null; instagramHandle: string; followerCount: number | null; profilePhotoUrl?: string | null; hasPhone: boolean };
type SummaryT = { sent: number; failed: number; skippedNoPhone: number; total: number };
type HistoryGroup = {
  brandName: string; campaignName: string;
  total: number; sent: number; skipped: number; failed: number;
  lastSentAt: string;
};
type DetailRow = {
  id: string; creatorName: string | null; instagramHandle: string | null;
  status: string; errorText: string | null; createdAt: string;
  adminName: string | null; adminUsername: string | null; adminEmail: string | null;
};

const STATUS_STYLE: Record<string, string> = {
  SENT: "bg-green-500/20 text-green-400",
  FAILED: "bg-red-500/20 text-red-400",
  SKIPPED_NO_PHONE: "bg-yellow-400/20 text-yellow-300",
};

export default function AdminCreatorInvites() {
  const { adminFetch } = useAdminAuth();
  const [, navigate] = useLocation();
  const [tab, setTab] = useState<"send" | "history">("send");
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const showToast = (msg: string, ok = true) => { setToast({ msg, ok }); setTimeout(() => setToast(null), 3500); };

  // ── Search ──
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Creator[]>([]);
  const [searching, setSearching] = useState(false);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) { setResults([]); return; }
    setSearching(true);
    try {
      const r = await adminFetch(`/api/admin/creator-invites/search?q=${encodeURIComponent(q)}`);
      const d = await r.json().catch(() => ({}));
      if (r.ok) setResults(Array.isArray(d.creators) ? d.creators : []);
    } catch { /* ignore */ }
    finally { setSearching(false); }
  }, [adminFetch, query]);

  // ── Persistent selection (survives new searches) ──
  const [selected, setSelected] = useState<Record<string, Creator>>({});
  const selectedList = Object.values(selected);
  const toggle = (c: Creator) => setSelected(prev => {
    const next = { ...prev };
    if (next[c.id]) delete next[c.id]; else next[c.id] = c;
    return next;
  });
  const clearSelection = () => setSelected({});

  // ── CSV upload → match usernames → merge into selection ──
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvResult, setCsvResult] = useState<{ matched: number; notFound: string[]; noPhone: number } | null>(null);
  const [showNotFound, setShowNotFound] = useState(false);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  const parseCsvUsernames = (text: string): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      // Single-column CSV: take the first cell, strip surrounding quotes.
      let cell = (lines[i].split(",")[0] ?? "").trim().replace(/^"|"$/g, "").trim();
      cell = cell.replace(/^@+/, "").trim();
      if (!cell) continue;
      // Skip a likely header row (first non-blank cell that isn't a plausible username).
      if (i === 0 && !/^[A-Za-z0-9._]+$/.test(cell)) continue;
      const key = cell.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cell);
    }
    return out;
  };

  const handleCsvFile = async (file: File | null) => {
    if (!file) return;
    setCsvBusy(true); setCsvResult(null); setShowNotFound(false);
    try {
      const text = await file.text();
      const usernames = parseCsvUsernames(text);
      if (usernames.length === 0) { showToast("No usernames found in that file", false); return; }
      if (usernames.length > 1000) { showToast("Too many usernames (max 1000 per upload)", false); return; }

      const r = await adminFetch(`/api/admin/creator-invites/match-usernames`, {
        method: "POST",
        body: JSON.stringify({ usernames }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(d.error ?? "Could not match usernames", false); return; }

      const matched: Creator[] = Array.isArray(d.matched)
        ? d.matched.map((m: any) => ({ id: m.id, fullName: m.fullName ?? null, instagramHandle: m.instagramHandle, followerCount: null, hasPhone: !!m.hasPhone }))
        : [];
      const notFound: string[] = Array.isArray(d.notFound) ? d.notFound : [];

      // Merge matched into the existing tray, dedupe by id.
      setSelected(prev => {
        const next = { ...prev };
        for (const c of matched) next[c.id] = c;
        return next;
      });

      setCsvResult({ matched: matched.length, notFound, noPhone: matched.filter(c => !c.hasPhone).length });
      showToast(`${matched.length} creator${matched.length === 1 ? "" : "s"} added from CSV`);
    } catch { showToast("Could not read that file", false); }
    finally { setCsvBusy(false); }
  };

  // ── Brand / campaign names ──
  const [brandName, setBrandName] = useState("");
  const [campaignName, setCampaignName] = useState("");

  // ── Send ──
  const [sending, setSending] = useState(false);
  const [summary, setSummary] = useState<SummaryT | null>(null);

  const canSend = selectedList.length > 0 && brandName.trim() !== "" && campaignName.trim() !== "" && !sending;

  const doSend = async () => {
    if (!canSend) return;
    if (!window.confirm(`Send WhatsApp invite to ${selectedList.length} creator${selectedList.length > 1 ? "s" : ""}?`)) return;
    setSending(true); setSummary(null);
    try {
      const r = await adminFetch(`/api/admin/creator-invites/send`, {
        method: "POST",
        body: JSON.stringify({ creatorIds: selectedList.map(c => c.id), brandName: brandName.trim(), campaignName: campaignName.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(d.error ?? "Send failed", false); return; }
      setSummary(d as SummaryT);
      clearSelection();
      showToast("Invites processed");
    } catch { showToast("Network error — please try again", false); }
    finally { setSending(false); }
  };

  // ── Configurable AiSensy campaign name ──
  const [cfgName, setCfgName] = useState("");
  const [cfgSaving, setCfgSaving] = useState(false);
  const loadConfig = useCallback(async () => {
    try {
      const r = await adminFetch(`/api/admin/creator-invites/config`);
      const d = await r.json().catch(() => ({}));
      if (r.ok) setCfgName(d.campaignName ?? "");
    } catch { /* ignore */ }
  }, [adminFetch]);
  useEffect(() => { loadConfig(); }, [loadConfig]);
  const saveConfig = async () => {
    const v = cfgName.trim();
    if (!v) { showToast("Campaign name cannot be empty", false); return; }
    setCfgSaving(true);
    try {
      const r = await adminFetch(`/api/admin/creator-invites/config`, { method: "PATCH", body: JSON.stringify({ campaignName: v }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { showToast(d.error ?? "Could not save", false); return; }
      setCfgName(d.campaignName ?? v);
      showToast("AiSensy campaign name updated");
    } catch { showToast("Network error", false); }
    finally { setCfgSaving(false); }
  };

  // ── History: campaign groups ──
  const GROUP_LIMIT = 20;
  const [groups, setGroups] = useState<HistoryGroup[]>([]);
  const [groupTotal, setGroupTotal] = useState(0);
  const [groupPage, setGroupPage] = useState(1);
  const loadGroups = useCallback(async (page: number) => {
    try {
      const r = await adminFetch(`/api/admin/creator-invites/history/groups?page=${page}&limit=${GROUP_LIMIT}`);
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setGroups(Array.isArray(d.groups) ? d.groups : []); setGroupTotal(d.total ?? 0); }
    } catch { /* ignore */ }
  }, [adminFetch]);
  useEffect(() => { if (tab === "history") loadGroups(groupPage); }, [tab, groupPage, loadGroups]);
  const groupPages = Math.min(10, Math.ceil(groupTotal / GROUP_LIMIT));

  // ── History: drill-down detail for the expanded group ──
  const DETAIL_LIMIT = 30;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailRow[]>([]);
  const [detailTotal, setDetailTotal] = useState(0);
  const [detailPage, setDetailPage] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);
  const groupKey = (g: HistoryGroup) => `${g.brandName}\u0000${g.campaignName}`;

  const loadDetail = useCallback(async (brandName: string, campaignName: string, page: number) => {
    setDetailLoading(true);
    try {
      const r = await adminFetch(
        `/api/admin/creator-invites/history/detail?brandName=${encodeURIComponent(brandName)}&campaignName=${encodeURIComponent(campaignName)}&page=${page}&limit=${DETAIL_LIMIT}`
      );
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setDetail(Array.isArray(d.detail) ? d.detail : []); setDetailTotal(d.total ?? 0); }
    } catch { /* ignore */ }
    finally { setDetailLoading(false); }
  }, [adminFetch]);

  const toggleGroup = (g: HistoryGroup) => {
    const key = groupKey(g);
    if (openKey === key) { setOpenKey(null); return; }
    setOpenKey(key); setDetail([]); setDetailTotal(0); setDetailPage(1);
    loadDetail(g.brandName, g.campaignName, 1);
  };
  const detailPages = Math.min(10, Math.ceil(detailTotal / DETAIL_LIMIT));

  return (
    <div className="min-h-screen" style={{ background: "#0A0A0F", fontFamily: POPPINS }}>
      {toast && <div className={`fixed top-4 right-4 z-50 px-4 py-3 rounded-xl text-sm text-white shadow-lg ${toast.ok ? "bg-green-700/90" : "bg-red-700/90"}`}>{toast.msg}</div>}

      <div className="max-w-5xl mx-auto px-4 py-6">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <button onClick={() => goBack(navigate, "/admin-collabryangad")} className="text-white/70 hover:text-white"><ArrowLeft className="w-5 h-5" /></button>
          <div>
            <h1 className="text-white font-bold text-xl">Creator Invites</h1>
            <p className="text-white/60 text-xs">Bulk-invite ACTIVE creators to a campaign via WhatsApp.</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 mb-6">
          {([["send", "Send Invites", Send], ["history", "History", History]] as const).map(([t, label, Icon]) => (
            <button key={t} onClick={() => setTab(t)}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all"
              style={{ background: tab === t ? PINK : "rgba(255,255,255,0.06)", color: tab === t ? "white" : "rgba(255,255,255,0.70)" }}>
              <Icon className="w-4 h-4" /> {label}
            </button>
          ))}
        </div>

        {tab === "send" && (
          <div className="grid md:grid-cols-2 gap-6">
            {/* Left: search + results */}
            <div>
              <div className="flex gap-2 mb-3">
                <div className="flex-1 relative">
                  <Search className="w-4 h-4 text-white/50 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input className={inputClass + " pl-9"} value={query} placeholder="Search by username…"
                    autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") runSearch(); }} />
                </div>
                <button onClick={runSearch} disabled={searching} className="px-4 py-2.5 rounded-lg text-white text-sm font-semibold disabled:opacity-50" style={{ background: PINK }}>
                  {searching ? "…" : "Search"}
                </button>
              </div>

              {/* CSV upload (client-side parse → match) */}
              <div className="mb-3">
                <input ref={csvInputRef} type="file" accept=".csv,text/csv,text/plain" className="hidden"
                  onChange={e => { const f = e.target.files?.[0] ?? null; handleCsvFile(f); e.target.value = ""; }} />
                <button onClick={() => csvInputRef.current?.click()} disabled={csvBusy}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-dashed border-white/25 text-white/80 hover:border-white/40 hover:text-white disabled:opacity-50 transition-all">
                  <Upload className="w-4 h-4" /> {csvBusy ? "Matching…" : "Upload CSV of usernames"}
                </button>
                <p className="text-white/40 text-[11px] mt-1.5">Single column of usernames (one per line). Matched ACTIVE creators are added to your selection; parsed in your browser — the file is not uploaded.</p>

                {csvResult && (
                  <div className="mt-2 rounded-lg border border-white/10 p-3 text-xs">
                    <p className="text-white/80">
                      <span className="text-green-400 font-semibold">{csvResult.matched}</span> matched ·{" "}
                      <span className="text-white/70 font-semibold">{csvResult.notFound.length}</span> not found ·{" "}
                      <span className="text-yellow-300 font-semibold">{csvResult.noPhone}</span> no phone
                    </p>
                    {csvResult.notFound.length > 0 && (
                      <>
                        <button onClick={() => setShowNotFound(v => !v)} className="mt-1.5 flex items-center gap-1 text-white/60 hover:text-white">
                          {showNotFound ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          {showNotFound ? "Hide" : "Show"} not-found usernames
                        </button>
                        {showNotFound && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                            {csvResult.notFound.map(u => (
                              <span key={u} className="px-2 py-0.5 rounded-full bg-white/10 text-white/60 text-[11px]">@{u}</span>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-white/10 overflow-hidden">
                {results.length === 0 ? (
                  <p className="text-white/40 text-sm text-center py-10">Search a username to find ACTIVE creators.</p>
                ) : results.map(c => {
                  const isSel = !!selected[c.id];
                  return (
                    <div key={c.id} onClick={() => toggle(c)}
                      className="flex items-center gap-3 px-3 py-2.5 border-b border-white/5 cursor-pointer hover:bg-white/5"
                      style={{ background: isSel ? "rgba(225,79,105,0.10)" : "transparent" }}>
                      <div className="w-5 h-5 rounded border flex items-center justify-center flex-shrink-0"
                        style={{ background: isSel ? PINK : "transparent", borderColor: isSel ? PINK : "rgba(255,255,255,0.25)" }}>
                        {isSel && <Check className="w-3.5 h-3.5 text-white" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-white text-sm font-medium truncate">{c.fullName || c.instagramHandle}</p>
                        <p className="text-white/60 text-xs truncate">@{c.instagramHandle} · {c.followerCount?.toLocaleString("en-IN") ?? "—"}</p>
                      </div>
                      {!c.hasPhone && <span className="text-[10px] px-2 py-0.5 rounded-full bg-yellow-400/20 text-yellow-300 flex-shrink-0">no phone</span>}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: selection tray + send */}
            <div className="space-y-4">
              {/* Config */}
              <div className="rounded-xl border border-white/10 p-4">
                <div className="flex items-center gap-2 mb-2">
                  <Settings className="w-4 h-4 text-white/60" />
                  <p className="text-white/80 text-xs font-semibold uppercase tracking-wider">AiSensy Campaign</p>
                </div>
                <div className="flex gap-2">
                  <input className={inputClass} value={cfgName} onChange={e => setCfgName(e.target.value)} placeholder="automation_creator_seleted" />
                  <button onClick={saveConfig} disabled={cfgSaving} className="px-3 py-2.5 rounded-lg text-white/90 text-sm border border-white/15 disabled:opacity-50 flex-shrink-0">
                    {cfgSaving ? "…" : "Save"}
                  </button>
                </div>
                <p className="text-white/40 text-[11px] mt-1.5">Params: {"{{1}}"} creator name · {"{{2}}"} brand name · {"{{3}}"} campaign name.</p>
              </div>

              <div>
                <label className="block text-white/80 text-sm mb-1.5">Brand Name</label>
                <input className={inputClass} value={brandName} onChange={e => setBrandName(e.target.value)} placeholder="e.g. Evolve Snacks" />
              </div>
              <div>
                <label className="block text-white/80 text-sm mb-1.5">Campaign Name</label>
                <input className={inputClass} value={campaignName} onChange={e => setCampaignName(e.target.value)} placeholder="e.g. Diwali Reels Collab" />
              </div>

              {/* Selection tray */}
              <div className="rounded-xl border border-white/10 p-4">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-white/80 text-sm font-semibold">{selectedList.length} selected</p>
                  {selectedList.length > 0 && (
                    <button onClick={clearSelection} className="flex items-center gap-1 text-white/60 hover:text-white text-xs">
                      <Trash2 className="w-3.5 h-3.5" /> Clear
                    </button>
                  )}
                </div>
                {selectedList.length === 0 ? (
                  <p className="text-white/40 text-xs">Tick creators from the results. Your selection persists across searches.</p>
                ) : (
                  <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
                    {selectedList.map(c => (
                      <span key={c.id} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full text-xs"
                        style={{ background: "rgba(225,79,105,0.14)", color: "#f9a8b8" }}>
                        @{c.instagramHandle}
                        {!c.hasPhone && <span className="text-yellow-300/90">⚠</span>}
                        <button onClick={() => toggle(c)} className="hover:text-white"><X className="w-3 h-3" /></button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {selectedList.length > 50 && (
                <p className="text-white/50 text-[11px] -mb-1">
                  Sending runs sequentially (~200ms per message), so {selectedList.length} invites may take about {Math.ceil(selectedList.length * 0.2)}s.
                </p>
              )}

              <button onClick={doSend} disabled={!canSend}
                className="w-full py-3 rounded-xl text-white font-semibold flex items-center justify-center gap-2 disabled:opacity-40"
                style={{ background: PINK }}>
                <Send className="w-4 h-4" /> {sending ? "Sending…" : `Send to ${selectedList.length} creator${selectedList.length === 1 ? "" : "s"}`}
              </button>

              {summary && (
                <div className="rounded-xl p-4 text-sm" style={{ background: "rgba(34,197,94,0.08)", border: "1px solid rgba(34,197,94,0.25)" }}>
                  <p className="text-white font-semibold mb-1">Send complete</p>
                  <p className="text-white/80 text-xs">
                    Sent to {summary.sent} · Skipped {summary.skippedNoPhone} (no phone) · Failed {summary.failed} <span className="text-white/50">(of {summary.total})</span>
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "history" && (
          <div className="rounded-xl border border-white/10 overflow-hidden">
            {groups.length === 0 ? (
              <p className="text-white/40 text-sm text-center py-12">No invites sent yet.</p>
            ) : groups.map(g => {
              const key = groupKey(g);
              const isOpen = openKey === key;
              return (
                <div key={key} className="border-b border-white/5 last:border-b-0">
                  {/* Group row */}
                  <button onClick={() => toggleGroup(g)}
                    className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-white/5 transition-colors"
                    style={{ background: isOpen ? "rgba(225,79,105,0.06)" : "transparent" }}>
                    {isOpen ? <ChevronDown className="w-4 h-4 text-white/60 flex-shrink-0" /> : <ChevronRight className="w-4 h-4 text-white/60 flex-shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <p className="text-white text-sm font-medium truncate">
                        {g.brandName} <span className="text-white/40">·</span> {g.campaignName}
                        <span className="text-white/60 font-normal"> · {g.total} creator{g.total === 1 ? "" : "s"}</span>
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-green-500/20 text-green-400">{g.sent} sent</span>
                        {g.skipped > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-yellow-400/20 text-yellow-300">{g.skipped} no phone</span>}
                        {g.failed > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-500/20 text-red-400">{g.failed} failed</span>}
                      </div>
                    </div>
                    <span className="text-white/50 text-xs whitespace-nowrap flex-shrink-0 self-start mt-0.5">
                      {new Date(g.lastSentAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                    </span>
                  </button>

                  {/* Drill-down detail */}
                  {isOpen && (
                    <div className="bg-black/20 border-t border-white/5">
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-white/50 text-xs border-b border-white/10">
                              <th className="text-left px-4 py-2 font-medium">Creator</th>
                              <th className="text-left px-4 py-2 font-medium">Status</th>
                              <th className="text-left px-4 py-2 font-medium">Admin</th>
                              <th className="text-left px-4 py-2 font-medium">When</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detailLoading ? (
                              <tr><td colSpan={4} className="text-white/40 text-center py-6">Loading…</td></tr>
                            ) : detail.length === 0 ? (
                              <tr><td colSpan={4} className="text-white/40 text-center py-6">No rows.</td></tr>
                            ) : detail.map(d => (
                              <tr key={d.id} className="border-b border-white/5">
                                <td className="px-4 py-2 text-white/90">
                                  <div className="truncate max-w-[180px]">{d.creatorName || "—"}</div>
                                  <div className="text-white/50 text-xs truncate max-w-[180px]">@{d.instagramHandle}</div>
                                </td>
                                <td className="px-4 py-2">
                                  <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_STYLE[d.status] ?? "bg-white/10 text-white/70"}`}>
                                    {d.status === "SKIPPED_NO_PHONE" ? "No phone" : d.status === "SENT" ? "Sent" : "Failed"}
                                  </span>
                                  {d.status === "FAILED" && d.errorText && <span className="block text-red-400/60 text-[10px] mt-0.5 truncate max-w-[180px]" title={d.errorText}>{d.errorText}</span>}
                                </td>
                                <td className="px-4 py-2 text-white/60 text-xs truncate max-w-[120px]">{d.adminName || d.adminUsername || d.adminEmail || "—"}</td>
                                <td className="px-4 py-2 text-white/60 text-xs whitespace-nowrap">{new Date(d.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {detailPages > 1 && (
                        <div className="flex items-center justify-center gap-1 py-2.5 border-t border-white/10">
                          {Array.from({ length: detailPages }, (_, i) => i + 1).map(pg => (
                            <button key={pg} onClick={() => { setDetailPage(pg); loadDetail(g.brandName, g.campaignName, pg); }}
                              className="w-7 h-7 rounded-lg text-xs font-medium"
                              style={{ background: detailPage === pg ? PINK : "rgba(255,255,255,0.06)", color: detailPage === pg ? "white" : "rgba(255,255,255,0.70)" }}>
                              {pg}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {groupPages > 1 && (
              <div className="flex items-center justify-center gap-1 py-3 border-t border-white/10">
                {Array.from({ length: groupPages }, (_, i) => i + 1).map(pg => (
                  <button key={pg} onClick={() => { setGroupPage(pg); setOpenKey(null); }}
                    className="w-8 h-8 rounded-lg text-xs font-medium"
                    style={{ background: groupPage === pg ? PINK : "rgba(255,255,255,0.06)", color: groupPage === pg ? "white" : "rgba(255,255,255,0.70)" }}>
                    {pg}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
