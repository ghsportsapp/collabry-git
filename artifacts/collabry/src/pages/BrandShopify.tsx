import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import {
  ShoppingBag, Link2, Unlink, RefreshCw, CheckCircle, AlertTriangle,
  Copy, Check, Eye, EyeOff, ChevronDown,
} from "lucide-react";
import { useBrandAuth } from "@/contexts/BrandAuthContext";
import { BrandLayout, POPPINS, PINK } from "@/components/BrandLayout";

interface Status {
  configured: boolean;
  connected: boolean;
  shopDomain: string | null;
  scope: string | null;
  installedAt: string | null;
}

interface AttributionRow {
  dealId: string;
  code: string;
  creatorId: string;
  instagramHandle: string | null;
  fullName: string | null;
  codeStatus: string;
  orders: number;
  revenue: number;
  refundedOrders: number;
}

interface Attribution {
  rows: AttributionRow[];
  summary: { totalRevenue: number; totalOrders: number; codeCount: number };
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const CONNECT_ERROR =
  "Couldn't connect to Shopify. Check your Client ID, Client secret and store domain, then try again.";

const HOW_TO_STEPS = [
  "In your Shopify admin, go to Settings → Apps → Develop apps (this opens the Shopify Dev Dashboard) and create an app named \"Collabry Sync\".",
  "In the app version, set the Admin API scopes read_orders and write_discounts, then Release.",
  "Go to Settings → Access requests → Protected customer data access → Manage, and enable Level 1.",
  "Open Installs → Install app and select your store.",
  "Copy the Client ID and Client secret and paste them here with your store domain.",
];

export default function BrandShopify() {
  const { brandId, apiFetch, loading: authLoading } = useBrandAuth();
  const [, navigate] = useLocation();

  const [status, setStatus] = useState<Status | null>(null);
  const [attribution, setAttribution] = useState<Attribution | null>(null);
  const [shopInput, setShopInput] = useState("");
  const [clientIdInput, setClientIdInput] = useState("");
  const [clientSecretInput, setClientSecretInput] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showHowTo, setShowHowTo] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => { if (!authLoading && !brandId) navigate("/login-brand"); }, [brandId, authLoading, navigate]);

  const loadStatus = useCallback(async () => {
    const r = await apiFetch("/api/shopify/status");
    if (r.ok) setStatus(await r.json());
  }, [apiFetch]);

  const loadAttribution = useCallback(async () => {
    const r = await apiFetch("/api/shopify/attribution");
    if (r.ok) setAttribution(await r.json());
  }, [apiFetch]);

  useEffect(() => { if (brandId) loadStatus(); }, [brandId, loadStatus]);
  useEffect(() => { if (status?.connected) loadAttribution(); }, [status?.connected, loadAttribution]);

  const handleConnect = async () => {
    setError("");
    const shopDomain = shopInput.trim();
    const clientId = clientIdInput.trim();
    const clientSecret = clientSecretInput.trim();
    if (!shopDomain) { setError("Enter your Shopify store domain."); return; }
    if (!clientId || !clientSecret) { setError("Enter your Shopify app's Client ID and Client secret."); return; }
    setConnecting(true);
    try {
      const r = await apiFetch("/api/shopify/connect", {
        method: "POST",
        body: JSON.stringify({ shopDomain, clientId, clientSecret }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? CONNECT_ERROR); setConnecting(false); return; }
      setClientIdInput("");
      setClientSecretInput("");
      setShopInput("");
      setBanner({ kind: "ok", text: "Shopify store connected." });
      await loadStatus();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await apiFetch("/api/shopify/disconnect", { method: "POST" });
    setAttribution(null);
    loadStatus();
  };

  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); setCopied(code); setTimeout(() => setCopied(null), 1500); } catch {}
  };

  const card: React.CSSProperties = {
    background: "rgba(255,255,255,0.04)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: 16,
  };
  const inputStyle: React.CSSProperties = {
    border: "1px solid rgba(255,255,255,0.22)",
  };

  return (
    <BrandLayout>
      <div style={{ fontFamily: POPPINS }} className="max-w-5xl mx-auto px-4 py-6">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl flex items-center justify-center" style={{ background: "rgba(225,79,105,0.12)", border: "1px solid rgba(225,79,105,0.28)" }}>
            <ShoppingBag className="w-6 h-6" style={{ color: PINK }} />
          </div>
          <div>
            <h1 className="text-white font-bold text-xl">Shopify Sales</h1>
            <p className="text-white/60 text-sm">Track which creators drive sales on your store via unique coupon codes.</p>
          </div>
        </div>

        {banner && (
          <div className="mb-5 p-3 rounded-xl flex items-center gap-2 text-sm"
            style={{ background: banner.kind === "ok" ? "rgba(34,197,94,0.12)" : "rgba(239,68,68,0.12)",
                     border: `1px solid ${banner.kind === "ok" ? "rgba(34,197,94,0.3)" : "rgba(239,68,68,0.3)"}`,
                     color: banner.kind === "ok" ? "#4ade80" : "#f87171" }}>
            {banner.kind === "ok" ? <CheckCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            {banner.text}
          </div>
        )}

        {status && !status.configured && (
          <div className="p-5 text-white/70 text-sm" style={card}>
            Shopify isn't enabled on this server yet. Please contact support to turn on the integration.
          </div>
        )}

        {/* ── Connect form (custom-app token model) ── */}
        {status?.configured && !status.connected && (
          <div className="p-5" style={card}>
            <h2 className="text-white font-semibold text-lg mb-1">Connect your Shopify store</h2>
            <p className="text-white/60 text-sm mb-5">
              Paste your store's custom-app Client ID and Client secret so Collabry can create creator coupon codes and track the sales each creator drives.
            </p>

            <label className="block text-white/80 text-sm mb-1.5">Store domain</label>
            <input
              value={shopInput}
              onChange={(e) => { setShopInput(e.target.value); setError(""); }}
              placeholder="your-store.myshopify.com"
              className="w-full bg-transparent rounded-lg px-4 py-3 text-white text-sm outline-none placeholder:text-white/40 mb-4"
              style={inputStyle}
            />

            <label className="block text-white/80 text-sm mb-1.5">Shopify API Client ID</label>
            <input
              value={clientIdInput}
              onChange={(e) => { setClientIdInput(e.target.value); setError(""); }}
              placeholder="e.g. 1a2b3c4d5e6f7g8h9i0j…"
              autoComplete="off"
              spellCheck={false}
              className="w-full bg-transparent rounded-lg px-4 py-3 text-white text-sm outline-none placeholder:text-white/40 font-mono mb-4"
              style={inputStyle}
            />

            <label className="block text-white/80 text-sm mb-1.5">Shopify API Client secret</label>
            <div className="relative mb-4">
              <input
                type={showSecret ? "text" : "password"}
                value={clientSecretInput}
                onChange={(e) => { setClientSecretInput(e.target.value); setError(""); }}
                placeholder="Client secret"
                autoComplete="off"
                spellCheck={false}
                className="w-full bg-transparent rounded-lg px-4 py-3 pr-11 text-white text-sm outline-none placeholder:text-white/40 font-mono"
                style={inputStyle}
              />
              <button
                type="button"
                onClick={() => setShowSecret((v) => !v)}
                aria-label={showSecret ? "Hide secret" : "Show secret"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-white/50 hover:text-white/80"
              >
                {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {/* Collapsible how-to */}
            <div className="mb-4 rounded-lg overflow-hidden" style={{ border: "1px solid rgba(255,255,255,0.12)" }}>
              <button
                type="button"
                onClick={() => setShowHowTo((v) => !v)}
                className="w-full flex items-center justify-between px-4 py-2.5 text-white/80 text-sm font-medium"
                style={{ background: "rgba(255,255,255,0.03)" }}
              >
                How to get your token
                <ChevronDown className={`w-4 h-4 transition-transform ${showHowTo ? "rotate-180" : ""}`} />
              </button>
              {showHowTo && (
                <ol className="px-5 py-3 space-y-2 list-decimal list-outside text-white/65 text-[13px] leading-relaxed ml-2">
                  {HOW_TO_STEPS.map((s, i) => <li key={i} className="pl-1">{s}</li>)}
                </ol>
              )}
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-lg flex items-start gap-2 text-sm"
                style={{ background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.3)", color: "#f87171" }}>
                <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              onClick={handleConnect}
              disabled={connecting}
              className="flex items-center justify-center gap-2 px-5 py-3 rounded-full text-white text-sm font-semibold disabled:opacity-60 w-full sm:w-auto"
              style={{ background: PINK }}
            >
              {connecting
                ? <><RefreshCw className="w-4 h-4 animate-spin" /> Connecting…</>
                : <><Link2 className="w-4 h-4" /> Connect Shopify</>}
            </button>
          </div>
        )}

        {/* ── Connected view ── */}
        {status?.connected && (
          <>
            <div className="p-5 mb-5 flex items-center justify-between gap-3" style={card}>
              <div className="flex items-center gap-3">
                <CheckCircle className="w-5 h-5 text-green-400" />
                <div>
                  <p className="text-white font-semibold text-sm">Connected ✓</p>
                  <p className="text-white/60 text-xs">{status.shopDomain}</p>
                </div>
              </div>
              <button onClick={handleDisconnect} className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-white/80 text-xs font-semibold" style={{ border: "1px solid rgba(255,255,255,0.18)" }}>
                <Unlink className="w-3.5 h-3.5" /> Disconnect
              </button>
            </div>

            {attribution && (
              <div className="grid grid-cols-3 gap-3 mb-5">
                {[
                  { label: "Revenue attributed", value: inr(attribution.summary.totalRevenue) },
                  { label: "Orders", value: String(attribution.summary.totalOrders) },
                  { label: "Active codes", value: String(attribution.summary.codeCount) },
                ].map((s) => (
                  <div key={s.label} className="p-4" style={card}>
                    <p className="text-white/60 text-xs mb-1">{s.label}</p>
                    <p className="text-white font-bold text-lg">{s.value}</p>
                  </div>
                ))}
              </div>
            )}

            <div style={card} className="overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-white/8">
                <h2 className="text-white font-semibold text-sm">Sales by creator</h2>
                <button onClick={loadAttribution} className="flex items-center gap-1 text-white/60 hover:text-white text-xs">
                  <RefreshCw className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>
              {!attribution || attribution.rows.length === 0 ? (
                <p className="text-white/50 text-sm px-5 py-10 text-center">
                  No coupon codes yet. A unique code is generated for each creator when a collab with a coupon goes live.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-white/60" style={{ background: "rgba(255,255,255,0.03)" }}>
                        <th className="px-4 py-2.5 font-medium">Creator</th>
                        <th className="px-4 py-2.5 font-medium">Code</th>
                        <th className="px-4 py-2.5 font-medium text-right">Orders</th>
                        <th className="px-4 py-2.5 font-medium text-right">Revenue</th>
                        <th className="px-4 py-2.5 font-medium text-right">Refunded</th>
                      </tr>
                    </thead>
                    <tbody>
                      {attribution.rows.map((row) => (
                        <tr key={row.dealId} className="border-t border-white/5">
                          <td className="px-4 py-2.5 text-white">
                            {row.instagramHandle ? `@${row.instagramHandle}` : (row.fullName ?? "—")}
                          </td>
                          <td className="px-4 py-2.5">
                            <button onClick={() => copyCode(row.code)} className="inline-flex items-center gap-1.5 text-white/80 hover:text-white font-mono text-xs">
                              {row.code}
                              {copied === row.code ? <Check className="w-3 h-3 text-green-400" /> : <Copy className="w-3 h-3 opacity-60" />}
                            </button>
                            {row.codeStatus !== "ACTIVE" && <span className="ml-2 text-[10px] text-red-400">({row.codeStatus})</span>}
                          </td>
                          <td className="px-4 py-2.5 text-right text-white/80">{row.orders}</td>
                          <td className="px-4 py-2.5 text-right text-white font-semibold">{inr(row.revenue)}</td>
                          <td className="px-4 py-2.5 text-right text-white/50">{row.refundedOrders || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </BrandLayout>
  );
}
