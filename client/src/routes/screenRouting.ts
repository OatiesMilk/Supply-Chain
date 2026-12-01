import { DeliveryCategory } from '../types';
import { loadState, saveState } from '../utils/persistence';

// "Sales Orders" is a real record category but has no dedicated sidebar item
// (only the 9 confirmed items do). Records in that category are still
// reachable by deep-linking to this screen key - just not from the sidebar.
export const CATEGORY_SCREENS: Record<string, DeliveryCategory> = {
  deliveries: 'Deliveries',
  rma: 'RMA',
  accounting_collection: 'Accounting Collection',
  procurement_pickup: 'Procurement Pick-up',
  sales_orders: 'Sales Orders'
};

export function screenKeyForCategory(category: DeliveryCategory): string {
  const found = Object.entries(CATEGORY_SCREENS).find(([, cat]) => cat === category);
  return found ? found[0] : 'dashboard';
}

// The three driver screens share one "Drivers" sidebar item and are switched
// with tabs. Each tab keeps its own screen key, URL and permission grant.
export const DRIVER_TABS = [
  { screen: 'driver', label: 'View' },
  { screen: 'driver_board', label: 'Board' },
  { screen: 'driver_manager', label: 'Manager' },
] as const;

const LAST_DRIVER_TAB_KEY = 'last_driver_tab';

export function isDriverScreen(screen: string): boolean {
  return DRIVER_TABS.some(tab => tab.screen === screen);
}

export function rememberDriverTab(screen: string): void {
  if (isDriverScreen(screen)) saveState(LAST_DRIVER_TAB_KEY, screen);
}

// Where the "Drivers" sidebar item opens: the last tab used if it is still
// granted, otherwise the first granted tab. Null when none are granted.
export function driverLandingScreen(canAccess: (screen: string) => boolean): string | null {
  const last = loadState<string | null>(LAST_DRIVER_TAB_KEY, null);
  if (last && isDriverScreen(last) && canAccess(last)) return last;
  return DRIVER_TABS.find(tab => canAccess(tab.screen))?.screen ?? null;
}

const MY_REQUESTS = 'my_requests';
/** Screens whose old `?request=<id>` links (before My Requests existed) now open My Requests for TASS. */
const LEGACY_REQUEST_SCREENS = ['rma', 'suppliers'];

/** `?request=<id>` deep links (Feature 4b) open an addition request; they never select a record.
 * History-neutral: initial hydration and popstate only ever rewrite the current entry (replaceState), first to
 * the exact canonical URL the store navigation would build, so the store never pushes a duplicate entry and
 * Back never lands on a URL that redirects forward again. Only user navigation adds history. */
export function syncAuthenticatedRoute(screens: Set<string>, navigate: (screen: string, itemId?: string) => void,
  openAdditionRequest?: (screen: string, requestId: string) => void) {
  const canonicalize = (path: string, state: Record<string, unknown>) => {
    if (window.location.pathname + window.location.search !== path) window.history.replaceState(state, '', path);
  };
  const openRequest = (screen: string, requestId: string) => {
    canonicalize(`/${screen}?request=${encodeURIComponent(requestId)}`, { screen, request_id: requestId });
    openAdditionRequest!(screen, requestId);
  };
  const open = (screen: string, itemId?: string) => {
    canonicalize(`/${screen}${itemId ? `?item=${itemId}` : ''}`, { screen, item_id: itemId });
    navigate(screen, itemId);
  };
  let requested = window.location.pathname.substring(1) || 'dashboard';
  const params = new URLSearchParams(window.location.search);
  const requestId = params.get('request');
  // Friendly kebab-case alias for the canonical snake_case screen key.
  if (requested === 'my-requests' && screens.has(MY_REQUESTS)) requested = MY_REQUESTS;
  // Checked before screens.has(requested): a TASS user without RMA still follows an old bookmark.
  if (requestId && openAdditionRequest && LEGACY_REQUEST_SCREENS.includes(requested) && screens.has(MY_REQUESTS)) {
    openRequest(MY_REQUESTS, requestId);
    return;
  }
  if (screens.has(requested)) {
    // Old request links on RMA/Suppliers have no consumer for other roles: open the screen without ?request=.
    if (requestId && LEGACY_REQUEST_SCREENS.includes(requested)) open(requested);
    else if (requestId && openAdditionRequest) openRequest(requested, requestId);
    else open(requested, params.get('item') || undefined);
    return;
  }
  const fallback = screens.has('dashboard') ? 'dashboard' : screens.values().next().value ?? 'no-access';
  if (fallback) open(fallback);
}

export function keepLoginRoute() {
  const sync = () => window.history.replaceState({ screen: 'login' }, '', '/login');
  sync();
  window.addEventListener('popstate', sync);
  return () => window.removeEventListener('popstate', sync);
}
