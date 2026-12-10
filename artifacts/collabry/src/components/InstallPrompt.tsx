import { useEffect, useState } from "react";
import { useInstallPrompt } from "@/hooks/useInstallPrompt";
import { IosInstallInstructions } from "@/components/IosInstallInstructions";

const STORAGE_KEY = "collabry.installPromptDismissedAt";
const SUPPRESS_FOR_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function InstallPrompt() {
  const { canInstall, isInstalled, platform, promptInstall } =
    useInstallPrompt();
  const [hidden, setHidden] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const dismissedAt = Number(raw);
    if (!Number.isFinite(dismissedAt)) return false;
    return Date.now() - dismissedAt < SUPPRESS_FOR_MS;
  });
  const [showIosInstructions, setShowIosInstructions] = useState(false);

  // Reset hidden if the user clears storage in the same tab.
  useEffect(() => {
    if (isInstalled) setHidden(true);
  }, [isInstalled]);

  if (hidden || isInstalled) return null;
  // On Android/desktop, only render once the browser allows us to install.
  if (platform !== "ios" && !canInstall) return null;
  // iOS: only Safari supports install; skip everything else.
  if (platform === "ios") {
    const isSafari = /^((?!chrome|android|crios|fxios|edgios).)*safari/i.test(
      navigator.userAgent
    );
    if (!isSafari) return null;
  }

  const dismiss = () => {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now()));
    setHidden(true);
  };

  const handleInstall = async () => {
    if (platform === "ios") {
      setShowIosInstructions(true);
      return;
    }
    await promptInstall();
  };

  return (
    <>
      <div
        role="region"
        aria-label="Install Collabry"
        style={{
          position: "fixed",
          bottom: 16,
          left: 16,
          right: 16,
          maxWidth: 420,
          margin: "0 auto",
          padding: "14px 16px",
          borderRadius: 14,
          background: "#15151c",
          color: "#fff",
          boxShadow: "0 8px 30px rgba(0,0,0,0.45)",
          display: "flex",
          alignItems: "center",
          gap: 12,
          fontFamily: "Poppins, sans-serif",
          zIndex: 60,
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Install Collabry</div>
          <div style={{ fontSize: 12, color: "#cfcfd6", marginTop: 2 }}>
            Add it to your home screen for a faster, app-like experience.
          </div>
        </div>
        <button
          onClick={handleInstall}
          style={{
            background: "#F0187A",
            color: "#fff",
            border: 0,
            padding: "8px 14px",
            borderRadius: 8,
            fontWeight: 600,
            fontSize: 13,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          Install
        </button>
        {/* Close sits ABOVE the card's top-right so the chatbot FAB (bottom-right)
            can't overlap it on mobile — it floats clear of both. */}
        <button
          aria-label="Dismiss"
          onClick={dismiss}
          style={{
            position: "absolute",
            top: -14,
            right: 6,
            width: 30,
            height: 30,
            borderRadius: "50%",
            background: "#23232c",
            color: "#fff",
            border: "1px solid rgba(255,255,255,0.18)",
            boxShadow: "0 4px 14px rgba(0,0,0,0.55)",
            fontSize: 18,
            lineHeight: 1,
            cursor: "pointer",
            padding: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 2,
          }}
        >
          ×
        </button>
      </div>

      <IosInstallInstructions
        open={showIosInstructions}
        onClose={() => setShowIosInstructions(false)}
      />
    </>
  );
}
