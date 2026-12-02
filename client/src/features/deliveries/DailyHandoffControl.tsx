import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, FileSpreadsheet, FileStack, Send } from 'lucide-react';

interface Props {
  /** Toolbar (light) or bulk-selection bar (dark); also prefixes the element ids. */
  variant: 'toolbar' | 'bulk';
  /** TASS with RMA write access dispatches; read-only TASS still gets the two outputs. */
  canDispatch: boolean;
  disabled?: boolean;
  onDispatch: () => void;
  onExtractSlips: () => void;
  onDailyRouteSlip: () => void;
}

const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
const motion = 'transition-[transform,background-color,border-color,color] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100';
const STYLES = {
  toolbar: {
    primary: `inline-flex items-center gap-1.5 rounded-l-lg bg-brand-blue px-3 py-2 text-xs font-semibold text-white hover:bg-brand-blue-hover disabled:opacity-60 cursor-pointer ${focusRing} focus-visible:outline-brand-blue`,
    trigger: `inline-flex items-center gap-1.5 border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-slate-300 hover:bg-slate-50 disabled:opacity-60 cursor-pointer ${focusRing} focus-visible:outline-brand-blue`,
    // Opens below the page toolbar.
    menu: 'top-full mt-1.5 handoff-popover-down',
    placement: 'bottom',
  },
  bulk: {
    // Secondary "glass" styling: Apply stays the only solid primary action in the bulk bar.
    primary: `inline-flex items-center gap-1.5 rounded-l-lg border border-white/25 bg-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/25 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${motion} ${focusRing} focus-visible:outline-white`,
    trigger: `inline-flex items-center gap-1.5 border border-white/25 bg-white/10 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${motion} ${focusRing} focus-visible:outline-white`,
    // The bulk bar sits at the bottom of the viewport, so its menu opens upward.
    menu: 'bottom-full mb-2 handoff-popover-up',
    placement: 'top',
  },
} as const;

/** Minimum gap between the menu and the viewport edges, and the menu's preferred width (w-64). */
const EDGE = 12;
const MENU_WIDTH = 256;
/** Below one item's height the menu is unusable; it closes (focus back on the trigger) instead of overflowing. */
const MIN_MENU_HEIGHT = 48;

/** Clear space between the bulk menu and the top of the whole #bulk-action-bar. */
const BULK_GAP = 8;

/** `bottom` (bulk only) is the inline offset from the wrapper's bottom that lifts the menu above the whole bar. */
/** Visible top edge (viewport px) of the nearest ancestor that clips vertical overflow, or 0 when none does. */
function clipTop(from: HTMLElement | null): number {
  for (let el = from?.parentElement ?? null; el && el !== document.body; el = el.parentElement) {
    if (/^(auto|scroll|hidden|clip)$/.test(window.getComputedStyle(el).overflowY)) {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) return rect.top;
    }
  }
  return 0;
}

type MenuPosition = { left: number; width: number; maxHeight: number; originX: number; bottom: number | null };

/** TASS end-of-day outputs in one place: Dispatch to Logistics is the primary action; slips and DRR sit in its menu. */
export default function DailyHandoffControl({ variant, canDispatch, disabled = false, onDispatch, onExtractSlips, onDailyRouteSlip }: Props) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const initialFocus = useRef<'first' | 'last'>('first');
  /** Set when the opening measurement finds no room; the opening commit then must not focus a menu item. */
  const refused = useRef(false);
  const menuId = useId();
  const style = STYLES[variant];
  const Chevron = variant === 'bulk' ? ChevronUp : ChevronDown;

  const close = (refocus = true) => { setOpen(false); if (refocus) trigger.current?.focus(); };
  const items = () => [...(wrapper.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
  const openMenu = (focus: 'first' | 'last') => { initialFocus.current = focus; setOpen(true); };

  // An in-flight bulk update disables the control; never leave its menu floating open.
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  // Keep the open menu inside the viewport: right-align it to the control, then clamp its final
  // left/right edges into [EDGE, innerWidth - EDGE], and cap its height to the space available in
  // its opening direction (above the trigger for the bulk bar, below it for the toolbar).
  // Re-measured on open, resize, scroll and when the surrounding bar re-wraps. Without layout
  // (zero-size rects, e.g. JSDOM) the CSS classes alone position it.
  useLayoutEffect(() => {
    if (!open) { setPosition(null); return; }
    refused.current = false;
    const measure = () => {
      const box = wrapper.current?.getBoundingClientRect();
      if (!box || (box.width === 0 && box.height === 0)) { setPosition(null); return; }
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const width = Math.max(0, Math.min(MENU_WIDTH, viewportWidth - 2 * EDGE));
      const left = Math.min(Math.max(box.right - width, EDGE), Math.max(EDGE, viewportWidth - EDGE - width));
      // The bulk menu anchors above the whole #bulk-action-bar (its padding/border, and any upper rows
      // when the bar wraps), not just above this control. Falls back to the control when no bar is measured.
      const barBox = variant === 'bulk' ? wrapper.current?.closest<HTMLElement>('#bulk-action-bar')?.getBoundingClientRect() : undefined;
      const anchorTop = barBox && barBox.height > 0 ? Math.min(box.top, barBox.top) : box.top;
      const gap = variant === 'bulk' ? BULK_GAP : 6;
      // Above the bar, the usable space ends at the visible top of the nearest overflow-clipping
      // ancestor (e.g. the app's scrolling main region below the navbar), intersected with the viewport.
      const available = variant === 'bulk' ? anchorTop - gap - Math.max(EDGE, clipTop(wrapper.current)) : viewportHeight - box.bottom - gap - EDGE;
      const bottom = variant === 'bulk' ? Math.ceil(box.bottom - (anchorTop - gap)) : null;
      const triggerBox = trigger.current?.getBoundingClientRect();
      const anchorX = triggerBox && triggerBox.width > 0 ? triggerBox.left + triggerBox.width / 2 : box.right;
      // The cap is exactly the space in the opening direction (the menu scrolls inside it). When even
      // one item no longer fits there, close rather than overflow the viewport; the bulk menu never flips down.
      if (available < MIN_MENU_HEIGHT) {
        refused.current = true;
        setOpen(false);
        if (wrapper.current?.contains(document.activeElement)) trigger.current?.focus();
        return;
      }
      const next = { left: Math.round(left - box.left), width: Math.round(width), maxHeight: Math.floor(available), originX: Math.round(Math.min(Math.max(anchorX - left, 0), width)), bottom };
      setPosition(prev => prev && prev.left === next.left && prev.width === next.width && prev.maxHeight === next.maxHeight && prev.originX === next.originX && prev.bottom === next.bottom ? prev : next);
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const container = wrapper.current?.parentElement;
    if (observer && container) observer.observe(container);
    const bar = variant === 'bulk' ? wrapper.current?.closest<HTMLElement>('#bulk-action-bar') : null;
    if (observer && bar && bar !== container) observer.observe(bar);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      observer?.disconnect();
    };
  }, [open, variant]);

  useEffect(() => {
    if (!open) return;
    // An open refused for lack of space keeps focus on the trigger instead of a soon-removed item.
    if (refused.current) { trigger.current?.focus(); return; }
    const list = items();
    (initialFocus.current === 'last' ? list[list.length - 1] : list[0])?.focus();
    const onPointer = (event: MouseEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); openMenu('first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); openMenu('last'); }
    else if (event.key === 'Escape' && open) { event.preventDefault(); close(); }
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); list[(index + 1) % list.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); list[(index - 1 + list.length) % list.length]?.focus(); }
    else if (event.key === 'Home') { event.preventDefault(); list[0]?.focus(); }
    else if (event.key === 'End') { event.preventDefault(); list[list.length - 1]?.focus(); }
    else if (event.key === 'Tab') setOpen(false);
  };
  const choose = (action: () => void) => { close(false); action(); };
  const itemClass = `flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none cursor-pointer`;
  const positionStyle = position ? {
    left: position.left, right: 'auto', width: position.width, maxHeight: position.maxHeight,
    transformOrigin: `${position.originX}px ${variant === 'bulk' ? '100%' : '0%'}`,
    // Bulk: replace the CSS bottom-full + mb-2 fallback with the measured whole-bar offset.
    ...(position.bottom !== null ? { bottom: position.bottom, marginBottom: 0 } : {}),
  } : undefined;

  return (
    <div ref={wrapper} role="group" aria-label="Daily handoff" className="relative inline-flex" data-testid={`${variant}-daily-handoff`}>
      {canDispatch && (
        <button type="button" id={`${variant}-dispatch-logistics`} onClick={onDispatch} disabled={disabled} className={style.primary}>
          <Send className="h-3.5 w-3.5" aria-hidden="true" /> Dispatch to Logistics
        </button>
      )}
      <button
        ref={trigger}
        type="button"
        id={`${variant}-daily-handoff-menu`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={canDispatch ? 'More daily handoff outputs' : undefined}
        disabled={disabled}
        onClick={() => { initialFocus.current = 'first'; setOpen(value => !value); }}
        onKeyDown={onTriggerKeyDown}
        className={`${style.trigger} ${canDispatch ? 'rounded-r-lg border-l-0' : 'rounded-lg'}`}
      >
        {!canDispatch && 'Daily handoff'}
        <Chevron className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div ref={menu} id={menuId} role="menu" aria-label="Daily handoff outputs" onKeyDown={onMenuKeyDown} data-placement={style.placement} style={positionStyle}
          className={`absolute right-0 ${style.menu} z-30 w-64 max-w-[calc(100vw-2rem)] max-h-[calc(100vh-7rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 text-left shadow-lg`}>
          <div role="presentation" className="px-3 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Outputs</div>
          <button type="button" role="menuitem" tabIndex={-1} id={`${variant}-extract-slips`} className={itemClass} onClick={() => choose(onExtractSlips)}>
            <FileStack className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" /> Extract Slips (PDF)
          </button>
          <button type="button" role="menuitem" tabIndex={-1} id={`${variant}-tass-daily-route-slip`} className={itemClass} onClick={() => choose(onDailyRouteSlip)}>
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" /> Daily Route Slip (DRR)
          </button>
        </div>
      )}
    </div>
  );
}
