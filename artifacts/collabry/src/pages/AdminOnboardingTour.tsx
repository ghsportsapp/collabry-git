import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import { Save, ArrowLeft } from "lucide-react";

const POPPINS = "'Poppins', sans-serif";
const BASE_URL = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");
const PINK = "#E14F69";

const inputClass = "w-full px-4 py-3 rounded-xl text-white text-sm outline-none bg-white/5 border border-white/10 focus:border-white/30 transition-all";
const labelClass = "block text-white/90 text-sm mb-1.5";

interface TourStepCfg { id: string; title: string; message: string; enabled: boolean }

// Fixed 6 ids + human labels (what the step points at). Title/message are editable.
const TOUR_STEP_LABELS: Record<string, string> = {
  "first-deal": "“Get 20% off your first deal” card",
  "nav-search": "Search (header nav)",
  "nav-campaigns": "Campaigns (header nav)",
  "success-story": "“See Our Success Story” section",
  "nav-white-glove": "White Glove (header nav)",
  "nav-connect": "Connect Now (header nav — desktop only)",
};

export default function AdminOnboardingTour() {
  const { adminFetch } = useAdminAuth();
  const [, navigate] = useLocation();
  const [tourSteps, setTourSteps] = useState<TourStepCfg[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    adminFetch(`${BASE_URL}/api/platform-config/onboarding-tour`).then(r => r.ok ? r.json() : null)
      .then((d: { steps?: TourStepCfg[] } | null) => { if (d?.steps) setTourSteps(d.steps); }).catch(() => {});
  }, [adminFetch]);

  const setTourStep = (id: string, patch: Partial<TourStepCfg>) =>
    setTourSteps(steps => steps.map(s => s.id === id ? { ...s, ...patch } : s));

  const saveTour = async () => {
    setSaving(true); setMsg(null);
    try {
      const r = await adminFetch(`${BASE_URL}/api/admin/onboarding-tour`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ steps: tourSteps }),
      });
      setMsg(r.ok ? { text: "Saved", ok: true } : { text: "Error saving", ok: false });
    } catch { setMsg({ text: "Network error", ok: false }); }
    finally { setSaving(false); setTimeout(() => setMsg(null), 2500); }
  };

  return (
    <div className="min-h-screen bg-[#0A0A0F]" style={{ fontFamily: POPPINS }}>
      <header className="sticky top-0 z-50 bg-[#0A0A0F]/95 backdrop-blur-md border-b border-white/8">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center gap-4">
          <button onClick={() => navigate("/admin-collabryangad")} className="text-white/70 hover:text-white transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="text-2xl text-[#E14F69]" style={{ fontFamily: "'Macondo Swash Caps', cursive" }}>Collabry</span>
          <span className="text-white/70 text-lg">|</span>
          <span className="text-[#9CA3AF] text-sm">Onboarding Tour</span>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-8">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-white">Brand Onboarding Tour</h1>
          <p className="text-white/70 text-sm mt-1">
            The 6-step spotlight tour shown once to new brands on their first home visit. Edit each step's title and
            message, or turn a step off. Steps are fixed — they can't be reordered, added, or removed.
          </p>
        </div>

        {msg && (
          <div className={`mb-5 px-4 py-3 rounded-xl text-sm font-medium ${msg.ok ? "bg-green-500/15 text-green-400" : "bg-red-500/15 text-red-400"}`}>
            {msg.text}
          </div>
        )}

        <div className="bg-white/5 border border-white/10 rounded-2xl p-6">
          {tourSteps.length === 0 ? (
            <p className="text-white/70 text-sm py-4">Loading…</p>
          ) : (
            <div className="space-y-4">
              {tourSteps.map((step, i) => (
                <div key={step.id} className="rounded-xl p-4" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)" }}>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="min-w-0">
                      <p className="text-white font-semibold text-sm">Step {i + 1}</p>
                      <p className="text-white/50 text-xs mt-0.5">{TOUR_STEP_LABELS[step.id] ?? step.id}</p>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer flex-shrink-0">
                      <span className="text-white/70 text-xs">{step.enabled ? "Enabled" : "Disabled"}</span>
                      <button type="button" onClick={() => setTourStep(step.id, { enabled: !step.enabled })}
                        className="relative w-10 h-5 rounded-full transition-colors"
                        style={{ background: step.enabled ? PINK : "rgba(255,255,255,0.2)" }}>
                        <span className="absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all"
                          style={{ left: step.enabled ? 22 : 2 }} />
                      </button>
                    </label>
                  </div>
                  <label className={labelClass}>Title</label>
                  <input className={inputClass + " mb-3"} value={step.title}
                    onChange={e => setTourStep(step.id, { title: e.target.value })} />
                  <label className={labelClass}>Message</label>
                  <textarea rows={2} className={inputClass + " resize-none"} value={step.message}
                    onChange={e => setTourStep(step.id, { message: e.target.value })} />
                </div>
              ))}
            </div>
          )}
          <button onClick={saveTour} disabled={saving || tourSteps.length === 0}
            className="mt-5 flex items-center gap-2 px-6 py-2.5 rounded-xl font-semibold text-sm text-white disabled:opacity-60"
            style={{ background: PINK }}>
            <Save className="w-4 h-4" />{saving ? "Saving…" : "Save Tour"}
          </button>
        </div>
      </main>
    </div>
  );
}
