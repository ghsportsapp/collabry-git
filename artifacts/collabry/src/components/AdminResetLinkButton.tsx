import { useState } from "react";
import { KeyRound, Copy, Check, X } from "lucide-react";

// Shared passphrase key with the CSV exports — an admin who's already unlocked
// an export this session isn't re-prompted.
const SECRET_KEY = "collabry_admin_export_secret";

/**
 * "Get reset link" control for the creator/brand admin pages. Mints a live 24h
 * single-use password-reset link (backend gated by x-admin-secret) and shows it
 * with a copy button, so an admin can hand it to a user who can't receive the
 * WhatsApp reset message. Self-contained: a click opens a small panel that
 * prompts for the admin passphrase if it isn't cached yet.
 */
export default function AdminResetLinkButton({
  endpoint,
  adminFetch,
  label = "Reset link",
}: {
  /** Full API path, e.g. `/api/admin/creators/<id>/reset-link`. */
  endpoint: string;
  adminFetch: (url: string, opts?: RequestInit) => Promise<Response>;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [secret, setSecret] = useState("");
  const [needSecret, setNeedSecret] = useState(false);
  const [loading, setLoading] = useState(false);
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const generate = async (sec?: string) => {
    const useSecret = sec ?? sessionStorage.getItem(SECRET_KEY) ?? "";
    if (!useSecret) { setNeedSecret(true); return; }
    setLoading(true);
    setError("");
    try {
      const r = await adminFetch(endpoint, { method: "POST", headers: { "x-admin-secret": useSecret } });
      if (r.status === 401) {
        sessionStorage.removeItem(SECRET_KEY);
        setNeedSecret(true);
        setError("Incorrect passphrase.");
        return;
      }
      if (r.status === 404) { setError("Account not found."); return; }
      if (r.status === 503) { setError("ADMIN_API_SECRET isn't configured on the server."); return; }
      if (!r.ok) { setError("Couldn't generate a link. Try again."); return; }
      const d = await r.json();
      sessionStorage.setItem(SECRET_KEY, useSecret);
      setLink(d.resetUrl as string);
      setNeedSecret(false);
      setSecret("");
    } catch {
      setError("Network error. Try again.");
    } finally {
      setLoading(false);
    }
  };

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      // Reset panel state and auto-attempt with any cached passphrase.
      setLink(""); setError(""); setCopied(false); setNeedSecret(false); setSecret("");
      void generate();
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked — admin can still select the text */ }
  };

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); toggle(); }}
        className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-white"
        style={{ background: "#334155" }}
        title="Generate a password-reset link to send manually"
      >
        <KeyRound className="w-3 h-3" /> {label}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 mt-1 z-50 w-72 p-3 rounded-xl shadow-xl text-left"
          style={{ background: "#141420", border: "1px solid rgba(255,255,255,0.15)" }}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-white text-xs font-semibold">Password reset link</span>
            <button onClick={() => setOpen(false)} className="text-white/60 hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {error && <p className="text-red-400 text-[11px] mb-2">{error}</p>}

          {needSecret && !link && (
            <form onSubmit={(e) => { e.preventDefault(); void generate(secret); }} className="space-y-2">
              <input
                type="password"
                value={secret}
                autoFocus
                onChange={(e) => setSecret(e.target.value)}
                placeholder="Admin passphrase"
                className="w-full bg-transparent rounded-lg px-3 py-2 text-white text-xs outline-none placeholder:text-white/50"
                style={{ border: "1px solid rgba(255,255,255,0.2)" }}
              />
              <button
                type="submit"
                disabled={loading || !secret}
                className="w-full py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-60"
                style={{ background: "#E14F69" }}
              >
                {loading ? "Generating…" : "Generate link"}
              </button>
            </form>
          )}

          {loading && !needSecret && <p className="text-white/70 text-xs">Generating…</p>}

          {link && (
            <>
              <p className="text-white/60 text-[11px] mb-1.5">Valid for 24 hours · single use. Send this to the user.</p>
              <div className="flex items-center gap-1.5">
                <input
                  readOnly
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 bg-black/30 rounded-lg px-2 py-1.5 text-white text-[11px] outline-none"
                  style={{ border: "1px solid rgba(255,255,255,0.15)" }}
                />
                <button
                  onClick={copy}
                  className="p-1.5 rounded-lg text-white flex-shrink-0"
                  style={{ background: copied ? "#16a34a" : "#334155" }}
                  title="Copy link"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
