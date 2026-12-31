import { useState } from "react";
import { Link2, Copy, Check } from "lucide-react";

const POPPINS = "'Poppins', sans-serif";

/**
 * Creator-facing card showing the trackable short link generated for THIS
 * collab. The full short URL + brand come from the deals payload. Renders
 * nothing when there's no link (brand left the destination link blank → untracked
 * collab), so it's safe to drop into every live deal card.
 */
export default function AmazonCreatorLink({
  linkUrl,
  brandName,
}: {
  linkUrl?: string | null;
  brandName?: string | null;
}) {
  const [copied, setCopied] = useState(false);

  if (!linkUrl) return null;

  const copy = async () => {
    try { await navigator.clipboard.writeText(linkUrl); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  };

  const brand = brandName?.trim() || "this brand";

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
        <Link2 size={15} color="#E14F69" />
        <span style={{ color: "rgba(255,255,255,0.85)", fontSize: 13, fontWeight: 600 }}>
          Your tracking link for {brand}
        </span>
      </div>

      <button
        onClick={copy}
        title="Copy link"
        style={{
          display: "inline-flex", alignItems: "center", gap: 10, maxWidth: "100%",
          background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.18)",
          borderRadius: 10, padding: "9px 14px", cursor: "pointer",
          color: "#fff", fontFamily: "monospace", fontSize: 15, fontWeight: 700,
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{linkUrl}</span>
        {copied
          ? <Check size={18} color="#4ade80" style={{ flexShrink: 0 }} />
          : <Copy size={16} color="rgba(255,255,255,0.6)" style={{ flexShrink: 0 }} />}
      </button>

      <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 12, margin: "9px 0 0", lineHeight: 1.45 }}>
        Share this link — your clicks are tracked here.
      </p>
    </div>
  );
}
