const POPPINS = "'Poppins', sans-serif";

/**
 * Optional per-collab destination URL field (any site, not just Amazon), used on the direct-deal,
 * paid-campaign and barter-campaign creation forms (the same places as
 * ShopifyCouponField). Controlled value (string) lives in the parent form so it
 * can be included in the submit body as `amazonUrl`. Unlike the Shopify field
 * there's no store connection to gate on — it's always available.
 */
export default function AmazonUrlField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="mb-5" style={{ fontFamily: POPPINS }}>
      <label className="block text-white/90 text-xs mb-2">Destination link</label>
      <input
        type="url"
        inputMode="url"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="https://your-website.com/product"
        className="w-full px-4 py-2.5 rounded-xl text-white text-xs outline-none placeholder:text-white/40"
        style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.07)" }}
      />
      <p className="text-white/60 text-xs mt-1.5 leading-relaxed">
        Paste the page you want creators to drive traffic to — your website, Amazon, Flipkart, etc. Leave blank for no tracking.
      </p>
    </div>
  );
}
