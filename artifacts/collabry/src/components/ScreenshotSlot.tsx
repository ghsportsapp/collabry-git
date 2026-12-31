import { PINK } from "@/components/BrandLayout";

const PUBLIC_BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const PLACEHOLDER = "/track-guide/placeholder.svg";

/**
 * Highlighted callout frame around a how-to screenshot. Without `src` it shows a
 * placeholder. To add a real screenshot, put the file in `public/track-guide/`
 * and pass its path, e.g. src="/track-guide/woo-1.png".
 */
export default function ScreenshotSlot({
  src,
  alt,
  className = "",
}: {
  src?: string;
  alt: string;
  className?: string;
}) {
  return (
    <div
      className={`relative rounded-xl p-1.5 ${className}`}
      style={{
        background: "rgba(225,79,105,0.08)",
        border: `1.5px ${src ? "solid" : "dashed"} rgba(225,79,105,0.55)`,
        boxShadow: "0 0 20px rgba(225,79,105,0.12)",
      }}
    >
      {/* Callout pointer: aims up at the step text on mobile, left at it on wider screens */}
      <span
        aria-hidden="true"
        className="absolute w-2.5 h-2.5 rotate-45 -top-[5px] left-6 sm:top-1/2 sm:-left-[5px] sm:-translate-y-1/2"
        style={{ background: PINK }}
      />
      <img
        src={`${PUBLIC_BASE}${src ?? PLACEHOLDER}`}
        alt={src ? alt : ""}
        loading="lazy"
        className="relative block w-full aspect-[16/10] object-contain rounded-lg"
        style={{ background: "#15151D" }}
      />
    </div>
  );
}
