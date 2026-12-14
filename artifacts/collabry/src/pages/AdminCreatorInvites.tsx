import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Search, X, Send, Check, Trash2, History, Settings } from "lucide-react";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import { goBack } from "@/lib/adminReturnTo";

const POPPINS = "'Poppins', sans-serif";
const PINK = "#E14F69";
const inputClass = "w-full bg-transparent border border-white/20 rounded-lg px-3 py-2.5 text-white text-sm outline-none focus:border-[#E14F69] placeholder:text-white/70 transition-all";

type Creator = { id: string; fullName: string | null; instagramHandle: string; followerCount: number | null; profilePhotoUrl?: string | null; hasPhone: boolean };
type SummaryT = { sent: number; failed: number; skippedNoPhone: number; total: number };
type HistoryRow = {
  id: string; creatorName: string | null; instagramHandle: string | null;
  brandName: string; campaignName: string; status: string;
  errorText: string | null; createdAt: string;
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

  // ── History ──
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [histTotal, setHistTotal] = useState(0);
  const [histPage, setHistPage] = useState(1);
  const loadHistory = useCallback(async (page: number) => {
    try {
      const r = await adminFetch(`/api/admin/creator-invites/history?page=${page}&limit=30`);
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setHistory(Array.isArray(d.history) ? d.history : []); setHistTotal(d.total ?? 0); }
    } catch { /* ignore */ }
  }, [adminFetch]);
  useEffect(() => { if (tab === "history") loadHistory(histPage); }, [tab, histPage, loadHistory]);

  const histPages = Math.min(10, Math.ceil(histTotal / 30));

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
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-white/60 text-xs border-b border-white/10">
                    <th className="text-left px-4 py-2.5 font-medium">Creator</th>
                    <th className="text-left px-4 py-2.5 font-medium">Brand</th>
                    <th className="text-left px-4 py-2.5 font-medium">Campaign</th>
                    <th className="text-left px-4 py-2.5 font-medium">Status</th>
                    <th className="text-left px-4 py-2.5 font-medium">Admin</th>
                    <th className="text-left px-4 py-2.5 font-medium">When</th>
                  </tr>
                </thead>
                <tbody>
                  {history.length === 0 ? (
                    <tr><td colSpan={6} className="text-white/40 text-center py-10">No invites sent yet.</td></tr>
                  ) : history.map(h => (
                    <tr key={h.id} className="border-b border-white/5">
                      <td className="px-4 py-2.5 text-white/90">
                        <div className="truncate max-w-[160px]">{h.creatorName || "—"}</div>
                        <div className="text-white/50 text-xs truncate max-w-[160px]">@{h.instagramHandle}</div>
                      </td>
                      <td className="px-4 py-2.5 text-white/80 truncate max-w-[140px]">{h.brandName}</td>
                      <td className="px-4 py-2.5 text-white/80 truncate max-w-[140px]">{h.campaignName}</td>
                      <td className="px-4 py-2.5">
                        <span className={`text-[11px] px-2 py-0.5 rounded-full ${STATUS_STYLE[h.status] ?? "bg-white/10 text-white/70"}`}>
                          {h.status === "SKIPPED_NO_PHONE" ? "No phone" : h.status === "SENT" ? "Sent" : "Failed"}
                        </span>
                        {h.status === "FAILED" && h.errorText && <span className="block text-red-400/60 text-[10px] mt-0.5 truncate max-w-[160px]" title={h.errorText}>{h.errorText}</span>}
                      </td>
                      <td className="px-4 py-2.5 text-white/60 text-xs truncate max-w-[120px]">{h.adminName || h.adminUsername || h.adminEmail || "—"}</td>
                      <td className="px-4 py-2.5 text-white/60 text-xs whitespace-nowrap">{new Date(h.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {histPages > 1 && (
              <div className="flex items-center justify-center gap-1 py-3 border-t border-white/10">
                {Array.from({ length: histPages }, (_, i) => i + 1).map(pg => (
                  <button key={pg} onClick={() => setHistPage(pg)}
                    className="w-8 h-8 rounded-lg text-xs font-medium"
                    style={{ background: histPage === pg ? PINK : "rgba(255,255,255,0.06)", color: histPage === pg ? "white" : "rgba(255,255,255,0.70)" }}>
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
