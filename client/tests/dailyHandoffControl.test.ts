import { test } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

// #352: TASS "Daily handoff" control (Dispatch primary; Extract Slips / DRR in an accessible menu).

async function mount(props: Partial<{ canDispatch: boolean; disabled: boolean; variant: 'toolbar' | 'bulk' }> = {}, options: { inBulkBar?: boolean; inScrollRegion?: boolean } = {}) {
  const dom = new JSDOM(options.inScrollRegion ? '<div id="outside"></div><main id="scroll-region" style="overflow-y: auto"><div id="bulk-action-bar"><div id="root"></div></div></main>' : options.inBulkBar ? '<div id="outside"></div><div id="bulk-action-bar"><div id="root"></div></div>' : '<div id="outside"></div><div id="root"></div>', { url: 'http://localhost' });
  const names = ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const original = Object.getOwnPropertyDescriptors(globalThis);
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true });
  const { createRoot } = await import('react-dom/client');
  const { default: DailyHandoffControl } = await import('../src/features/deliveries/DailyHandoffControl');
  const calls: string[] = [];
  const root = createRoot(dom.window.document.getElementById('root')!);
  const rerender = (next: Partial<typeof props> = {}) => act(async () => root.render(React.createElement(DailyHandoffControl, {
    variant: next.variant ?? props.variant ?? 'toolbar', canDispatch: next.canDispatch ?? props.canDispatch ?? true, disabled: next.disabled ?? props.disabled,
    onDispatch: () => calls.push('dispatch'), onExtractSlips: () => calls.push('slips'), onDailyRouteSlip: () => calls.push('drr'),
  })));
  await rerender();
  const doc = dom.window.document;
  const prefix = props.variant ?? 'toolbar';
  const trigger = () => doc.getElementById(`${prefix}-daily-handoff-menu`) as HTMLButtonElement;
  const menu = () => doc.querySelector('[role="menu"]');
  const key = (target: Element, k: string) => act(async () => { target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true })); });
  const click = (target: Element) => act(async () => { (target as HTMLElement).click(); });
  return { dom, doc, calls, trigger, menu, key, click, prefix, rerender, close: async () => {
    await act(async () => root.unmount()); dom.window.close();
    for (const name of names) { if (original[name]) Object.defineProperty(globalThis, name, original[name]); else Reflect.deleteProperty(globalThis, name); }
  } };
}

test('Dispatch is a direct primary button; the menu trigger announces its popup state', async () => {
  const ui = await mount();
  try {
    const group = ui.doc.querySelector('[role="group"]')!;
    assert.equal(group.getAttribute('aria-label'), 'Daily handoff');
    await ui.click(ui.doc.getElementById('toolbar-dispatch-logistics')!);
    assert.deepEqual(ui.calls, ['dispatch']);
    assert.equal(ui.trigger().getAttribute('aria-haspopup'), 'menu');
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(ui.trigger().getAttribute('aria-label'), 'More daily handoff outputs');
    assert.equal(ui.menu(), null);
  } finally { await ui.close(); }
});

test('opening the menu focuses the first item; arrows, Home and End move focus and wrap', async () => {
  const ui = await mount();
  try {
    await ui.click(ui.trigger());
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'true');
    assert.equal(ui.trigger().getAttribute('aria-controls'), ui.menu()!.id);
    const [slips, drr] = [...ui.doc.querySelectorAll('[role="menuitem"]')];
    assert.deepEqual([slips.textContent?.trim(), drr.textContent?.trim()], ['Extract Slips (PDF)', 'Daily Route Slip (DRR)']);
    assert.equal(ui.doc.activeElement, slips);
    await ui.key(slips, 'ArrowDown'); assert.equal(ui.doc.activeElement, drr);
    await ui.key(drr, 'ArrowDown'); assert.equal(ui.doc.activeElement, slips, 'wraps to the first item');
    await ui.key(slips, 'ArrowUp'); assert.equal(ui.doc.activeElement, drr, 'wraps to the last item');
    await ui.key(drr, 'Home'); assert.equal(ui.doc.activeElement, slips);
    await ui.key(slips, 'End'); assert.equal(ui.doc.activeElement, drr);
  } finally { await ui.close(); }
});

test('Escape closes the menu and returns focus to its trigger', async () => {
  const ui = await mount();
  try {
    await ui.click(ui.trigger());
    await ui.key(ui.doc.activeElement!, 'Escape');
    assert.equal(ui.menu(), null);
    assert.equal(ui.doc.activeElement, ui.trigger());
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
  } finally { await ui.close(); }
});

test('choosing an item runs it once and closes the menu; an outside click also closes it', async () => {
  const ui = await mount();
  try {
    await ui.click(ui.trigger());
    await ui.click(ui.doc.getElementById('toolbar-tass-daily-route-slip')!);
    assert.deepEqual(ui.calls, ['drr']);
    assert.equal(ui.menu(), null);
    await ui.click(ui.trigger());
    await ui.click(ui.doc.getElementById('toolbar-extract-slips')!);
    assert.deepEqual(ui.calls, ['drr', 'slips']);
    await ui.click(ui.trigger());
    await act(async () => { ui.doc.getElementById('outside')!.dispatchEvent(new ui.dom.window.MouseEvent('mousedown', { bubbles: true })); });
    assert.equal(ui.menu(), null);
  } finally { await ui.close(); }
});

test('read-only TASS gets a labelled "Daily handoff" menu and no Dispatch button', async () => {
  const ui = await mount({ canDispatch: false });
  try {
    assert.equal(ui.doc.getElementById('toolbar-dispatch-logistics'), null);
    assert.equal(ui.trigger().textContent?.trim(), 'Daily handoff');
    assert.equal(ui.trigger().hasAttribute('aria-label'), false, 'the visible text is the accessible name');
  } finally { await ui.close(); }
});

test('the bulk variant uses bulk ids and is disabled while a bulk update runs', async () => {
  const ui = await mount({ variant: 'bulk', disabled: true });
  try {
    assert.equal((ui.doc.getElementById('bulk-dispatch-logistics') as HTMLButtonElement).disabled, true);
    assert.equal(ui.trigger().disabled, true);
    assert.ok(ui.doc.querySelector('[data-testid="bulk-daily-handoff"]'));
  } finally { await ui.close(); }
});

test('the bulk menu opens upward above the bar; the toolbar menu keeps opening downward', async () => {
  const bulk = await mount({ variant: 'bulk' });
  try {
    await bulk.click(bulk.trigger());
    const menu = bulk.menu()!;
    assert.equal(menu.getAttribute('data-placement'), 'top');
    assert.match(menu.className, /\bbottom-full\b/);
    assert.doesNotMatch(menu.className, /\btop-full\b/);
    assert.ok(bulk.doc.querySelector('[data-testid="bulk-daily-handoff"]')!.contains(menu), 'menu stays inside the bulk control');
    assert.equal(bulk.doc.activeElement, bulk.doc.getElementById('bulk-extract-slips'));
  } finally { await bulk.close(); }
  const toolbar = await mount({ variant: 'toolbar' });
  try {
    await toolbar.click(toolbar.trigger());
    assert.equal(toolbar.menu()!.getAttribute('data-placement'), 'bottom');
    assert.match(toolbar.menu()!.className, /\btop-full\b/);
  } finally { await toolbar.close(); }
});

test('bulk Dispatch is secondary glass while the toolbar keeps the solid primary', async () => {
  const bulk = await mount({ variant: 'bulk' });
  try {
    const dispatch = bulk.doc.getElementById('bulk-dispatch-logistics')!;
    assert.match(dispatch.className, /bg-white\/15/);
    assert.doesNotMatch(dispatch.className, /(^|\s)bg-white(\s|$)/);
  } finally { await bulk.close(); }
});

test('ArrowDown / ArrowUp on the trigger open the menu at the first / last item; Escape on the trigger closes it', async () => {
  const ui = await mount({ variant: 'bulk' });
  try {
    await ui.key(ui.trigger(), 'ArrowDown');
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'true');
    assert.equal(ui.doc.activeElement, ui.doc.getElementById('bulk-extract-slips'));
    await ui.key(ui.doc.activeElement!, 'Escape');
    assert.equal(ui.menu(), null);
    assert.equal(ui.doc.activeElement, ui.trigger());
    await ui.key(ui.trigger(), 'ArrowUp');
    assert.equal(ui.doc.activeElement, ui.doc.getElementById('bulk-tass-daily-route-slip'), 'ArrowUp starts at the last item');
    ui.trigger().focus();
    await ui.key(ui.trigger(), 'Escape');
    assert.equal(ui.menu(), null);
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
  } finally { await ui.close(); }
});

test('an open menu closes when the control becomes disabled (bulk update in flight)', async () => {
  const ui = await mount({ variant: 'bulk' });
  try {
    await ui.click(ui.trigger());
    assert.ok(ui.menu());
    await ui.rerender({ disabled: true });
    assert.equal(ui.menu(), null);
    assert.equal(ui.trigger().disabled, true);
  } finally { await ui.close(); }
});

test('the open bulk menu is clamped inside the viewport and re-measured on resize and short heights', async () => {
  const ui = await mount({ variant: 'bulk' });
  const win = ui.dom.window as unknown as Window & typeof globalThis;
  const setViewport = (width: number, height: number) => {
    Object.defineProperty(win, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: height, configurable: true });
  };
  let box = { left: 20, right: 120, top: 600, bottom: 632 };
  const rect = (r: { left: number; right: number; top: number; bottom: number }) =>
    ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect;
  const original = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.getAttribute('data-testid') === 'bulk-daily-handoff') return rect(box);
    if (this.id === 'bulk-daily-handoff-menu') return rect({ ...box, left: box.right - 30 });
    return rect({ left: 0, right: 0, top: 0, bottom: 0 });
  };
  try {
    setViewport(320, 700);
    await ui.click(ui.trigger());
    const menu = () => ui.menu() as HTMLElement;
    const edges = () => {
      const wrapperLeft = box.left; const left = wrapperLeft + parseFloat(menu().style.left); const width = parseFloat(menu().style.width);
      return { left, right: left + width, width, maxHeight: parseFloat(menu().style.maxHeight) };
    };
    // A right-aligned 256px menu would start at -136px; it is clamped to the 12px left edge.
    assert.deepEqual(edges(), { left: 12, right: 268, width: 256, maxHeight: 580 });
    assert.equal(menu().getAttribute('data-placement'), 'top', 'still opens upward');
    // Narrow resize while open: the width shrinks and both edges stay inside the viewport.
    setViewport(200, 700);
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    assert.deepEqual(edges(), { left: 12, right: 188, width: 176, maxHeight: 580 });
    // Control near the right edge: the right side is clamped too.
    setViewport(320, 700); box = { left: 280, right: 316, top: 600, bottom: 632 };
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    assert.deepEqual(edges(), { left: 52, right: 308, width: 256, maxHeight: 580 });
    // Short window: the cap is exactly the space above the trigger, so a menu filled to its cap
    // ends at the 12px top edge (top = trigger top - 8px gap - maxHeight).
    box = { left: 20, right: 120, top: 100, bottom: 132 };
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    assert.equal(edges().maxHeight, 80);
    assert.ok(box.top - 8 - edges().maxHeight >= 12, 'filled menu stays inside the viewport top');
    // Too close to the top for even one item: the menu closes (still never flipping down) and
    // focus returns to the trigger instead of the menu overflowing the viewport.
    menu().querySelector<HTMLElement>('[role="menuitem"]')!.focus();
    box = { left: 20, right: 120, top: 30, bottom: 62 };
    await act(async () => { win.dispatchEvent(new win.Event('scroll')); });
    assert.equal(ui.menu(), null);
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(ui.doc.activeElement, ui.trigger());
  } finally {
    win.HTMLElement.prototype.getBoundingClientRect = original;
    await ui.close();
  }
});

test('the toolbar menu caps its height to the space below the trigger and closes when none is left', async () => {
  const ui = await mount({ variant: 'toolbar' });
  const win = ui.dom.window as unknown as Window & typeof globalThis;
  Object.defineProperty(win, 'innerWidth', { value: 1280, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 700, configurable: true });
  let box = { left: 900, right: 1100, top: 468, bottom: 500 };
  const original = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const r = this.getAttribute('data-testid') === 'toolbar-daily-handoff' ? box : { left: 0, right: 0, top: 0, bottom: 0 };
    return { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) } as DOMRect;
  };
  try {
    await ui.click(ui.trigger());
    const maxHeight = parseFloat((ui.menu() as HTMLElement).style.maxHeight);
    assert.equal(maxHeight, 182);
    assert.ok(box.bottom + 6 + maxHeight <= 700 - 12, 'filled menu ends inside the viewport bottom');
    assert.equal((ui.menu() as HTMLElement).style.bottom, '', 'toolbar keeps its downward CSS placement (no bulk bottom override)');
    assert.equal(ui.menu()!.getAttribute('data-placement'), 'bottom');
    box = { left: 900, right: 1100, top: 648, bottom: 680 };
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    assert.equal(ui.menu(), null);
    assert.equal(ui.doc.activeElement, ui.trigger());
  } finally {
    win.HTMLElement.prototype.getBoundingClientRect = original;
    await ui.close();
  }
});

test('the bulk menu anchors above the whole #bulk-action-bar, not just its own control (QA run 1)', async () => {
  const ui = await mount({ variant: 'bulk' }, { inBulkBar: true });
  const win = ui.dom.window as unknown as Window & typeof globalThis;
  const setViewport = (width: number, height: number) => {
    Object.defineProperty(win, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: height, configurable: true });
  };
  type Box = { left: number; right: number; top: number; bottom: number };
  let bar: Box; let control: Box;
  const rect = (r: Box) => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect;
  const original = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.id === 'bulk-action-bar') return rect(bar);
    if (this.getAttribute('data-testid') === 'bulk-daily-handoff') return rect(control);
    return rect({ left: 0, right: 0, top: 0, bottom: 0 });
  };
  const menu = () => ui.menu() as HTMLElement;
  // Menu edges in viewport coordinates, derived from the inline offsets relative to the control.
  const geometry = () => {
    const bottom = control.bottom - parseFloat(menu().style.bottom);
    const left = control.left + parseFloat(menu().style.left);
    return { bottom, left, right: left + parseFloat(menu().style.width), maxHeight: parseFloat(menu().style.maxHeight) };
  };
  try {
    // 1. Desktop: bar padding + border put bar.top 11.5px above the control (Run 1 overlap was 3.5px).
    setViewport(1440, 900);
    bar = { left: 400, right: 1200, top: 807, bottom: 862 }; control = { left: 1000, right: 1180, top: 818.5, bottom: 850.5 };
    await ui.click(ui.trigger());
    assert.equal(menu().style.marginBottom, '0px', 'CSS mb-2 fallback is not double-counted');
    assert.ok(geometry().bottom <= bar.top - 8, `menu bottom ${geometry().bottom} clears bar top ${bar.top} by 8px`);
    assert.equal(geometry().maxHeight, Math.floor(bar.top - 8 - 12));
    assert.equal(menu().getAttribute('data-placement'), 'top');
    // 2. Wrapped mobile bar: the control sits on a lower row; the menu must clear the bar's top row.
    setViewport(320, 700);
    bar = { left: 12, right: 308, top: 507, bottom: 670 }; control = { left: 120, right: 300, top: 627, bottom: 658 };
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    const wrapped = geometry();
    assert.ok(wrapped.bottom <= 499, `menu bottom ${wrapped.bottom} is above the wrapped bar top (507 - 8)`);
    assert.ok(wrapped.left >= 12 && wrapped.right <= 308, `horizontal edges ${wrapped.left}-${wrapped.right} stay inside [12, 308]`);
    assert.equal(wrapped.maxHeight, Math.floor(507 - 8 - 12), 'height cap comes from bar.top, not the control');
    // 3. Short re-wrap: the control alone would still fit a menu, but the whole bar leaves < one item.
    bar = { left: 12, right: 308, top: 60, bottom: 230 }; control = { left: 120, right: 300, top: 190, bottom: 221 };
    setViewport(320, 240);
    menu().querySelector<HTMLElement>('[role="menuitem"]')!.focus();
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    assert.equal(ui.menu(), null, 'closes instead of overlapping the bar or the viewport top');
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(ui.doc.activeElement, ui.trigger());
  } finally {
    win.HTMLElement.prototype.getBoundingClientRect = original;
    await ui.close();
  }
});

test('the bulk menu caps and closes against the visible top of its scrolling ancestor, not just the viewport (CR run 5)', async () => {
  const ui = await mount({ variant: 'bulk' }, { inScrollRegion: true });
  const win = ui.dom.window as unknown as Window & typeof globalThis;
  Object.defineProperty(win, 'innerWidth', { value: 390, configurable: true });
  type Box = { left: number; right: number; top: number; bottom: number };
  // The app's overflow-y-auto main region starts below a 60px navbar.
  const region: Box = { left: 0, right: 390, top: 60, bottom: 260 };
  let bar: Box; let control: Box;
  const rect = (r: Box) => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect;
  const original = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.id === 'scroll-region') return rect(region);
    if (this.id === 'bulk-action-bar') return rect(bar);
    if (this.getAttribute('data-testid') === 'bulk-daily-handoff') return rect(control);
    return rect({ left: 0, right: 0, top: 0, bottom: 0 });
  };
  const menu = () => ui.menu() as HTMLElement;
  try {
    // 390x260-like wrap: bar top 145 leaves 145 - 8 - 60 = 77px visible above it inside the region.
    Object.defineProperty(win, 'innerHeight', { value: 260, configurable: true });
    bar = { left: 12, right: 378, top: 145, bottom: 248 }; control = { left: 150, right: 370, top: 210, bottom: 241 };
    await ui.click(ui.trigger());
    const maxHeight = parseFloat(menu().style.maxHeight);
    assert.equal(maxHeight, 145 - 8 - 60, 'cap measured from the scroll region top, not the 12px viewport edge');
    const menuBottom = control.bottom - parseFloat(menu().style.bottom);
    assert.ok(menuBottom - maxHeight >= region.top, 'a filled menu stays inside the visible scroll region');
    assert.ok(menuBottom <= bar.top - 8, 'still clears the whole bar by 8px');
    // 390x230: bar top 75 -> 55px above it in the viewport, but only 7px inside the region. Close and refocus.
    menu().querySelector<HTMLElement>('[role="menuitem"]')!.focus();
    Object.defineProperty(win, 'innerHeight', { value: 230, configurable: true });
    bar = { left: 12, right: 378, top: 75, bottom: 218 }; control = { left: 150, right: 370, top: 180, bottom: 211 };
    await act(async () => { win.dispatchEvent(new win.Event('resize')); });
    assert.equal(ui.menu(), null, 'closes instead of staying open with 7 clipped pixels');
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(ui.doc.activeElement, ui.trigger());
  } finally {
    win.HTMLElement.prototype.getBoundingClientRect = original;
    await ui.close();
  }
});

test('opening into a slot too short for one item keeps focus on the trigger, for ArrowDown and click (CR run 6)', async () => {
  const ui = await mount({ variant: 'bulk' }, { inScrollRegion: true });
  const win = ui.dom.window as unknown as Window & typeof globalThis;
  Object.defineProperty(win, 'innerWidth', { value: 390, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 230, configurable: true });
  type Box = { left: number; right: number; top: number; bottom: number };
  const region: Box = { left: 0, right: 390, top: 60, bottom: 230 };
  // 390x230: bar top 75 leaves only 7px inside the scroll region.
  let bar: Box = { left: 12, right: 378, top: 75, bottom: 218 };
  let control: Box = { left: 150, right: 370, top: 180, bottom: 211 };
  const rect = (r: Box) => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect;
  const original = win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.id === 'scroll-region') return rect(region);
    if (this.id === 'bulk-action-bar') return rect(bar);
    if (this.getAttribute('data-testid') === 'bulk-daily-handoff') return rect(control);
    return rect({ left: 0, right: 0, top: 0, bottom: 0 });
  };
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  try {
    ui.trigger().focus();
    await ui.key(ui.trigger(), 'ArrowDown'); await settle();
    assert.equal(ui.menu(), null, 'no room: the menu stays closed');
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(ui.doc.activeElement, ui.trigger(), 'ArrowDown open keeps focus on the trigger');
    ui.trigger().focus(); // browsers focus a clicked button
    await ui.click(ui.trigger()); await settle();
    assert.equal(ui.menu(), null);
    assert.equal(ui.trigger().getAttribute('aria-expanded'), 'false');
    assert.equal(ui.doc.activeElement, ui.trigger(), 'pointer open keeps focus on the trigger');
    // With room (390x260-like wrap), opening still focuses the first item.
    bar = { left: 12, right: 378, top: 145, bottom: 248 }; control = { left: 150, right: 370, top: 210, bottom: 241 };
    await ui.key(ui.trigger(), 'ArrowDown'); await settle();
    assert.ok(ui.menu());
    assert.equal(ui.doc.activeElement, ui.doc.getElementById('bulk-extract-slips'));
  } finally {
    win.HTMLElement.prototype.getBoundingClientRect = original;
    await ui.close();
  }
});
