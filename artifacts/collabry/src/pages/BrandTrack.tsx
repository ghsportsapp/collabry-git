import { useState, useEffect, type ReactNode } from "react";
import { useLocation } from "wouter";
import { ShoppingBag, Store, MousePointerClick, ArrowRight, TrendingUp, type LucideIcon } from "lucide-react";
import { useBrandAuth } from "@/contexts/BrandAuthContext";
import { BrandLayout, POPPINS, PINK } from "@/components/BrandLayout";
import ScreenshotSlot from "@/components/ScreenshotSlot";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";

interface Step {
  title: string;
  body: string;
  /** Path under /public, e.g. "/track-guide/shopify-1.png". Omit to show the placeholder. */
  screenshot?: string;
}

const SHOPIFY_STEPS: Step[] = [
  { title: "Create an app in Shopify", body: "In your Shopify admin, go to Settings → Apps → Develop apps and create an app named \"Collabry Sync\"." },
  { title: "Set the permissions", body: "In the app version, add the Admin API scopes read_orders and write_discounts, then click Release." },
  { title: "Allow order access", body: "Go to Settings → Access requests → Protected customer data access → Manage, and enable Level 1." },
  { title: "Install it on your store", body: "Open Installs → Install app and select your store." },
  { title: "Paste your details in Collabry", body: "Copy the Client ID and Client secret, then paste them on the Connect Shopify page with your store domain." },
  { title: "Coupons are created for you", body: "Set a coupon discount on a deal or campaign. Each creator gets a unique code when their collab goes live, and orders that use it show up under their name." },
];

const WOO_STEPS: Step[] = [
  { title: "Open the REST API settings", body: "In your WordPress admin, go to WooCommerce → Settings → Advanced → REST API." },
  { title: "Add a key with Read/Write permission", body: "Click Add key, choose an administrator as the user, set Permissions to Read/Write, then click Generate API key." },
  { title: "Paste your details in Collabry", body: "Copy the Consumer Key and Consumer Secret, then paste them on the Connect WooCommerce page with your Store URL. WooCommerce shows the secret only once." },
  { title: "Coupons are created for you", body: "Set a coupon discount on a deal or campaign. Each creator gets a unique code when their collab goes live, and orders that use it show up under their name." },
];

const TRAFFIC_STEPS: Step[] = [
  { title: "Paste your destination link", body: "Add the page you want to send people to when you send a deal or create a campaign." },
  { title: "Each creator gets a unique short link", body: "We create it automatically when their collab goes live." },
  { title: "They share it with their audience", body: "Creators use the link in their video or bio." },
  { title: "See clicks per creator", body: "Open Traffic Tracking to see the total and unique clicks each creator brought you." },
];

/** `loading` until the status call settles; `unknown` if it failed. */
type StoreState =
  | { kind: "loading" }
  | { kind: "unknown" }
  | { kind: "disconnected" }
  | { kind: "connected"; store: string };

function useStoreState(path: string, storeKey: "shopDomain" | "storeUrl"): StoreState {
  const { brandId, apiFetch } = useBrandAuth();
  const [state, setState] = useState<StoreState>({ kind: "loading" });

  useEffect(() => {
    if (!brandId) return;
    let cancelled = false;
    apiFetch(path)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        if (cancelled) return;
        setState(d.connected
          ? { kind: "connected", store: String(d[storeKey] ?? "").replace(/^https?:\/\//, "") }
          : { kind: "disconnected" });
      })
      // Keep a status we already have if a later refresh fails.
      .catch(() => { if (!cancelled) setState((s) => (s.kind === "loading" ? { kind: "unknown" } : s)); });
    return () => { cancelled = true; };
  }, [brandId, apiFetch, path, storeKey]);

  return state;
}

function ActionButton({ label, onClick, primary }: { label: string; onClick: () => void; primary?: boolean }) {
  return (
    <button
      onClick={onClick}
      className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-white text-sm font-semibold transition-opacity hover:opacity-85"
      style={primary
        ? { background: PINK }
        : { background: "rgba(225,79,105,0.12)", border: "1px solid rgba(225,79,105,0.45)" }}
    >
      {label} <ArrowRight className="w-4 h-4" />
    </button>
  );
}

function StoreAction({ state, name, onOpen }: { state: StoreState; name: string; onOpen: () => void }) {
  if (state.kind === "loading") {
    return <div role="status" aria-label={`Checking ${name} connection`} className="h-10 w-full sm:w-44 rounded-full animate-pulse" style={{ background: "rgba(255,255,255,0.07)" }} />;
  }
  if (state.kind === "connected") {
    return (
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <span
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-semibold min-w-0 max-w-full self-start sm:self-auto"
          style={{ background: "rgba(34,197,94,0.12)", border: "1px solid rgba(34,197,94,0.3)", color: "#4ade80" }}
        >
          <span className="flex-shrink-0">Connected ✓</span>
          <span className="truncate text-white/80 font-medium">{state.store}</span>
        </span>
        <ActionButton label="View sales" onClick={onOpen} />
      </div>
    );
  }
  // If the check failed we can't say whether a store is connected, so stay neutral.
  return <ActionButton primary label={state.kind === "unknown" ? `Open ${name}` : `Connect ${name}`} onClick={onOpen} />;
}

function HowItWorks({ steps }: { steps: Step[] }) {
  return (
    <Accordion type="single" collapsible className="mt-5 rounded-xl overflow-hidden" style={{ background: "rgba(0,0,0,0.22)", border: "1px solid rgba(255,255,255,0.08)" }}>
      <AccordionItem value="how" className="border-b-0">
        <AccordionTrigger className="px-4 py-3 text-white/85 hover:no-underline hover:text-white">How it works</AccordionTrigger>
        <AccordionContent className="px-4 pb-5">
          <ol className="space-y-6 pt-2">
            {steps.map((step, i) => (
              <li key={step.title} className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
                <div className="flex items-start gap-3 flex-1 min-w-0">
                  <span className="w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 text-white text-xs font-bold" style={{ background: PINK }}>
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="text-white font-semibold text-sm leading-7">{step.title}</p>
                    <p className="text-white/65 text-[13px] leading-relaxed">{step.body}</p>
                  </div>
                </div>
                <ScreenshotSlot src={step.screenshot} alt={`Screenshot: ${step.title}`} className="w-full sm:w-56 flex-shrink-0" />
              </li>
            ))}
          </ol>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

function TrackCard({ icon: Icon, title, blurb, action, steps }: {
  icon: LucideIcon; title: string; blurb: string; action: ReactNode; steps: Step[];
}) {
  return (
    <section className="rounded-2xl p-5 sm:p-6" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)" }}>
      <div className="flex items-start gap-4 mb-5">
        <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: "rgba(225,79,105,0.12)", border: "1px solid rgba(225,79,105,0.28)" }}>
          <Icon className="w-5 h-5" style={{ color: PINK }} />
        </div>
        <div className="min-w-0">
          <h2 className="text-white font-bold text-lg leading-snug">{title}</h2>
          <p className="text-white/70 text-sm mt-1 leading-relaxed">{blurb}</p>
        </div>
      </div>
      {action}
      <HowItWorks steps={steps} />
    </section>
  );
}

export default function BrandTrack() {
  const { brandId, loading: authLoading } = useBrandAuth();
  const [, navigate] = useLocation();
  const shopify = useStoreState("/api/shopify/status", "shopDomain");
  const woo = useStoreState("/api/woo/status", "storeUrl");

  useEffect(() => { if (!authLoading && !brandId) navigate("/login-brand"); }, [brandId, authLoading, navigate]);

  return (
    <BrandLayout>
      <div style={{ fontFamily: POPPINS }} className="max-w-4xl mx-auto px-4 py-6 sm:py-8">
        <header
          className="relative overflow-hidden rounded-2xl px-5 py-6 sm:px-8 sm:py-8 mb-6"
          style={{
            background: "linear-gradient(135deg, rgba(240,24,122,0.22) 0%, rgba(180,0,100,0.14) 50%, rgba(60,0,80,0.18) 100%)",
            border: "1px solid rgba(240,24,122,0.38)",
          }}
        >
          <div aria-hidden="true" className="absolute -top-12 -right-12 w-48 h-48 rounded-full pointer-events-none" style={{ background: "radial-gradient(circle, rgba(240,24,122,0.22) 0%, transparent 70%)" }} />
          <TrendingUp className="relative w-7 h-7 mb-3" style={{ color: PINK }} />
          <h1 className="relative text-white font-bold text-2xl sm:text-3xl leading-tight">Track Sales &amp; Traffic</h1>
          <p className="relative text-white/80 text-sm sm:text-base mt-2 leading-relaxed max-w-xl">
            Connect your store or drop a link — see exactly which creators drive your sales and traffic.
          </p>
        </header>

        <div className="space-y-5">
          <TrackCard
            icon={ShoppingBag}
            title="Shopify"
            blurb="See the sales each creator drives on your Shopify store through their own unique coupon code."
            action={<StoreAction state={shopify} name="Shopify" onOpen={() => navigate("/home-brand/shopify")} />}
            steps={SHOPIFY_STEPS}
          />
          <TrackCard
            icon={Store}
            title="WooCommerce"
            blurb="See the sales each creator drives on your WooCommerce store through their own unique coupon code."
            action={<StoreAction state={woo} name="WooCommerce" onOpen={() => navigate("/home-brand/woocommerce")} />}
            steps={WOO_STEPS}
          />
          <TrackCard
            icon={MousePointerClick}
            title="Traffic Tracking"
            blurb="Track traffic to ANY page — your website, Amazon, Flipkart, anywhere."
            action={<ActionButton primary label="View traffic" onClick={() => navigate("/home-brand/amazon")} />}
            steps={TRAFFIC_STEPS}
          />
        </div>
      </div>
    </BrandLayout>
  );
}
