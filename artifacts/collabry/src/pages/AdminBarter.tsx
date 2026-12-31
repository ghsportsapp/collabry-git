import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { Package, CheckCircle, XCircle, Clock, MessageSquare, Pause, Play, Users } from "lucide-react";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import AdminCampaignApplicants from "@/components/AdminCampaignApplicants";

const POPPINS = "'Poppins', sans-serif";
const PINK = "#E14F69";

const QUEUE_STATUSES = ["PENDING_APPROVAL","LIVE","HIDDEN","PAUSED","CREDIT_HOLD","REJECTED","EXPIRED"];

// Module-level so inputs keep a stable identity across renders (inline-defined
// components would remount and drop focus on every keystroke).
const EDIT_LBL = { color: "rgba(255,255,255,0.55)", fontFamily: POPPINS } as const;
const EDIT_INPUT = { background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", fontFamily: POPPINS } as const;
function EditField({ label, value, onChange, type = "text", disabled = false }: { label: string; value: string; onChange: (v: string) => void; type?: string; disabled?: boolean }) {
  return (
    <div>
      <label className="text-[10px] mb-0.5 block" style={EDIT_LBL}>{label}</label>
      <input type={type} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}
        className="w-full rounded-lg px-2.5 py-2 text-xs text-white outline-none disabled:opacity-40" style={EDIT_INPUT} />
    </div>
  );
}
function EditArea({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="text-[10px] mb-0.5 block" style={EDIT_LBL}>{label}</label>
      <textarea value={value} onChange={e => onChange(e.target.value)} rows={3}
        className="w-full rounded-lg px-2.5 py-2 text-xs text-white outline-none resize-none" style={EDIT_INPUT} />
    </div>
  );
}

export default function AdminBarter({ embedded = false }: { embedded?: boolean } = {}) {
  const { adminFetch, adminId } = useAdminAuth();
  const [, navigate] = useLocation();
  const [barters, setBarters] = useState<any[] | null>(null);
  const [queueStatus, setQueueStatus] = useState("PENDING_APPROVAL");
  const [selected, setSelected] = useState<any>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [holdMessage, setHoldMessage] = useState("");
  const [extendDays, setExtendDays] = useState("7");
  const [actionLoading, setActionLoading] = useState(false);
  const [showApplicants, setShowApplicants] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [refVideoInput, setRefVideoInput] = useState("");
  const [slotInput, setSlotInput] = useState("");
  const [maxSlots, setMaxSlots] = useState<number | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState<any>({});
  const [editSaving, setEditSaving] = useState(false);

  useEffect(() => { if (!adminId) navigate("/admin-collabryangad/login"); }, [adminId]);
  // Sync the editable fields to whichever barter campaign is open.
  useEffect(() => {
    setRefVideoInput(selected?.referenceVideoUrl ?? "");
    setSlotInput(selected ? String((parseInt(String(selected.slotCount ?? 0)) || 0) + 1) : "");
    setEditOpen(false);
    setEditForm(selected ? {
      name: selected.name ?? "", contentRequirements: selected.contentRequirements ?? "", script: selected.script ?? "",
      keyMessage: selected.keyMessage ?? "", dosAndDonts: selected.dosAndDonts ?? "",
      productName: selected.productName ?? "", productDescription: selected.productDescription ?? "",
      timelineDays: String(selected.timelineDays ?? ""), deliveryWindowDays: String(selected.deliveryWindowDays ?? ""),
      targetGender: selected.targetGender ?? "", targetAge: selected.targetAge ?? "", targetLocation: selected.targetLocation ?? "",
      productValueInr: String(selected.productValueInr ?? ""),
      amazonUrl: selected.amazonUrl ?? "",
    } : {});
  }, [selected?.id]);

  const saveEdit = async () => {
    if (!selected) return;
    setEditSaving(true);
    const pending = selected.status === "PENDING_APPROVAL";
    const payload: any = {
      name: editForm.name, contentRequirements: editForm.contentRequirements, script: editForm.script,
      keyMessage: editForm.keyMessage, dosAndDonts: editForm.dosAndDonts,
      productName: editForm.productName, productDescription: editForm.productDescription,
      timelineDays: editForm.timelineDays, deliveryWindowDays: editForm.deliveryWindowDays,
      targetGender: editForm.targetGender, targetAge: editForm.targetAge, targetLocation: editForm.targetLocation,
      amazonUrl: editForm.amazonUrl ?? "",
    };
    if (pending) payload.productValueInr = editForm.productValueInr;
    try {
      const r = await adminFetch(`/api/admin/barter/${selected.id}/edit`, { method: "POST", body: JSON.stringify(payload) });
      const d = await r.json();
      if (r.ok) {
        setMsg({ text: "Campaign details updated.", ok: true });
        setEditOpen(false);
        setSelected((prev: any) => prev ? { ...prev, ...payload } : prev);
        load();
      } else setMsg({ text: d.error ?? "Edit failed", ok: false });
    } catch { setMsg({ text: "Error occurred", ok: false }); }
    setEditSaving(false);
    setTimeout(() => setMsg(null), 5000);
  };

  // Max-slots cap (hint only — admins may exceed it).
  useEffect(() => {
    if (!adminId) return;
    adminFetch(`/api/admin/campaign-settings`).then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.max_barter_slots) setMaxSlots(parseInt(d.max_barter_slots)); }).catch(() => {});
  }, [adminId, adminFetch]);

  const load = useCallback(async () => {
    setBarters(null);
    try {
      const r = await adminFetch(`/api/admin/barter?status=${queueStatus}`);
      if (r.ok) setBarters(await r.json());
      else setBarters([]);
    } catch { setBarters([]); }
  }, [queueStatus, adminFetch]);

  useEffect(() => { if (adminId) load(); }, [load, adminId]);

  const doAction = async (action: "approve" | "reject" | "hold" | "pause" | "resume" | "extend" | "expire", payload?: any) => {
    if (!selected) return;
    setActionLoading(true);
    try {
      const r = await adminFetch(`/api/admin/barter/${selected.id}/${action}`, {
        method: "POST",
        body: JSON.stringify(payload ?? {}),
      });
      const d = await r.json();
      if (r.ok) {
        const done: Record<string, string> = {
          approve: "approved", reject: "rejected", hold: "put on hold",
          pause: "paused", resume: "resumed", extend: "extended", expire: "expired",
        };
        setMsg({ text: `Barter campaign ${done[action] ?? "updated"}. Status: ${d.status ?? "updated"}.`, ok: true });
        setSelected(null);
        load();
      } else {
        setMsg({ text: d.error ?? "Action failed", ok: false });
      }
    } catch { setMsg({ text: "Error occurred", ok: false }); }
    setActionLoading(false);
    setTimeout(() => setMsg(null), 5000);
  };

  // Increase slots without closing the detail panel. Increase-only, credit-neutral.
  const increaseBarterSlots = async (newValue: number) => {
    if (!selected) return;
    setActionLoading(true);
    try {
      const r = await adminFetch(`/api/admin/barter/${selected.id}/increase-slots`, {
        method: "POST", body: JSON.stringify({ slotCount: newValue }),
      });
      const d = await r.json();
      if (r.ok) {
        setMsg({ text: `Slots increased to ${d.slotCount}. No credits charged.`, ok: true });
        setSelected((prev: any) => prev ? { ...prev, slotCount: d.slotCount, slotsFilled: d.slotsFilled, status: d.status } : prev);
        setBarters(prev => prev ? prev.map((b: any) => b.id === selected.id ? { ...b, slotCount: d.slotCount, slotsFilled: d.slotsFilled, status: d.status } : b) : prev);
      } else setMsg({ text: d.error ?? "Failed to increase slots", ok: false });
    } catch { setMsg({ text: "Error occurred", ok: false }); }
    setActionLoading(false);
    setTimeout(() => setMsg(null), 5000);
  };

  // Set/clear the reference video URL without closing the detail panel.
  const saveBarterRefVideo = async (url: string) => {
    if (!selected) return;
    setActionLoading(true);
    try {
      const r = await adminFetch(`/api/admin/barter/${selected.id}/reference-video`, {
        method: "POST", body: JSON.stringify({ url }),
      });
      const d = await r.json();
      if (r.ok) {
        setMsg({ text: url ? "Reference video saved." : "Reference video cleared.", ok: true });
        setSelected((prev: any) => prev ? { ...prev, referenceVideoUrl: d.referenceVideoUrl } : prev);
        setBarters(prev => prev ? prev.map((b: any) => b.id === selected.id ? { ...b, referenceVideoUrl: d.referenceVideoUrl } : b) : prev);
      } else setMsg({ text: d.error ?? "Failed to save video", ok: false });
    } catch { setMsg({ text: "Error occurred", ok: false }); }
    setActionLoading(false);
    setTimeout(() => setMsg(null), 5000);
  };

  if (!adminId) return null;

  const fmtDate = (d: string) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—";
  const fmtK = (n: number) => n >= 1000 ? `${(n/1000).toFixed(0)}K` : String(n ?? 0);

  const inner = (
    <>
      {!embedded && (
        <div className="mb-6">
          <button onClick={() => navigate("/admin-collabryangad")} className="text-white/70 text-xs mb-1 hover:text-white/80">← Dashboard</button>
          <h1 className="text-white font-bold text-2xl">Barter Campaign Review</h1>
          <p className="text-white/70 text-sm mt-1">Review and moderate barter campaign submissions</p>
        </div>
      )}

      {msg && (
          <div className="rounded-xl p-3 mb-4" style={{ background: msg.ok ? "rgba(16,185,129,0.1)" : "rgba(239,68,68,0.1)", border: `1px solid ${msg.ok ? "rgba(16,185,129,0.2)" : "rgba(239,68,68,0.2)"}` }}>
            <p className="text-sm" style={{ color: msg.ok ? "#10B981" : "#EF4444" }}>{msg.text}</p>
          </div>
        )}

        {/* Queue filter */}
        <div className="flex gap-2 flex-wrap mb-5">
          {QUEUE_STATUSES.map(s => (
            <button key={s} onClick={() => { setQueueStatus(s); setSelected(null); }}
              className="px-3 py-1.5 rounded-full text-xs font-semibold"
              style={{ background: queueStatus === s ? PINK : "rgba(255,255,255,0.08)", color: queueStatus === s ? "#fff" : "rgba(255,255,255,0.8)" }}>
              {s.replace("_", " ")}
            </button>
          ))}
        </div>

        <div className="flex gap-4">
          {/* List */}
          <div className="flex-1 space-y-2">
            {barters === null ? (
              [1,2,3].map(i => <div key={i} className="h-28 rounded-2xl animate-pulse" style={{ background: "rgba(255,255,255,0.05)" }} />)
            ) : barters.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-white/70 text-sm">No {queueStatus.toLowerCase().replace("_", " ")} campaigns</p>
              </div>
            ) : barters.map(b => (
              <button key={b.id} onClick={() => setSelected(b)}
                className="w-full text-left rounded-2xl p-4 transition-all"
                style={{ background: selected?.id === b.id ? "rgba(240,24,122,0.08)" : "rgba(255,255,255,0.04)", border: `1px solid ${selected?.id === b.id ? "rgba(240,24,122,0.25)" : "rgba(255,255,255,0.07)"}` }}>
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="min-w-0">
                    <p className="text-white font-semibold text-sm truncate">{b.name}</p>
                    <p className="text-white/70 text-xs">{b.brandName} · {b.contentType}</p>
                  </div>
                  {queueStatus === "PENDING_APPROVAL" && b.hoursWaiting > 36 && (
                    <span className="px-2 py-0.5 rounded-full text-xs font-semibold flex-shrink-0" style={{ background: "rgba(239,68,68,0.15)", color: "#EF4444" }}>
                      {b.hoursWaiting}h waiting
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs text-white/70">
                  <span className="flex items-center gap-1"><Package className="w-3.5 h-3.5" />{b.productName}</span>
                  <span>₹{parseFloat(b.productValueInr ?? 0).toLocaleString("en-IN")}</span>
                  <span>{b.slotCount} slots</span>
                  <span className="flex items-center gap-1"><Users className="w-3.5 h-3.5" />{b.totalApps ?? 0} apps</span>
                  <span>{fmtDate(b.createdAt)}</span>
                </div>
                {b.categories?.length > 0 && (
                  <div className="flex gap-1.5 mt-2 flex-wrap">
                    {b.categories.map((c: any, i: number) => (
                      <span key={i} className="px-2 py-0.5 rounded-full text-xs" style={{ background: "rgba(255,255,255,0.06)", color: "rgba(255,255,255,0.7)" }}>{c.name}</span>
                    ))}
                  </div>
                )}
              </button>
            ))}
          </div>

          {/* Detail panel */}
          {selected && (
            <div className="flex-shrink-0" style={{ width: "440px" }}>
              <div className="rounded-2xl flex flex-col" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.09)", maxHeight: "calc(100vh - 180px)" }}>

                {/* Scrollable content */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">

                  {/* Header */}
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <p className="text-white font-bold text-base leading-snug" style={{ fontFamily: POPPINS }}>{selected.name}</p>
                      {(() => {
                        const st = (selected.status ?? queueStatus) as string;
                        const meta: Record<string, [string, string]> = {
                          LIVE: ["#10B981", "rgba(16,185,129,0.15)"],
                          HIDDEN: ["#8B5CF6", "rgba(139,92,246,0.15)"],
                          PAUSED: ["#F59E0B", "rgba(245,158,11,0.15)"],
                          EXPIRED: ["#6B7280", "rgba(107,114,128,0.12)"],
                          CANCELLED: ["#EF4444", "rgba(239,68,68,0.15)"],
                          REJECTED: ["#EF4444", "rgba(239,68,68,0.15)"],
                          CREDIT_HOLD: ["#F59E0B", "rgba(245,158,11,0.15)"],
                          PENDING_APPROVAL: ["#F59E0B", "rgba(245,158,11,0.15)"],
                        };
                        const [color, bg] = meta[st] ?? ["#F59E0B", "rgba(245,158,11,0.15)"];
                        return (
                          <span className="px-2 py-0.5 rounded-full text-xs font-semibold flex-shrink-0"
                            style={{ background: bg, color, fontFamily: POPPINS }}>
                            {st.replace(/_/g, " ")}
                          </span>
                        );
                      })()}
                    </div>
                    <p className="text-white/55 text-xs" style={{ fontFamily: POPPINS }}>{selected.brandName}</p>
                  </div>

                  <button onClick={() => setShowApplicants(true)}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-white text-sm font-semibold"
                    style={{ background: "rgba(240,24,122,0.14)", border: "1px solid rgba(240,24,122,0.4)", fontFamily: POPPINS }}>
                    <Users className="w-4 h-4" /> View Applicants{typeof selected.totalApps === "number" ? ` (${selected.totalApps})` : ""}
                  </button>

                  {/* Increase slots — admin-only; increase-only, credit-neutral */}
                  {["PENDING_APPROVAL","CREDIT_HOLD","LIVE","HIDDEN","PAUSED"].includes(selected.status) && (() => {
                    const cur = parseInt(String(selected.slotCount ?? 0)) || 0;
                    const next = parseInt(slotInput);
                    const valid = Number.isInteger(next) && next > cur;
                    return (
                      <div className="rounded-xl p-3" style={{ background: "rgba(59,130,246,0.06)", border: "1px solid rgba(59,130,246,0.18)" }}>
                        <p className="text-[10px] mb-1 font-semibold uppercase tracking-wide" style={{ color: "rgba(147,197,253,0.9)", fontFamily: POPPINS }}>Increase Slots</p>
                        <p className="text-white/55 text-[10px] mb-2" style={{ fontFamily: POPPINS }}>
                          Current: {selected.slotsFilled ?? 0} filled / {cur} total. Increase-only — no credits charged for the added slots.
                        </p>
                        <div className="flex gap-2">
                          <input type="number" value={slotInput} min={cur + 1} onChange={e => setSlotInput(e.target.value)}
                            className="w-20 px-2 py-1.5 rounded-lg text-white text-xs outline-none text-center"
                            style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.12)", fontFamily: POPPINS }} />
                          <button onClick={() => { if (valid) increaseBarterSlots(next); }}
                            disabled={actionLoading || !valid}
                            className="flex-1 py-1.5 rounded-lg text-white text-xs font-semibold disabled:opacity-40"
                            style={{ background: "rgba(59,130,246,0.25)", border: "1px solid rgba(59,130,246,0.4)", fontFamily: POPPINS }}>
                            Increase to {Number.isInteger(next) ? next : "—"}
                          </button>
                        </div>
                        {maxSlots !== null && (
                          <p className="text-white/45 text-[10px] mt-1.5" style={{ fontFamily: POPPINS }}>
                            Creation cap is {maxSlots} slots{next > maxSlots ? " — you're exceeding it (admin override)." : "."}
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  {/* Edit details — admin-only. Product value locked unless PENDING */}
                  {["PENDING_APPROVAL","LIVE","HIDDEN","PAUSED"].includes(selected.status) && (
                    <div className="rounded-xl" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.10)" }}>
                      <button onClick={() => setEditOpen(o => !o)} className="w-full flex items-center justify-between px-3 py-2.5 text-left">
                        <span className="text-white text-xs font-semibold uppercase tracking-wide" style={{ fontFamily: POPPINS }}>Edit Details</span>
                        <span className="text-white/60 text-xs">{editOpen ? "Close ▲" : "Open ▼"}</span>
                      </button>
                      {editOpen && (
                        <div className="px-3 pb-3 space-y-3">
                          <EditField label="Campaign name" value={editForm.name ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, name: v }))} />
                          <EditArea label="Content requirements (no contact info)" value={editForm.contentRequirements ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, contentRequirements: v }))} />
                          <EditArea label="Script" value={editForm.script ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, script: v }))} />
                          <EditArea label="Key message" value={editForm.keyMessage ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, keyMessage: v }))} />
                          <EditArea label="Dos & Don'ts" value={editForm.dosAndDonts ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, dosAndDonts: v }))} />
                          <EditField label="Destination link (optional — tracks clicks for deals that go live after saving)" type="url" value={editForm.amazonUrl ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, amazonUrl: v }))} />
                          <EditField label="Product name" value={editForm.productName ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, productName: v }))} />
                          <EditArea label="Product description" value={editForm.productDescription ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, productDescription: v }))} />
                          <div className="grid grid-cols-2 gap-2">
                            <EditField label="Timeline (7–14 days)" type="number" value={editForm.timelineDays ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, timelineDays: v }))} />
                            <EditField label="Delivery window (days)" type="number" value={editForm.deliveryWindowDays ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, deliveryWindowDays: v }))} />
                            <EditField label="Target gender" value={editForm.targetGender ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, targetGender: v }))} />
                            <EditField label="Target age" value={editForm.targetAge ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, targetAge: v }))} />
                            <EditField label="Target location" value={editForm.targetLocation ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, targetLocation: v }))} />
                          </div>
                          {(() => { const pending = selected.status === "PENDING_APPROVAL"; return (
                            <div className="rounded-lg p-2.5" style={{ background: pending ? "rgba(16,185,129,0.06)" : "rgba(255,255,255,0.03)", border: `1px solid ${pending ? "rgba(16,185,129,0.2)" : "rgba(255,255,255,0.08)"}` }}>
                              <p className="text-[10px] mb-2" style={{ color: pending ? "rgba(52,211,153,0.9)" : "rgba(255,255,255,0.4)", fontFamily: POPPINS }}>
                                {pending ? "Editable only while pending approval" : "Product value is locked once live"}
                              </p>
                              <EditField label="Product value ₹" type="number" disabled={!pending} value={editForm.productValueInr ?? ""} onChange={v => setEditForm((f: any) => ({ ...f, productValueInr: v }))} />
                            </div>
                          ); })()}
                          <button onClick={saveEdit} disabled={editSaving}
                            className="w-full py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-50"
                            style={{ background: PINK, fontFamily: POPPINS }}>
                            {editSaving ? "Saving…" : "Save Details"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Key metrics grid */}
                  <div className="grid grid-cols-2 gap-x-5 gap-y-3">
                    {([
                      ["Content Type", selected.contentType ?? "—"],
                      ["Slots", `${selected.slotsFilled ?? 0} / ${selected.slotCount ?? "—"}`],
                      ["Product Name", selected.productName ?? "—"],
                      ["Product Value", `₹${parseFloat(selected.productValueInr ?? 0).toLocaleString("en-IN")}`],
                      ["Timeline", selected.timelineDays ? `${selected.timelineDays} days` : "—"],
                      ["Target Gender", selected.targetGender ?? "—"],
                      ["Target Age", selected.targetAge ?? "—"],
                      ["Delivery Window", selected.deliveryWindowDays ? `${selected.deliveryWindowDays} days` : "—"],
                      ["Who Publishes", selected.whoPublishes ?? "—"],
                      ["Submitted", fmtDate(selected.createdAt)],
                      ...(selected.liveAt ? [["Live Since", fmtDate(selected.liveAt)]] as [string, string][] : []),
                      ...(selected.expiresAt ? [["Expires", fmtDate(selected.expiresAt)]] as [string, string][] : []),
                    ] as [string, string][]).map(([label, value]) => (
                      <div key={label}>
                        <p className="text-[10px] mb-0.5" style={{ color: "rgba(255,255,255,0.45)", fontFamily: POPPINS }}>{label}</p>
                        <p className="text-white text-xs font-medium" style={{ fontFamily: POPPINS }}>{value}</p>
                      </div>
                    ))}
                  </div>

                  {/* Target Location */}
                  <div>
                    <p className="text-[10px] mb-0.5" style={{ color: "rgba(255,255,255,0.45)", fontFamily: POPPINS }}>Target Location</p>
                    <p className="text-white text-xs font-medium" style={{ fontFamily: POPPINS }}>{selected.targetLocation ?? "—"}</p>
                  </div>

                  {/* Categories */}
                  <div>
                    <p className="text-[10px] mb-1.5" style={{ color: "rgba(255,255,255,0.45)", fontFamily: POPPINS }}>Categories</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(selected.categories ?? []).length === 0
                        ? <span className="text-white/60 text-xs">—</span>
                        : (selected.categories ?? []).map((c: any, i: number) => (
                          <span key={i} className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                            style={{ background: "rgba(255,255,255,0.08)", color: "rgba(255,255,255,0.80)", fontFamily: POPPINS }}>{c.name}</span>
                        ))}
                    </div>
                  </div>

                  {/* Long-form text fields */}
                  {([
                    ["Campaign Description", selected.description ?? selected.contentRequirements],
                    ["Reel Script", selected.script],
                    ["Key Message", selected.keyMessage],
                    ["Dos & Don'ts", selected.dosAndDonts],
                    ["Product Description", selected.productDescription],
                  ] as [string, string | null | undefined][]).filter(([, v]) => v).map(([label, value]) => (
                    <div key={label}>
                      <p className="text-[10px] mb-1" style={{ color: "rgba(255,255,255,0.45)", fontFamily: POPPINS }}>{label}</p>
                      <div className="rounded-xl p-3 overflow-hidden" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.07)" }}>
                        <p className="text-white/85 text-xs leading-relaxed whitespace-pre-wrap break-words" style={{ fontFamily: POPPINS, wordBreak: "break-word", overflowWrap: "break-word" }}>{value}</p>
                      </div>
                    </div>
                  ))}

                  {/* Reference Video URL — admin-only; shown to creators as a link-out */}
                  <div>
                    <p className="text-[10px] mb-1" style={{ color: "rgba(255,255,255,0.45)", fontFamily: POPPINS }}>Reference Video URL (shown to creators)</p>
                    <input type="url" value={refVideoInput} onChange={e => setRefVideoInput(e.target.value)}
                      placeholder="https://… (paste a link; leave empty to clear)"
                      className="w-full rounded-xl px-3 py-2 text-xs text-white outline-none"
                      style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.12)", fontFamily: POPPINS }} />
                    <div className="flex gap-2 mt-2">
                      <button onClick={() => saveBarterRefVideo(refVideoInput.trim())}
                        disabled={actionLoading || refVideoInput.trim() === (selected.referenceVideoUrl ?? "")}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white disabled:opacity-40"
                        style={{ background: PINK, fontFamily: POPPINS }}>Save Video</button>
                      {selected.referenceVideoUrl && (
                        <button onClick={() => { setRefVideoInput(""); saveBarterRefVideo(""); }}
                          disabled={actionLoading}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-40"
                          style={{ border: "1px solid rgba(255,255,255,0.18)", color: "rgba(255,255,255,0.8)", fontFamily: POPPINS }}>Clear</button>
                      )}
                    </div>
                    {selected.referenceVideoUrl && (
                      <a href={/^https?:\/\//i.test(selected.referenceVideoUrl) ? selected.referenceVideoUrl : `https://${selected.referenceVideoUrl}`}
                        target="_blank" rel="noopener noreferrer"
                        className="block text-[10px] mt-1.5 truncate hover:underline" style={{ color: PINK, fontFamily: POPPINS }}>
                        Current: {selected.referenceVideoUrl}
                      </a>
                    )}
                  </div>

                  {/* Product photos */}
                  {selected.productPhotos?.length > 0 && (
                    <div>
                      <p className="text-[10px] mb-1.5" style={{ color: "rgba(255,255,255,0.45)", fontFamily: POPPINS }}>Product Photos</p>
                      <div className="flex gap-2 flex-wrap">
                        {selected.productPhotos.map((url: string, i: number) => (
                          <button key={i} type="button"
                            onClick={() => window.open(/^https?:\/\//i.test(url) ? url : `https://${url}`, "_blank", "noopener,noreferrer")}
                            title="Open image in new tab"
                            className="rounded-lg overflow-hidden hover:opacity-80 transition-opacity cursor-pointer"
                            style={{ width: 64, height: 64, flexShrink: 0, padding: 0, border: "none", background: "none" }}>
                            <img src={url} alt={`Product ${i + 1}`}
                              className="w-full h-full object-cover"
                              onError={e => { (e.target as any).style.display = "none"; }} />
                          </button>
                        ))}
                      </div>
                      <div className="mt-2 space-y-1">
                        {selected.productPhotos.map((url: string, i: number) => (
                          <button key={i} type="button"
                            onClick={() => window.open(/^https?:\/\//i.test(url) ? url : `https://${url}`, "_blank", "noopener,noreferrer")}
                            className="block text-[10px] truncate hover:underline text-left w-full"
                            style={{ color: PINK, fontFamily: POPPINS, background: "none", border: "none", cursor: "pointer", padding: 0 }}>
                            Photo {i + 1}: {url}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Rejection reason (for rejected campaigns) */}
                  {selected.status === "REJECTED" && (selected.adminRejectionReason || selected.rejectionReason) && (
                    <div>
                      <p className="text-[10px] mb-1" style={{ color: "rgba(239,68,68,0.65)", fontFamily: POPPINS }}>Rejection Reason</p>
                      <div className="rounded-xl p-3" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.2)" }}>
                        <p className="text-red-300 text-xs leading-relaxed" style={{ fontFamily: POPPINS }}>{selected.adminRejectionReason ?? selected.rejectionReason}</p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Sticky actions footer */}
                {queueStatus === "PENDING_APPROVAL" && (
                  <div className="flex-shrink-0 p-4 space-y-2" style={{ borderTop: "1px solid rgba(255,255,255,0.07)" }}>
                    <p className="text-white/50 text-[10px] font-semibold uppercase tracking-wide" style={{ fontFamily: POPPINS }}>Review Actions</p>

                    <button onClick={() => doAction("approve")} disabled={actionLoading}
                      className="w-full py-2.5 rounded-xl text-white font-semibold text-sm flex items-center justify-center gap-2"
                      style={{ background: "#10B981", fontFamily: POPPINS }}>
                      <CheckCircle className="w-4 h-4" />Approve
                    </button>

                    <div>
                      <input value={holdMessage} onChange={e => setHoldMessage(e.target.value)} placeholder="Message to brand (optional)…"
                        className="w-full px-3 py-2 rounded-xl text-white text-xs outline-none mb-1"
                        style={{ background: "rgba(255,255,255,0.07)", border: "1px solid rgba(255,255,255,0.1)", fontFamily: POPPINS }} />
                      <button onClick={() => doAction("hold", { message: holdMessage || undefined })} disabled={actionLoading}
                        className="w-full py-2.5 rounded-xl text-white font-semibold text-sm flex items-center justify-center gap-2"
                        style={{ background: "rgba(245,158,11,0.3)", border: "1px solid rgba(245,158,11,0.4)", fontFamily: POPPINS }}>
                        <MessageSquare className="w-4 h-4" />Request Info
                      </button>
                    </div>

                    <div>
                      <input value={rejectReason} onChange={e => setRejectReason(e.target.value)} placeholder="Rejection reason *"
                        className="w-full px-3 py-2 rounded-xl text-white text-xs outline-none mb-1"
                        style={{ background: "rgba(255,255,255,0.07)", border: "1px solid rgba(255,255,255,0.1)", fontFamily: POPPINS }} />
                      <button onClick={() => {
                        if (!rejectReason.trim()) { setMsg({ text: "Rejection reason required", ok: false }); setTimeout(() => setMsg(null), 3000); return; }
                        doAction("reject", { reason: rejectReason });
                      }} disabled={actionLoading}
                        className="w-full py-2.5 rounded-xl text-red-400 font-semibold text-sm flex items-center justify-center gap-2"
                        style={{ background: "rgba(239,68,68,0.15)", border: "1px solid rgba(239,68,68,0.2)", fontFamily: POPPINS }}>
                        <XCircle className="w-4 h-4" />Reject
                      </button>
                    </div>
                  </div>
                )}

                {/* Live/Hidden actions: pause, extend, expire */}
                {["LIVE","HIDDEN"].includes(selected.status) && (
                  <div className="flex-shrink-0 p-4 space-y-2" style={{ borderTop: "1px solid rgba(255,255,255,0.07)" }}>
                    <p className="text-white/50 text-[10px] font-semibold uppercase tracking-wide" style={{ fontFamily: POPPINS }}>Actions</p>
                    <button onClick={() => { if (confirm("Pause this barter campaign? New creators won't see or apply to it; existing collaborations continue.")) doAction("pause"); }}
                      disabled={actionLoading}
                      className="w-full flex items-center justify-center gap-2 py-2 rounded-lg text-white text-xs font-semibold"
                      style={{ background: "rgba(245,158,11,0.15)", border: "1px solid rgba(245,158,11,0.3)", fontFamily: POPPINS }}>
                      <Pause className="w-3.5 h-3.5" />Pause Campaign
                    </button>
                    <div className="flex gap-2">
                      <input type="number" value={extendDays} onChange={e => setExtendDays(e.target.value)} min="1"
                        className="w-16 px-2 py-1.5 rounded-lg text-white text-xs outline-none text-center"
                        style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.12)", fontFamily: POPPINS }} />
                      <button onClick={() => doAction("extend", { days: parseInt(extendDays) })} disabled={actionLoading}
                        className="flex-1 py-1.5 rounded-lg text-white text-xs font-semibold"
                        style={{ background: "rgba(59,130,246,0.25)", border: "1px solid rgba(59,130,246,0.4)", fontFamily: POPPINS }}>
                        Extend +{extendDays}d
                      </button>
                    </div>
                    <button onClick={() => { if (confirm("Expire this barter campaign now?")) doAction("expire"); }} disabled={actionLoading}
                      className="w-full py-1.5 rounded-lg text-white text-xs font-semibold"
                      style={{ background: "rgba(245,158,11,0.15)", border: "1px solid rgba(245,158,11,0.3)", fontFamily: POPPINS }}>
                      Expire Now
                    </button>
                  </div>
                )}

                {/* Paused actions: resume, extend */}
                {selected.status === "PAUSED" && (
                  <div className="flex-shrink-0 p-4 space-y-2" style={{ borderTop: "1px solid rgba(255,255,255,0.07)" }}>
                    <p className="text-white/50 text-[10px] font-semibold uppercase tracking-wide" style={{ fontFamily: POPPINS }}>Actions</p>
                    <button onClick={() => doAction("resume")} disabled={actionLoading}
                      className="w-full flex items-center justify-center gap-2 py-2 rounded-lg text-white text-xs font-semibold"
                      style={{ background: "rgba(16,185,129,0.2)", border: "1px solid rgba(16,185,129,0.4)", fontFamily: POPPINS }}>
                      <Play className="w-3.5 h-3.5 text-green-400" />Resume Campaign
                    </button>
                    <div className="flex gap-2">
                      <input type="number" value={extendDays} onChange={e => setExtendDays(e.target.value)} min="1"
                        className="w-16 px-2 py-1.5 rounded-lg text-white text-xs outline-none text-center"
                        style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.12)", fontFamily: POPPINS }} />
                      <button onClick={() => doAction("extend", { days: parseInt(extendDays) })} disabled={actionLoading}
                        className="flex-1 py-1.5 rounded-lg text-white text-xs font-semibold"
                        style={{ background: "rgba(59,130,246,0.25)", border: "1px solid rgba(59,130,246,0.4)", fontFamily: POPPINS }}>
                        Extend +{extendDays}d
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {showApplicants && selected && (
          <AdminCampaignApplicants kind="barter" campaignId={selected.id} campaignName={selected.name}
            onClose={() => setShowApplicants(false)} />
        )}
    </>
  );

  if (embedded) return inner;
  return (
    <div className="min-h-screen" style={{ background: "#0A0A0F", fontFamily: POPPINS }}>
      <div className="max-w-4xl mx-auto px-4 pt-6 pb-12">
        {inner}
      </div>
    </div>
  );
}
