import { useState } from "react";
import { Tag, Copy, Check } from "lucide-react";

const POPPINS = "'Poppins', sans-serif";

/**
 * Creator-facing banner showing the Shopify discount code generated for THIS
 * deal, with a copy button and a one-line "share it" note. The code comes from
 * the deals payload (deal.shopifyCode); renders nothing when absent, so it's
 * safe to drop into every live deal card.
 */
export default function ShopifyCreatorCode({ code }: { code: string | null | undefined }) {
  const [copied, setCopied] = useState(false);

  if (!code) return null;

  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  };

  return (
    <div
      style={{
        background: "rgba(240,24,122,0.10)",
        border: "1px solid rgba(240,24,122,0.30)",
        borderRadius: 12,
        padding: "11px 14px",
        marginBottom: 8,
        fontFamily: POPPINS,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Tag size={15} color="#E14F69" />
        <span style={{ color: "rgba(255,255,255,0.85)", fontSize: 13, fontWeight: 600 }}>
          Your code for this collab:
        </span>
        <button
          onClick={copy}
          title="Copy code"
          style={{
            display: "inline-flex", alignItems: "center", gap: 6,
            background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)",
            borderRadius: 8, padding: "4px 10px", cursor: "pointer",
            color: "#fff", fontFamily: "monospace", fontSize: 13, fontWeight: 700, letterSpacing: 0.5,
          }}
        >
          {code}
          {copied ? <Check size={13} color="#4ade80" /> : <Copy size={13} color="rgba(255,255,255,0.6)" />}
        </button>
      </div>
      <p style={{ color: "rgba(255,255,255,0.55)", fontSize: 11.5, margin: "6px 0 0" }}>
        Share this code with your audience — orders that use it are credited to you.
      </p>
    </div>
  );
}
