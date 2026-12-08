import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import { Save, ArrowLeft, RefreshCw, Download } from "lucide-react";

const POPPINS = "'Poppins', sans-serif";
const BASE_URL = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");
const PINK = "#E14F69";

const inputClass = "w-full px-4 py-3 rounded-xl text-white text-sm outline-none bg-white/5 border border-white/10 focus:border-white/30 transition-all";
const labelClass = "block text-white/90 text-sm mb-1.5";

interface LeadPopupContent {
  heading: string;
  subheading: string;
  message: string;
  buttonText: string;
  imageUrl: string;
  thankYouText: string;
  enabled: boolean;
}

interface Lead {
  id: string;
  phone: string;
  source: string;
  referrer: string | null;
  utm: Record<string, string> | null;
  status: "NEW" | "CONTACTED";
  whatsappSentAt: string | null;
  submitCount: number;
  createdAt: string;
  updatedAt: string;
}

const POPUP_DEFAULT: LeadPopupContent = {
  heading: "", subheading: "", message: "", buttonText: "", imageUrl: "", thankYouText: "", enabled: true,
};

function PopupSettingsCard({ adminFetch }: { adminFetch: (p: string, o?: RequestInit) => Promise<Response> }) {
  const [cfg, setCfg] = useState<LeadPopupContent>(POPUP_DEFAULT);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    adminFetch(`${BASE_URL}/api/platform-config/lead-popup`).then(r => r.ok ? r.json() : null)
      .then((d: LeadPopupContent | null) => { if (d) setCfg(d); })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, [adminFetch]);

  const set = (k: keyof LeadPopupContent) => (v: string) => setCfg(c => ({ ...c, [k]: v }));

  const save = async () => {
    setSaving(true); setMsg(null);
    try {
      const r = await adminFetch(`${BASE_URL}/api/admin/lead-popup`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      setMsg(r.ok ? { text: "Saved", ok: true } : { text: "Error saving", ok: false });
    } catch { setMsg({ text: "Network error", ok: false }); }
    finally { setSaving(false); setTimeout(() => setMsg(null), 2500); }
  };

  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-6 mb-6">
      <div className="flex items-start justify-between gap-3 mb-1">
        <h2 className="text-white font-semibold">Popup Settings</h2>
        <label className="flex items-center gap-2 cursor-pointer flex-shrink-0">
          <span className="text-white/70 text-xs">{cfg.enabled ? "Enabled" : "Disabled"}</span>
          <button type="button" onClick={() => setCfg(c => ({ ...c, enabled: !c.enabled }))}
            className="relative w-10 h-5 rounded-full transition-colors"
            style={{ background: cfg.enabled ? PINK : "rgba(255,255,255,0.2)" }}>
            <span className="absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all" style={{ left: cfg.enabled ? 22 : 2 }} />
          </button>
        </label>
      </div>
      <p className="text-white/70 text-sm mb-5">Exit-intent popup shown once to logged-out desktop visitors on the public /brand page.</p>

      {!loaded ? (
        <p className="text-white/70 text-sm py-2">Loading…</p>
      ) : (
        <>
          <div className="mb-4">
            <label className={labelClass}>Heading</label>
            <input className={inputClass} value={cfg.heading} onChange={e => set("heading")(e.target.value)} />
          </div>
          <div className="mb-4">
            <label className={labelClass}>Subheading (optional)</label>
            <input className={inputClass} value={cfg.subheading} onChange={e => set("subheading")(e.target.value)} />
          </div>
          <div className="mb-4">
            <label className={labelClass}>Message</label>
            <textarea rows={3} className={inputClass + " resize-none"} value={cfg.message} onChange={e => set("message")(e.target.value)} />
          </div>
          <div className="grid sm:grid-cols-2 gap-x-6">
            <div className="mb-4">
              <label className={labelClass}>Button text</label>
              <input className={inputClass} value={cfg.buttonText} onChange={e => set("buttonText")(e.target.value)} />
            </div>
            <div className="mb-4">
              <label className={labelClass}>Image URL (optional)</label>
              <input className={inputClass} value={cfg.imageUrl} onChange={e => set("imageUrl")(e.target.value)} placeholder="https://…" />
            </div>
          </div>
          <div className="mb-5">
            <label className={labelClass}>Thank-you text (after submit)</label>
            <input className={inputClass} value={cfg.thankYouText} onChange={e => set("thankYouText")(e.target.value)} />
          </div>
          {msg && <p className={`mb-3 text-xs font-medium ${msg.ok ? "text-green-400" : "text-red-400"}`}>{msg.text}</p>}
          <button onClick={save} disabled={saving}
            className="flex items-center gap-2 px-6 py-2.5 rounded-xl font-semibold text-sm text-white disabled:opacity-60"
            style={{ background: PINK }}>
            <Save className="w-4 h-4" />{saving ? "Saving…" : "Save Popup"}
          </button>
        </>
      )}
    </div>
  );
}

function fmtDate(s: string): string {
  try { return new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }); }
  catch { return s; }
}

function LeadsList({ adminFetch }: { adminFetch: (p: string, o?: RequestInit) => Promise<Response> }) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    adminFetch(`${BASE_URL}/api/admin/leads`).then(r => r.ok ? r.json() : [])
      .then((d: Lead[]) => setLeads(Array.isArray(d) ? d : []))
      .catch(() => setLeads([]))
      .finally(() => setLoading(false));
  }, [adminFetch]);

  useEffect(() => { load(); }, [load]);

  const toggleStatus = async (lead: Lead) => {
    const next = lead.status === "NEW" ? "CONTACTED" : "NEW";
    setBusy(lead.id);
    try {
      const r = await adminFetch(`${BASE_URL}/api/admin/leads/${lead.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (r.ok) setLeads(ls => ls.map(l => l.id === lead.id ? { ...l, status: next } : l));
    } finally { setBusy(null); }
  };

  const exportCsv = () => {
    const header = ["Phone", "Status", "Submits", "Source", "WhatsApp sent", "Referrer", "UTM", "Created"];
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const rows = leads.map(l => [
      l.phone, l.status, String(l.submitCount), l.source,
      l.whatsappSentAt ? "yes" : "no", l.referrer ?? "",
      l.utm ? Object.entries(l.utm).map(([k, v]) => `${k}=${v}`).join("; ") : "",
      l.createdAt,
    ].map(x => esc(String(x))).join(","));
    const csv = [header.map(esc).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `collabry-leads-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-6">
      <div className="flex items-center justify-between mb-5 gap-3">
        <h2 className="text-white font-semibold">Captured Leads {leads.length > 0 && <span className="text-white/50 text-sm font-normal">({leads.length})</span>}</h2>
        <div className="flex gap-2">
          <button onClick={exportCsv} disabled={leads.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white disabled:opacity-40"
            style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.12)" }}>
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
          <button onClick={load} className="p-1.5 text-white/70 hover:text-white transition-colors"><RefreshCw className="w-4 h-4" /></button>
        </div>
      </div>

      {loading ? (
        <p className="text-white/70 text-sm py-4">Loading…</p>
      ) : leads.length === 0 ? (
        <p className="text-white/70 text-sm py-8 text-center">No leads captured yet.</p>
      ) : (
        <div className="rounded-2xl overflow-hidden" style={{ border: "1px solid rgba(255,255,255,0.08)" }}>
          {leads.map((l, i) => (
            <div key={l.id} className="px-4 py-3.5 flex items-center gap-3"
              style={{ background: i % 2 === 0 ? "rgba(255,255,255,0.02)" : "transparent", borderBottom: i < leads.length - 1 ? "1px solid rgba(255,255,255,0.05)" : "none" }}>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                  <p className="text-white text-sm font-medium">+91 {l.phone}</p>
                  {l.submitCount > 1 && <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold" style={{ background: "rgba(255,255,255,0.1)", color: "rgba(255,255,255,0.7)" }}>×{l.submitCount}</span>}
                  {l.whatsappSentAt && <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold" style={{ background: "rgba(16,185,129,0.15)", color: "#4ade80" }}>WhatsApp sent</span>}
                </div>
                <p className="text-white/55 text-xs">{fmtDate(l.createdAt)} · {l.source}{l.utm?.source ? ` · utm:${l.utm.source}` : ""}</p>
              </div>
              <button onClick={() => toggleStatus(l)} disabled={busy === l.id}
                className="px-3 py-1 rounded-full text-xs font-semibold flex-shrink-0 disabled:opacity-50"
                style={l.status === "CONTACTED"
                  ? { background: "rgba(16,185,129,0.18)", color: "#4ade80" }
                  : { background: PINK + "22", color: PINK, border: `1px solid ${PINK}55` }}>
                {l.status === "CONTACTED" ? "Contacted" : "New"}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AdminLeads() {
  const { adminFetch } = useAdminAuth();
  const [, navigate] = useLocation();

  return (
    <div className="min-h-screen bg-[#0A0A0F]" style={{ fontFamily: POPPINS }}>
      <header className="sticky top-0 z-50 bg-[#0A0A0F]/95 backdrop-blur-md border-b border-white/8">
        <div className="max-w-4xl mx-auto px-6 h-16 flex items-center gap-4">
          <button onClick={() => navigate("/admin-collabryangad")} className="text-white/70 hover:text-white transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="text-2xl text-[#E14F69]" style={{ fontFamily: "'Macondo Swash Caps', cursive" }}>Collabry</span>
          <span className="text-white/70 text-lg">|</span>
          <span className="text-[#9CA3AF] text-sm">Leads</span>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-8">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-white">Leads</h1>
          <p className="text-white/70 text-sm mt-1">Brand-landing exit-intent lead capture — edit the popup and review captured numbers.</p>
        </div>
        <PopupSettingsCard adminFetch={adminFetch} />
        <LeadsList adminFetch={adminFetch} />
      </main>
    </div>
  );
}
