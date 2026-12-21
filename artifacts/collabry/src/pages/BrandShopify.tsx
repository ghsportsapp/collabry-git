import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { ShoppingBag, Link2, Unlink, RefreshCw, CheckCircle, AlertTriangle, Copy, Check } from "lucide-react";
import { useBrandAuth } from "@/contexts/BrandAuthContext";
import { BrandLayout, POPPINS, PINK } from "@/components/BrandLayout";

interface Status {
  configured: boolean;
  connected: boolean;
  shopDomain: string | null;
  scope: string | null;
  discountPercent: number;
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

// One-off banner reason → message, from the OAuth callback redirect.
const REASON_MSG: Record<string, string> = {
  invalid_state: "The connection request expired. Please try again.",
  bad_shop: "That doesn't look like a valid Shopify store domain.",
  bad_hmac: "Couldn't verify the response from Shopify. Please try again.",
  no_code: "Shopify didn't return an authorization code. Please try again.",
  shop_taken: "That Shopify store is already connected to another Collabry account.",
  exchange_failed: "Couldn't complete the connection with Shopify. Please try again.",
};

export default function BrandShopify() {
  const { brandId, apiFetch, loading: authLoading } = useBrandAuth();
  const [, navigate] = useLocation();

  const [status, setStatus] = useState<Status | null>(null);
  const [attribution, setAttribution] = useState<Attribution | null>(null);
  const [shopInput, setShopInput] = useState("");
  const [discountInput, setDiscountInput] = useState("10");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // A Shopify-initiated install waiting to be linked to this brand (from
  // ?shopify=pending&shop=… on the OAuth callback redirect).
  const [claimShop, setClaimShop] = useState<string | null>(null);
  // Post-connect discount editing.
  const [pctEdit, setPctEdit] = useState("");
  const [savingPct, setSavingPct] = useState(false);
  const [pctMsg, setPctMsg] = useState("");

  useEffect(() => { if (!authLoading && !brandId) navigate("/login-brand"); }, [brandId, authLoading, navigate]);

  // Surface the ?shopify=connected|error banner from the OAuth redirect, then
  // strip the query so a refresh doesn't repeat it.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const flag = sp.get("shopify");
    if (flag === "connected") setBanner({ kind: "ok", text: "Shopify store connected." });
    else if (flag === "error") setBanner({ kind: "err", text: REASON_MSG[sp.get("reason") ?? ""] ?? "Couldn't connect to Shopify." });
    else if (flag === "pending") {
      const shop = sp.get("shop");
      if (shop) { setClaimShop(shop); setBanner({ kind: "ok", text: "Linking your Shopify store…" }); }
    }
    if (flag) window.history.replaceState({}, "", window.location.pathname);
  }, []);

  const loadStatus = useCallback(async () => {
    const r = await apiFetch("/api/shopify/status");
    if (r.ok) {
      const s: Status = await r.json();
      setStatus(s);
      setPctEdit(String(s.discountPercent ?? 10));
    }
  }, [apiFetch]);

  const loadAttribution = useCallback(async () => {
    const r = await apiFetch("/api/shopify/attribution");
    if (r.ok) setAttribution(await r.json());
  }, [apiFetch]);

  useEffect(() => { if (brandId) loadStatus(); }, [brandId, loadStatus]);
  useEffect(() => { if (status?.connected) loadAttribution(); }, [status?.connected, loadAttribution]);

  // Claim a Shopify-initiated install (?shopify=pending&shop=…) for this brand.
  useEffect(() => {
    if (!claimShop || !brandId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch("/api/shopify/claim", { method: "POST", body: JSON.stringify({ shop: claimShop }) });
        const d = await r.json();
        if (cancelled) return;
        if (r.ok) { setBanner({ kind: "ok", text: "Shopify store connected." }); loadStatus(); }
        else setBanner({ kind: "err", text: d.error ?? "Couldn't link that Shopify store." });
      } catch {
        if (!cancelled) setBanner({ kind: "err", text: "Network error linking your Shopify store." });
      } finally {
        if (!cancelled) setClaimShop(null);
      }
    })();
    return () => { cancelled = true; };
  }, [claimShop, brandId, apiFetch, loadStatus]);

  const handleConnect = async () => {
    setError("");
    const shop = shopInput.trim();
    if (!shop) { setError("Enter your Shopify store domain."); return; }
    setConnecting(true);
    try {
      const r = await apiFetch(`/api/shopify/connect?shop=${encodeURIComponent(shop)}&discountPercent=${encodeURIComponent(discountInput)}`);
      const d = await r.json();
      if (!r.ok || !d.url) { setError(d.error ?? "Couldn't start the connection."); setConnecting(false); return; }
      window.location.href = d.url; // top-level redirect to Shopify's consent screen
    } catch {
      setError("Network error. Please try again.");
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await apiFetch("/api/shopify/disconnect", { method: "POST" });
    setAttribution(null);
    loadStatus();
  };

  const savePct = async () => {
    setPctMsg("");
    setSavingPct(true);
    try {
      const r = await apiFetch("/api/shopify/discount-percent", {
        method: "PATCH",
        body: JSON.stringify({ discountPercent: Number(pctEdit) }),
      });
      const d = await r.json();
      if (!r.ok) { setPctMsg(d.error ?? "Couldn't save."); return; }
      setPctMsg("Saved");
      setStatus((s) => (s ? { ...s, discountPercent: d.discountPercent } : s));
      setTimeout(() => setPctMsg(""), 2000);
    } catch {
      setPctMsg("Network error.");
    } finally {
      setSavingPct(false);
    }
  };

  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); setCopied(code); setTimeout(() => setCopied(null), 1500); } catch {}
  };

  const card: React.CSSProperties = {
    background: "rgba(255,255,255,0.04)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: 16,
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
            <p className="text-white/60 text-sm">Track which creators drive sales on your store via unique discount codes.</p>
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

        {status?.configured && !status.connected && (
          <div className="p-5" style={card}>
            <h2 className="text-white font-semibold mb-1">Connect your Shopify store</h2>
            <p className="text-white/60 text-sm mb-4">
              You'll be sent to Shopify to approve access. We request only what's needed to create discount codes and read orders.
            </p>
            <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
              <input
                value={shopInput}
                onChange={(e) => { setShopInput(e.target.value); setError(""); }}
                placeholder="your-store.myshopify.com"
                className="flex-1 bg-transparent rounded-lg px-4 py-3 text-white text-sm outline-none placeholder:text-white/40"
                style={{ border: `1px solid ${error ? "rgba(239,68,68,0.6)" : "rgba(255,255,255,0.22)"}` }}
              />
              <button
                onClick={handleConnect}
                disabled={connecting}
                className="flex items-center justify-center gap-2 px-5 py-3 rounded-full text-white text-sm font-semibold disabled:opacity-60"
                style={{ background: PINK }}
              >
                <Link2 className="w-4 h-4" /> {connecting ? "Connecting…" : "Connect Shopify"}
              </button>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <label className="text-white/70 text-sm">Discount each creator code grants</label>
              <div className="flex items-center gap-1">
                <input
                  type="number" min={0} max={90}
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-16 bg-transparent rounded-lg px-2 py-1.5 text-white text-sm text-right outline-none"
                  style={{ border: "1px solid rgba(255,255,255,0.22)" }}
                />
                <span className="text-white/70 text-sm">% off</span>
              </div>
            </div>
            {error && <p className="text-red-400 text-xs mt-2">{error}</p>}
          </div>
        )}

        {status?.connected && (
          <>
            <div className="p-5 mb-5 flex items-center justify-between gap-3" style={card}>
              <div className="flex items-center gap-3">
                <CheckCircle className="w-5 h-5 text-green-400" />
                <div>
                  <p className="text-white font-semibold text-sm">Connected</p>
                  <p className="text-white/60 text-xs">{status.shopDomain}</p>
                </div>
              </div>
              <button onClick={handleDisconnect} className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-white/80 text-xs font-semibold" style={{ border: "1px solid rgba(255,255,255,0.18)" }}>
                <Unlink className="w-3.5 h-3.5" /> Disconnect
              </button>
            </div>

            <div className="p-5 mb-5 flex flex-wrap items-center gap-3" style={card}>
              <span className="text-white/80 text-sm">Discount each creator code grants</span>
              <div className="flex items-center gap-1">
                <input
                  type="number" min={0} max={90}
                  value={pctEdit}
                  onChange={(e) => setPctEdit(e.target.value)}
                  className="w-16 bg-transparent rounded-lg px-2 py-1.5 text-white text-sm text-right outline-none"
                  style={{ border: "1px solid rgba(255,255,255,0.22)" }}
                />
                <span className="text-white/70 text-sm">% off</span>
              </div>
              <button
                onClick={savePct}
                disabled={savingPct || pctEdit === String(status.discountPercent)}
                className="px-4 py-1.5 rounded-lg text-white text-xs font-semibold disabled:opacity-50"
                style={{ background: PINK }}
              >
                {savingPct ? "Saving…" : "Save"}
              </button>
              {pctMsg && <span className="text-xs text-white/60">{pctMsg}</span>}
              <span className="w-full text-white/40 text-xs">Applies to codes generated for new deals; existing codes are unchanged.</span>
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
                  No discount codes yet. A unique code is generated for each creator when a deal goes live.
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
