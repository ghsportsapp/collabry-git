import { useState } from "react";
import { Tag, Copy, Check } from "lucide-react";

const POPPINS = "'Poppins', sans-serif";

/**
 * Creator-facing card showing the Shopify coupon code generated for THIS collab.
 * The code + brand + percent come from the deals payload. Renders nothing when
 * there's no code (brand left the coupon blank → untracked collab), so it's safe
 * to drop into every live deal card.
 */
export default function ShopifyCreatorCode({
  code,
  brandName,
  percent,
}: {
  code: string | null | undefined;
  brandName?: string | null;
  percent?: number | null;
}) {
  const [copied, setCopied] = useState(false);

  if (!code) return null;

  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  };

  const brand = brandName?.trim() || "this brand";
  const offText = percent != null && Number.isFinite(Number(percent)) ? `${Number(percent)}% off` : "a discount";

  return (
    <div
      style={{
        background: "rgba(240,24,122,0.10)",
        border: "1px solid rgba(240,24,122,0.30)",
        borderRadius: 12,
        padding: "13px 15px",
        marginBottom: 8,
        fontFamily: POPPINS,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 9 }}>
        <Tag size={15} color="#E14F69" />
        <span style={{ color: "rgba(255,255,255,0.85)", fontSize: 13, fontWeight: 600 }}>
          Your coupon code for {brand}
        </span>
      </div>

      <button
        onClick={copy}
        title="Copy code"
        style={{
          display: "inline-flex", alignItems: "center", gap: 10,
          background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.18)",
          borderRadius: 10, padding: "9px 14px", cursor: "pointer",
          color: "#fff", fontFamily: "monospace", fontSize: 20, fontWeight: 800, letterSpacing: 1.5,
        }}
      >
        {code}
        {copied
          ? <Check size={18} color="#4ade80" />
          : <Copy size={16} color="rgba(255,255,255,0.6)" />}
      </button>

      <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 12, margin: "9px 0 0", lineHeight: 1.45 }}>
        Share this code with your viewers in your video — they get {offText}, and your sales are tracked here.
      </p>
    </div>
  );
}
