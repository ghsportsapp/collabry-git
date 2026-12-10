/* Shared bridge for "focus a deal" when a deal notification is clicked while the
   user is ALREADY on the deals page. wouter's useLocation tracks the path only,
   so a query-only change (?tab=…&deal=…) doesn't re-render the mounted deals
   page. The notification click handlers therefore navigate() as usual AND fire
   this event; CreatorDeals / BrandDeals listen and switch tab + scroll + open
   chat. On a fresh (cross-page) navigation the page instead reads the URL on
   mount, so this is purely the already-mounted case. */

export const DEAL_FOCUS_EVENT = "collabry:deal-focus";

export interface DealFocusDetail {
  tab: string;
  dealId: string;
  chat: boolean;
}

/** If `url` is a deals-list route carrying ?deal=, dispatch a deal-focus event
 *  parsed from its query. No-op for any other URL. */
export function dispatchDealFocus(url: string): void {
  const qIdx = url.indexOf("?");
  if (qIdx < 0) return;
  const path = url.slice(0, qIdx);
  if (!/\/deals$/.test(path)) return;
  const p = new URLSearchParams(url.slice(qIdx + 1));
  const dealId = p.get("deal");
  if (!dealId) return;
  const detail: DealFocusDetail = {
    tab: p.get("tab") ?? "live",
    dealId,
    chat: p.get("chat") === "1",
  };
  window.dispatchEvent(new CustomEvent<DealFocusDetail>(DEAL_FOCUS_EVENT, { detail }));
}
