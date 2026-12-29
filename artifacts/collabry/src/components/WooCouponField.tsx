import { useEffect, useState } from "react";
import { Link } from "wouter";

const POPPINS = "'Poppins', sans-serif";
const PINK = "#E14F69";

/**
 * Optional per-collab WooCommerce coupon % field, used on the direct-deal, paid-
 * campaign and barter-campaign creation forms. Self-contained: it checks whether
 * the brand's WooCommerce store is connected and disables itself (with a connect
 * link) when it isn't. Controlled value (string) lives in the parent form so it
 * can be included in the submit body as `wooDiscountPercent`.
 */
export default function WooCouponField({
  apiFetch,
  value,
  onChange,
}: {
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  value: string;
  onChange: (v: string) => void;
}) {
  const [connected, setConnected] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/woo/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setConnected(!!(d && d.configured && d.connected)); })
      .catch(() => { if (!cancelled) setConnected(false); });
    return () => { cancelled = true; };
  }, [apiFetch]);

  const disabled = connected !== true;

  return (
    <div className="mb-5" style={{ fontFamily: POPPINS }}>
      <label className="block text-white/90 text-xs mb-2">Creator coupon discount (%) — optional · WooCommerce</label>
      <input
        type="number"
        min={1}
        max={90}
        inputMode="numeric"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. 10"
        className="w-full px-4 py-2.5 rounded-xl text-white text-xs outline-none placeholder:text-white/40 disabled:opacity-50 disabled:cursor-not-allowed"
        style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.07)" }}
      />
      <p className="text-white/60 text-xs mt-1.5 leading-relaxed">
        Enter a % to auto-create a unique coupon on your WooCommerce store for the creator. They'll share it with their viewers in the video — viewers get this % off, and every sale from that code is tracked to this creator in your dashboard. Leave blank if you don't want a coupon or sales tracking for this collab (video-only).
      </p>
      {connected === false && (
        <p className="text-xs mt-2" style={{ color: PINK }}>
          Connect your WooCommerce store to enable creator coupons &amp; sales tracking →{" "}
          <Link href="/home-brand/woocommerce" className="underline font-semibold">Connect</Link>
        </p>
      )}
    </div>
  );
}
