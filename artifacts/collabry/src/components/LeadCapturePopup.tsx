import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useExitIntentPopup } from "@/hooks/useExitIntentPopup";

const BASE_URL = (import.meta.env.BASE_URL ?? "").replace(/\/$/, "");
const PINK = "#E14F69";
const POPPINS = "'Poppins', sans-serif";

interface LeadPopupContent {
  heading: string;
  subheading: string;
  message: string;
  buttonText: string;
  imageUrl: string;
  thankYouText: string;
  enabled: boolean;
}

function readUtm(): Record<string, string> | undefined {
  try {
    const p = new URLSearchParams(window.location.search);
    const o: Record<string, string> = {};
    for (const k of ["source", "medium", "campaign"] as const) {
      const v = p.get(`utm_${k}`);
      if (v) o[k] = v;
    }
    return Object.keys(o).length ? o : undefined;
  } catch { return undefined; }
}

/**
 * Exit-intent lead-capture popup for the public /brand landing page.
 * `skip` = caller already knows this visitor should not see it (logged-in brand).
 * The component fetches its own admin-editable content and self-arms via
 * useExitIntentPopup; it renders nothing until the exit-intent fires.
 */
export default function LeadCapturePopup({ skip }: { skip: boolean }) {
  const [content, setContent] = useState<LeadPopupContent | null>(null);
  const [phone, setPhone] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [state, setState] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [errMsg, setErrMsg] = useState("");
  const shownAtRef = useRef<number>(0);

  useEffect(() => {
    if (skip) return;
    let alive = true;
    fetch(`${BASE_URL}/api/platform-config/lead-popup`)
      .then(r => r.ok ? r.json() : null)
      .then((d: LeadPopupContent | null) => { if (alive && d) setContent(d); })
      .catch(() => { /* fetch failed → enabled stays false → never arms */ });
    return () => { alive = false; };
  }, [skip]);

  const enabled = content?.enabled === true;
  const { open, dismiss } = useExitIntentPopup({ enabled, skip });

  useEffect(() => { if (open) shownAtRef.current = Date.now(); }, [open]);

  if (!open || !content) return null;

  const close = () => { dismiss(); };

  const localDigits = phone.replace(/\D/g, "").replace(/^91/, "");
  const valid = /^[6-9]\d{9}$/.test(localDigits);

  const submit = async () => {
    if (!valid || state === "submitting") { setErrMsg("Please enter a valid 10-digit mobile number."); return; }
    setState("submitting"); setErrMsg("");
    try {
      const r = await fetch(`${BASE_URL}/api/leads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: localDigits,
          company_website: honeypot,                 // honeypot — must stay empty
          elapsedMs: Date.now() - shownAtRef.current,
          source: "brand-landing-exit-intent",
          referrer: (document.referrer || "").slice(0, 500),
          utm: readUtm(),
        }),
      });
      if (r.ok) {
        setState("done");
        setTimeout(close, 2500);
      } else {
        const d = await r.json().catch(() => ({}));
        setState("error");
        setErrMsg(d.error ?? "Something went wrong — please try again.");
      }
    } catch {
      setState("error");
      setErrMsg("Network error — please try again.");
    }
  };

  return (
    <div
      role="dialog" aria-modal="true"
      onClick={close}
      style={{
        position: "fixed", inset: 0, zIndex: 9999,
        background: "rgba(0,0,0,0.65)", backdropFilter: "blur(4px)",
        display: "flex", alignItems: "center", justifyContent: "center",
        padding: 16, fontFamily: POPPINS,
        animation: "leadpop-fade 180ms ease-out",
      }}
    >
      <style>{`
        @keyframes leadpop-fade { from { opacity: 0 } to { opacity: 1 } }
        @keyframes leadpop-rise { from { opacity: 0; transform: translateY(16px) scale(0.97) } to { opacity: 1; transform: none } }
      `}</style>
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 440, background: "#13131A",
          border: "1px solid rgba(255,255,255,0.10)", borderRadius: 24,
          overflow: "hidden", position: "relative",
          boxShadow: "0 24px 80px rgba(0,0,0,0.55)",
          animation: "leadpop-rise 240ms cubic-bezier(0.16,1,0.3,1)",
        }}
      >
        <button
          onClick={close} aria-label="Close"
          style={{ position: "absolute", top: 14, right: 14, zIndex: 2, color: "rgba(255,255,255,0.65)", background: "rgba(0,0,0,0.25)", borderRadius: 999, padding: 6, lineHeight: 0 }}
        >
          <X className="w-4 h-4" />
        </button>

        {content.imageUrl ? (
          <div style={{ width: "100%", height: 150, overflow: "hidden" }}>
            <img src={content.imageUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
        ) : (
          <div style={{ height: 6, background: `linear-gradient(90deg, ${PINK}, #ff8aa0)` }} />
        )}

        <div style={{ padding: "26px 26px 28px" }}>
          {state === "done" ? (
            <div style={{ textAlign: "center", padding: "18px 0" }}>
              <p style={{ color: "white", fontSize: 18, fontWeight: 700, lineHeight: 1.35 }}>{content.thankYouText}</p>
            </div>
          ) : (
            <>
              <h2 style={{ color: "white", fontSize: 22, fontWeight: 800, lineHeight: 1.25 }}>{content.heading}</h2>
              {content.subheading && (
                <p style={{ color: PINK, fontSize: 14, fontWeight: 600, marginTop: 6 }}>{content.subheading}</p>
              )}
              {content.message && (
                <p style={{ color: "rgba(255,255,255,0.75)", fontSize: 13.5, lineHeight: 1.55, marginTop: 10 }}>{content.message}</p>
              )}

              {/* Honeypot — visually hidden, off-screen, not tab-focusable. */}
              <input
                type="text" tabIndex={-1} autoComplete="off" aria-hidden="true"
                value={honeypot} onChange={e => setHoneypot(e.target.value)}
                name="company_website"
                style={{ position: "absolute", left: "-9999px", width: 1, height: 1, opacity: 0 }}
              />

              <div style={{ marginTop: 18 }}>
                <div style={{ display: "flex", alignItems: "stretch", borderRadius: 14, overflow: "hidden", border: "1px solid rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.05)" }}>
                  <span style={{ display: "flex", alignItems: "center", padding: "0 12px", color: "rgba(255,255,255,0.7)", fontSize: 14, borderRight: "1px solid rgba(255,255,255,0.12)" }}>+91</span>
                  <input
                    type="tel" inputMode="numeric" placeholder="WhatsApp number"
                    value={phone}
                    onChange={e => { setPhone(e.target.value); if (state === "error") setState("idle"); }}
                    onKeyDown={e => { if (e.key === "Enter") submit(); }}
                    maxLength={14}
                    autoFocus
                    style={{ flex: 1, background: "transparent", color: "white", fontSize: 15, padding: "13px 14px", outline: "none", border: "none" }}
                  />
                </div>
                {errMsg && <p style={{ color: "#f87171", fontSize: 12, marginTop: 8 }}>{errMsg}</p>}

                <button
                  onClick={submit}
                  disabled={state === "submitting"}
                  style={{
                    width: "100%", marginTop: 14, padding: "13px 0", borderRadius: 14,
                    background: PINK, color: "white", fontWeight: 700, fontSize: 15,
                    opacity: state === "submitting" ? 0.6 : 1,
                  }}
                >
                  {state === "submitting" ? "Sending…" : content.buttonText}
                </button>
                <p style={{ color: "rgba(255,255,255,0.4)", fontSize: 11, marginTop: 10, textAlign: "center" }}>
                  No spam — just your discount & a few creator wins.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
