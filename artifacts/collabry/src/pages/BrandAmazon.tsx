import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { Link2, RefreshCw, Copy, Check, MousePointerClick } from "lucide-react";
import { useBrandAuth } from "@/contexts/BrandAuthContext";
import { BrandLayout, POPPINS, PINK } from "@/components/BrandLayout";

interface TrafficRow {
  dealId: string;
  code: string;
  linkUrl: string;
  creatorId: string;
  instagramHandle: string | null;
  fullName: string | null;
  totalClicks: number;
  uniqueClicks: number;
  lastClick: string | null;
}

interface Traffic {
  rows: TrafficRow[];
  summary: { totalClicks: number; uniqueClicks: number; activeLinks: number };
}

const fmtDate = (s: string | null) =>
  s ? new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";

export default function BrandAmazon() {
  const { brandId, apiFetch, loading: authLoading } = useBrandAuth();
  const [, navigate] = useLocation();

  const [traffic, setTraffic] = useState<Traffic | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => { if (!authLoading && !brandId) navigate("/login-brand"); }, [brandId, authLoading, navigate]);

  const loadTraffic = useCallback(async () => {
    const r = await apiFetch("/api/amazon/traffic");
    if (r.ok) setTraffic(await r.json());
  }, [apiFetch]);

  useEffect(() => { if (brandId) loadTraffic(); }, [brandId, loadTraffic]);

  const copyLink = async (url: string) => {
    try { await navigator.clipboard.writeText(url); setCopied(url); setTimeout(() => setCopied(null), 1500); } catch {}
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
            <MousePointerClick className="w-6 h-6" style={{ color: PINK }} />
          </div>
          <div>
            <h1 className="text-white font-bold text-xl">Traffic Tracking</h1>
            <p className="text-white/60 text-sm">Track which creators drive traffic to any of your pages — your website, Amazon, Flipkart, anywhere — via unique short links.</p>
          </div>
        </div>

        <div className="p-4 mb-5 text-white/70 text-sm leading-relaxed" style={card}>
          Add a destination link to a creator deal, paid campaign or barter campaign. When the collab goes live, each creator gets a unique short link — every click on it is tracked below.
        </div>

        {traffic && (
          <div className="grid grid-cols-3 gap-3 mb-5">
            {[
              { label: "Total clicks", value: String(traffic.summary.totalClicks) },
              { label: "Unique clicks", value: String(traffic.summary.uniqueClicks) },
              { label: "Active links", value: String(traffic.summary.activeLinks) },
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
            <h2 className="text-white font-semibold text-sm">Clicks by creator</h2>
            <button onClick={loadTraffic} className="flex items-center gap-1 text-white/60 hover:text-white text-xs">
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
          {!traffic || traffic.rows.length === 0 ? (
            <p className="text-white/50 text-sm px-5 py-10 text-center">
              No links yet. A unique link is generated for each creator when a collab with a destination link goes live.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-white/60" style={{ background: "rgba(255,255,255,0.03)" }}>
                    <th className="px-4 py-2.5 font-medium">Creator</th>
                    <th className="px-4 py-2.5 font-medium">Link</th>
                    <th className="px-4 py-2.5 font-medium text-right">Total clicks</th>
                    <th className="px-4 py-2.5 font-medium text-right">Unique clicks</th>
                    <th className="px-4 py-2.5 font-medium text-right">Last click</th>
                  </tr>
                </thead>
                <tbody>
                  {traffic.rows.map((row) => (
                    <tr key={row.dealId} className="border-t border-white/5">
                      <td className="px-4 py-2.5 text-white">
                        {row.instagramHandle ? `@${row.instagramHandle}` : (row.fullName ?? "—")}
                      </td>
                      <td className="px-4 py-2.5">
                        <button onClick={() => copyLink(row.linkUrl)} className="inline-flex items-center gap-1.5 text-white/80 hover:text-white font-mono text-xs max-w-[240px]">
                          <Link2 className="w-3 h-3 opacity-60 flex-shrink-0" />
                          <span className="truncate">{row.linkUrl.replace(/^https?:\/\//, "")}</span>
                          {copied === row.linkUrl ? <Check className="w-3 h-3 text-green-400 flex-shrink-0" /> : <Copy className="w-3 h-3 opacity-60 flex-shrink-0" />}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-right text-white font-semibold">{row.totalClicks}</td>
                      <td className="px-4 py-2.5 text-right text-white/80">{row.uniqueClicks}</td>
                      <td className="px-4 py-2.5 text-right text-white/50">{fmtDate(row.lastClick)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </BrandLayout>
  );
}
