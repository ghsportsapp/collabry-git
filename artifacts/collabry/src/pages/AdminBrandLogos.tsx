import { useState, useEffect, useCallback, useRef } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Plus, Trash2, ArrowUp, ArrowDown, Image as ImageIcon } from "lucide-react";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import { prepareImageAnyRatio } from "@/lib/bannerImage";

const POPPINS = "'Poppins', sans-serif";
const PINK = "#E14F69";
const STRIP_BG = "#FCEEF4"; // faint pink — mirrors the public ticker strip
const BASE_URL = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");
const inputClass = "w-full bg-transparent border border-white/20 rounded-lg px-3 py-2 text-white text-sm outline-none focus:border-white/50 placeholder:text-white/40";

interface Logo {
  id: string; imageUrl: string; position: number;
  altText: string | null; isActive: boolean;
}

/** Upload a picked file through the shared image pipeline; returns the stored URL. */
async function uploadLogoImage(file: File): Promise<{ url: string } | { error: string }> {
  const prepared = await prepareImageAnyRatio(file);
  if ("error" in prepared) return { error: prepared.error };
  const fd = new FormData();
  fd.append("file", prepared.blob, "logo.webp");
  const r = await fetch(`${BASE_URL}/api/uploads/image`, { method: "POST", body: fd });
  if (!r.ok) return { error: "Upload failed" };
  const j = (await r.json()) as { objectPath?: string };
  if (!j.objectPath) return { error: "Upload failed" };
  return { url: j.objectPath };
}

export default function AdminBrandLogos() {
  const { adminFetch, adminId } = useAdminAuth();
  const [, navigate] = useLocation();

  const [logos, setLogos] = useState<Logo[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const addInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string, ok = true) => { setToast({ msg, ok }); setTimeout(() => setToast(null), 3500); };

  useEffect(() => { if (!adminId) navigate("/admin-collabryangad/login"); }, [adminId, navigate]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await adminFetch("/api/admin/brand-logos");
      if (r.ok) { const d = await r.json(); setLogos(d.logos ?? []); }
    } catch { /* surfaced via empty state */ }
    finally { setLoading(false); }
  }, [adminFetch]);

  useEffect(() => { if (adminId) load(); }, [adminId, load]);

  const addLogo = async (file: File) => {
    setAdding(true);
    try {
      const up = await uploadLogoImage(file);
      if ("error" in up) { showToast(up.error, false); return; }
      const r = await adminFetch("/api/admin/brand-logos", { method: "POST", body: JSON.stringify({ imageUrl: up.url }) });
      if (r.ok) { await load(); showToast("Logo added"); }
      else showToast("Failed to add logo", false);
    } catch { showToast("Failed to add logo", false); }
    finally { setAdding(false); }
  };

  const deleteLogo = async (id: string) => {
    if (!confirm("Delete this logo? It will be removed from storage.")) return;
    try {
      const r = await adminFetch(`/api/admin/brand-logos/${id}`, { method: "DELETE" });
      if (r.ok) { setLogos(prev => prev.filter(l => l.id !== id)); showToast("Logo deleted"); }
      else showToast("Failed to delete", false);
    } catch { showToast("Failed to delete", false); }
  };

  const reorder = async (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= logos.length) return;
    const next = [...logos];
    [next[index], next[target]] = [next[target], next[index]];
    setLogos(next); // optimistic
    try {
      const r = await adminFetch("/api/admin/brand-logos/reorder", { method: "POST", body: JSON.stringify({ ids: next.map(l => l.id) }) });
      if (!r.ok) { await load(); showToast("Failed to reorder", false); }
    } catch { await load(); showToast("Failed to reorder", false); }
  };

  const patchLogo = async (id: string, body: Partial<Pick<Logo, "imageUrl" | "altText" | "isActive">>) => {
    const r = await adminFetch(`/api/admin/brand-logos/${id}`, { method: "PUT", body: JSON.stringify(body) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error ?? "Save failed"); }
    const d = await r.json();
    setLogos(prev => prev.map(l => l.id === id ? d.logo : l));
  };

  if (!adminId) return null;

  const activeCount = logos.filter(l => l.isActive).length;

  return (
    <div className="min-h-screen bg-[#0A0A0F]" style={{ fontFamily: POPPINS }}>
      <div className="max-w-4xl mx-auto px-5 py-8">
        <button onClick={() => navigate("/admin-collabryangad")} className="flex items-center gap-1.5 text-white/70 text-xs mb-5 hover:text-white">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Dashboard
        </button>
        <h1 className="text-2xl font-bold text-white mb-1">Logo Ticker</h1>
        <p className="text-white/60 text-sm mb-7">
          The scrolling brand-logo strip on the public landing pages. Upload logos, set the order (▲/▼), and toggle which ones show.
          Only <span className="text-white/80">Active</span> logos appear; the ticker is hidden entirely when none are active.
        </p>

        <div className="flex items-center justify-between mb-3">
          <h2 className="text-white font-semibold">Logos ({logos.length} · {activeCount} active)</h2>
          <input ref={addInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) addLogo(f); e.target.value = ""; }} />
          <button onClick={() => addInputRef.current?.click()} disabled={adding}
            className="flex items-center gap-1.5 px-4 py-2 rounded-full text-white text-sm font-semibold disabled:opacity-50" style={{ background: PINK }}>
            <Plus className="w-4 h-4" /> {adding ? "Uploading…" : "Add Logo"}
          </button>
        </div>
        <p className="text-white/40 text-[11px] mb-4">PNG, JPG or WEBP · max 5 MB · transparent logos look best (they sit on a white chip).</p>

        {loading ? (
          <p className="text-white/50 text-sm py-8 text-center">Loading…</p>
        ) : logos.length === 0 ? (
          <div className="rounded-2xl p-10 text-center bg-white/[0.03] border border-white/10">
            <p className="text-white/70 text-sm">No logos yet. Click “Add Logo” to upload the first one.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {logos.map((l, i) => (
              <LogoRow
                key={l.id}
                logo={l}
                index={i}
                total={logos.length}
                onPatch={patchLogo}
                onDelete={() => deleteLogo(l.id)}
                onReorder={reorder}
                onReplace={async (file) => {
                  const up = await uploadLogoImage(file);
                  if ("error" in up) { showToast(up.error, false); return; }
                  try { await patchLogo(l.id, { imageUrl: up.url }); showToast("Logo replaced"); }
                  catch (e: any) { showToast(e?.message ?? "Replace failed", false); }
                }}
                onError={(m) => showToast(m, false)}
              />
            ))}
          </div>
        )}
      </div>

      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-full text-sm text-white shadow-lg"
          style={{ background: toast.ok ? "#16a34a" : "#dc2626" }}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}

function LogoRow({ logo, index, total, onPatch, onDelete, onReorder, onReplace, onError }: {
  logo: Logo;
  index: number;
  total: number;
  onPatch: (id: string, body: Partial<Pick<Logo, "imageUrl" | "altText" | "isActive">>) => Promise<void>;
  onDelete: () => void;
  onReorder: (index: number, dir: -1 | 1) => void;
  onReplace: (file: File) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [alt, setAlt] = useState(logo.altText ?? "");
  const [replacing, setReplacing] = useState(false);
  const replaceRef = useRef<HTMLInputElement | null>(null);

  // Keep the local alt field in sync if the row object is replaced (e.g. after reorder reload).
  useEffect(() => { setAlt(logo.altText ?? ""); }, [logo.altText]);

  const saveAlt = async () => {
    const next = alt.trim();
    if (next === (logo.altText ?? "")) return;
    try { await onPatch(logo.id, { altText: next || null }); }
    catch (e: any) { onError(e?.message ?? "Save failed"); }
  };

  const toggleActive = async () => {
    try { await onPatch(logo.id, { isActive: !logo.isActive }); }
    catch (e: any) { onError(e?.message ?? "Save failed"); }
  };

  return (
    <div className="rounded-2xl p-4 bg-white/[0.04] border border-white/10 flex items-center gap-4">
      <span className="text-white/50 text-xs w-6 flex-shrink-0">#{index + 1}</span>

      {/* Preview on a white chip — exactly how it reads on the faint-pink strip */}
      <div className="rounded-lg p-2 flex items-center justify-center flex-shrink-0" style={{ background: STRIP_BG, height: 72, width: 140 }}>
        <div className="rounded-xl bg-white border border-black/10 shadow-sm flex items-center justify-center" style={{ height: 56, padding: "6px 14px" }}>
          <img src={logo.imageUrl} alt={logo.altText ?? ""} style={{ height: "100%", width: "auto", objectFit: "contain", maxWidth: 96 }} />
        </div>
      </div>

      {/* Alt text + status */}
      <div className="flex-1 min-w-0">
        <label className="flex items-center gap-1.5 text-white/70 text-[11px] mb-1"><ImageIcon className="w-3.5 h-3.5" /> Alt text (optional)</label>
        <input className={inputClass} placeholder="e.g. Acme Co." value={alt}
          onChange={e => setAlt(e.target.value)} onBlur={saveAlt} />
        <div className="mt-2 flex items-center gap-3">
          <button onClick={toggleActive}
            className="flex items-center gap-2 text-xs"
            title={logo.isActive ? "Active — click to hide" : "Hidden — click to show"}>
            <span className="relative inline-flex items-center" style={{ width: 34, height: 18 }}>
              <span className="absolute inset-0 rounded-full transition-colors" style={{ background: logo.isActive ? PINK : "rgba(255,255,255,0.18)" }} />
              <span className="absolute top-0.5 rounded-full bg-white transition-all" style={{ width: 14, height: 14, left: logo.isActive ? 18 : 2 }} />
            </span>
            <span className={logo.isActive ? "text-green-300" : "text-white/50"}>{logo.isActive ? "Active" : "Hidden"}</span>
          </button>
          <input ref={replaceRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
            onChange={async e => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; setReplacing(true); try { await onReplace(f); } finally { setReplacing(false); } }} />
          <button onClick={() => replaceRef.current?.click()} disabled={replacing} className="text-xs hover:opacity-80 disabled:opacity-50" style={{ color: PINK }}>
            {replacing ? "Uploading…" : "Replace image"}
          </button>
        </div>
      </div>

      {/* Reorder + delete */}
      <div className="flex items-center gap-1 flex-shrink-0">
        <button onClick={() => onReorder(index, -1)} disabled={index === 0} className="p-1.5 rounded-lg disabled:opacity-30 hover:bg-white/10" title="Move up"><ArrowUp className="w-4 h-4 text-white/80" /></button>
        <button onClick={() => onReorder(index, 1)} disabled={index === total - 1} className="p-1.5 rounded-lg disabled:opacity-30 hover:bg-white/10" title="Move down"><ArrowDown className="w-4 h-4 text-white/80" /></button>
        <button onClick={onDelete} className="p-1.5 rounded-lg hover:bg-red-500/15" title="Delete"><Trash2 className="w-4 h-4 text-red-400" /></button>
      </div>
    </div>
  );
}
