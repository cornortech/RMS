import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus, Minus, Trash2, Search, X, Loader2, AlertTriangle, Ban, Bike, Phone, Check,
  ChevronDown, UtensilsCrossed, RotateCcw,
} from 'lucide-react';
import ItemLabel from './ItemLabel';

// =====================================================================
// ✏️ BILL EDITOR — shared by Create Bill, Pending Bills and Delivery Bills
//
//   <BillItemsEditor>   items with − / + / remove and "Add item" (from the menu)
//   <CancelBillDialog>  cancel a bill with a reason (it stays in Billing & VAT Audit)
//   <RiderPicker>       pick a rider from the Delivery page
//   (BillEditModal.tsx uses these to change a Pending / Delivery bill)
//
// The SERVER checks prices and works out the final totals.
// =====================================================================

const API_BASE = (import.meta.env.VITE_API_URL || 'https://rms-elhj.onrender.com').trim().replace(/\/+$/, '');

type Lang = 'en' | 'ne';
const t = (lang: Lang, en: string, ne: string) => (lang === 'en' ? en : ne);
const money = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(2);
const FOCUS = 'outline-none focus-visible:ring-4 focus-visible:ring-purple-500/25';

export interface EditItem {
  itemName: string;
  description?: string;
  quantity: number;
  rate: number;
  total: number;
}

export interface Rider {
  _id: string;
  name: string;
  phone: string;
  status?: string;
  isActive?: boolean;
  vehicleType?: string;
  vehicleNumber?: string;
  activeOrders?: number;
}

export const withTotal = (i: EditItem): EditItem => ({ ...i, total: Math.round(i.rate * i.quantity * 100) / 100 });

export function Portal({ children }: { children: React.ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
}

export function EditorStyles() {
  return (
    <style>{`
      @keyframes beFade { from { opacity: 0 } to { opacity: 1 } }
      @keyframes bePop { from { opacity: 0; transform: translateY(8px) scale(.98) } to { opacity: 1; transform: none } }
      .be-fade { animation: beFade .18s ease-out both }
      .be-pop { animation: bePop .22s cubic-bezier(.22,1,.36,1) both }
      .be-no-spin::-webkit-outer-spin-button, .be-no-spin::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0 }
      .be-no-spin { -moz-appearance: textfield }
      @media (prefers-reduced-motion: reduce) { .be-fade, .be-pop { animation: none } }
    `}</style>
  );
}

// ---------------------------------------------------------------------
// 📋 Menu (for "Add item"). Loaded once and shared.
// ---------------------------------------------------------------------
interface MenuRow {
  itemName: string;
  price: number;
  category: string;
  description?: string;
  available: boolean;
}
let menuCache: MenuRow[] | null = null;
let menuLoading: Promise<MenuRow[]> | null = null;

function loadMenu(): Promise<MenuRow[]> {
  if (menuCache) return Promise.resolve(menuCache);
  if (!menuLoading) {
    menuLoading = fetch(`${API_BASE}/api/menu`)
      .then((r) => r.json())
      .then((json) => {
        const rows: MenuRow[] = (json?.data || [])
          .filter((m: any) => m?.itemName)
          .map((m: any) => ({
            itemName: String(m.itemName),
            price: Number(m.price) || 0,
            category: String(m.category || 'Other'),
            description: String(m.description || ''),
            available: String(m.status || 'Available') !== 'Unavailable',
          }))
          .sort((a: MenuRow, b: MenuRow) => a.itemName.localeCompare(b.itemName));
        menuCache = rows;
        return rows;
      })
      .catch(() => {
        menuLoading = null;
        return [];
      });
  }
  return menuLoading;
}

function useMenu(open: boolean) {
  const [menu, setMenu] = useState<MenuRow[]>(menuCache || []);
  const [loading, setLoading] = useState(!menuCache);
  useEffect(() => {
    if (!open || menuCache) return;
    let alive = true;
    setLoading(true);
    loadMenu().then((rows) => {
      if (!alive) return;
      setMenu(rows);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [open]);
  return { menu, loading };
}

// ---------------------------------------------------------------------
// ✏️ Items: − / + / remove / add from menu
// ---------------------------------------------------------------------
export function BillItemsEditor({
  items,
  onChange,
  lang,
  disabled = false,
  originalItems,
  compact = false,
}: {
  items: EditItem[];
  onChange: (items: EditItem[]) => void;
  lang: Lang;
  disabled?: boolean;
  originalItems?: EditItem[]; // to show "changed" marks and "Undo changes"
  compact?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const { menu, loading } = useMenu(adding);

  useEffect(() => {
    if (adding) window.setTimeout(() => searchRef.current?.focus(), 40);
    else setQuery('');
  }, [adding]);

  const origQty = useMemo(() => {
    const m = new Map<string, number>();
    (originalItems || []).forEach((i) => m.set(i.itemName.toLowerCase(), (m.get(i.itemName.toLowerCase()) || 0) + i.quantity));
    return m;
  }, [originalItems]);

  const changed =
    !!originalItems &&
    (originalItems.length !== items.length ||
      originalItems.some((o, i) => o.itemName !== items[i]?.itemName || o.quantity !== items[i]?.quantity));

  const setQty = (idx: number, qty: number) => {
    if (!Number.isFinite(qty)) return;
    const q = Math.min(Math.max(Math.floor(qty), 1), 9999);
    onChange(items.map((it, i) => (i === idx ? withTotal({ ...it, quantity: q }) : it)));
  };
  const remove = (idx: number) => onChange(items.filter((_, i) => i !== idx));
  const add = (m: MenuRow) => {
    const at = items.findIndex((i) => i.itemName.toLowerCase() === m.itemName.toLowerCase());
    if (at >= 0) setQty(at, items[at].quantity + 1);
    else onChange([...items, withTotal({ itemName: m.itemName, description: m.description || '', quantity: 1, rate: m.price, total: m.price })]);
  };

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = menu.filter((m) => m.available);
    return (q ? list.filter((m) => m.itemName.toLowerCase().includes(q) || m.category.toLowerCase().includes(q)) : list).slice(0, 60);
  }, [menu, query]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorStyles />
      <ul className={`${compact ? 'min-h-0' : 'min-h-[150px]'} flex-1 divide-y divide-slate-100 overflow-auto`} aria-label={t(lang, 'Bill items', 'बिलका परिकार')}>
        {items.length === 0 && (
          <li className="flex flex-col items-center gap-2 px-5 py-10 text-center">
            <UtensilsCrossed className="h-7 w-7 text-slate-300" />
            <p className="text-sm font-bold text-slate-700">{t(lang, 'No items on this bill', 'बिलमा कुनै परिकार छैन')}</p>
            <p className="text-xs text-slate-400">
              {t(lang, 'Add an item, or cancel the bill.', 'परिकार थप्नुहोस्, वा बिल रद्द गर्नुहोस्।')}
            </p>
          </li>
        )}
        {items.map((item, idx) => {
          const before = origQty.get(item.itemName.toLowerCase());
          const isNew = !!originalItems && before === undefined;
          const qtyChanged = !!originalItems && before !== undefined && before !== item.quantity;
          return (
            <li key={`${item.itemName}-${idx}`} className={`flex flex-wrap items-center gap-x-3 gap-y-2 ${compact ? 'px-3 py-2.5' : 'px-4 py-3 sm:px-5'} transition-colors hover:bg-purple-50/40`}>
              <div className="min-w-[10rem] flex-1">
                <div className="flex items-center gap-1.5">
                  <ItemLabel name={item.itemName} desc={item.description} />
                  {isNew && <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-emerald-700 ring-1 ring-inset ring-emerald-200">{t(lang, 'New', 'नयाँ')}</span>}
                  {qtyChanged && <span className="shrink-0 rounded-md bg-amber-50 px-1.5 py-0.5 text-[9px] font-extrabold uppercase text-amber-700 ring-1 ring-inset ring-amber-200">{t(lang, `was ${before}`, `पहिले ${before}`)}</span>}
                </div>
                <p className="mt-0.5 font-mono text-[11px] text-slate-400">NPR {money(item.rate)} × {item.quantity}</p>
              </div>

              {/* on a phone the buttons go under the name */}
              <div className="ml-auto flex shrink-0 items-center gap-3">
              <div className="flex shrink-0 items-center rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm">
                <button
                  type="button"
                  onClick={() => (item.quantity <= 1 ? remove(idx) : setQty(idx, item.quantity - 1))}
                  disabled={disabled}
                  aria-label={t(lang, `One less ${item.itemName}`, `${item.itemName} एक घटाउनुहोस्`)}
                  className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 ${FOCUS}`}
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={9999}
                  value={item.quantity}
                  disabled={disabled}
                  onChange={(e) => setQty(idx, Number(e.target.value) || 1)}
                  aria-label={t(lang, `Quantity of ${item.itemName}`, `${item.itemName} को मात्रा`)}
                  className="be-no-spin w-11 bg-transparent text-center font-mono text-sm font-bold text-slate-900 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setQty(idx, item.quantity + 1)}
                  disabled={disabled}
                  aria-label={t(lang, `One more ${item.itemName}`, `${item.itemName} एक थप्नुहोस्`)}
                  className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition hover:bg-purple-50 hover:text-purple-700 disabled:opacity-40 ${FOCUS}`}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              <span className="w-20 shrink-0 text-right font-mono text-sm font-bold text-slate-900">{money(item.rate * item.quantity)}</span>

              <button
                type="button"
                onClick={() => remove(idx)}
                disabled={disabled}
                aria-label={t(lang, `Remove ${item.itemName}`, `${item.itemName} हटाउनुहोस्`)}
                title={t(lang, 'Remove item', 'हटाउनुहोस्')}
                className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-300 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 ${FOCUS}`}
              >
                <Trash2 className="h-4 w-4" />
              </button>
              </div>
            </li>
          );
        })}
      </ul>

      {/* Add item from the menu */}
      <div className="shrink-0 border-t border-slate-100 bg-white p-3">
        {!adding ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAdding(true)}
              disabled={disabled}
              className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-purple-200 bg-purple-50/40 px-3 py-2.5 text-sm font-bold text-purple-700 transition hover:border-purple-400 hover:bg-purple-50 disabled:opacity-50 ${FOCUS}`}
            >
              <Plus className="h-4 w-4" /> {t(lang, 'Add item', 'परिकार थप्नुहोस्')}
            </button>
            {changed && originalItems && (
              <button
                type="button"
                onClick={() => onChange(originalItems.map((i) => ({ ...i })))}
                disabled={disabled}
                className={`flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:opacity-50 ${FOCUS}`}
              >
                <RotateCcw className="h-3.5 w-3.5" /> {t(lang, 'Undo changes', 'परिवर्तन फिर्ता')}
              </button>
            )}
          </div>
        ) : (
          <div className="be-pop space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchRef}
                data-esc-local
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setAdding(false);
                  }
                  if (e.key === 'Enter' && results[0]) add(results[0]);
                }}
                placeholder={t(lang, 'Search the menu…', 'मेनु खोज्नुहोस्…')}
                aria-label={t(lang, 'Search the menu', 'मेनु खोज्नुहोस्')}
                className="w-full rounded-xl border border-purple-300 bg-white py-2.5 pl-9 pr-10 text-sm text-slate-900 outline-none ring-4 ring-purple-500/10 placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={() => setAdding(false)}
                aria-label={t(lang, 'Close menu search', 'बन्द गर्नुहोस्')}
                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 bg-white">
              {loading ? (
                <p className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" /> {t(lang, 'Loading menu…', 'मेनु लोड हुँदै…')}
                </p>
              ) : results.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-400">{t(lang, 'No menu item found.', 'मेनुमा भेटिएन।')}</p>
              ) : (
                results.map((m) => {
                  const inBill = items.find((i) => i.itemName.toLowerCase() === m.itemName.toLowerCase());
                  return (
                    <button
                      key={m.itemName}
                      type="button"
                      onClick={() => add(m)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 border-b border-slate-50 px-3 py-2.5 text-left text-sm last:border-0 hover:bg-purple-50"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-slate-800">{m.itemName}</span>
                        <span className="block text-[10px] uppercase tracking-wider text-slate-400">{m.category}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {inBill && <span className="rounded-md bg-purple-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-purple-700">×{inBill.quantity}</span>}
                        <span className="font-mono text-xs font-bold text-slate-700">NPR {money(m.price)}</span>
                        <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-purple-600 text-white"><Plus className="h-3.5 w-3.5" /></span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              {t(lang, 'Items added here are not sent to the kitchen. To cook something new, use Create Order.', 'यहाँ थपिएको परिकार किचनमा जाँदैन। नयाँ पकाउन अर्डर बनाउनुहोस्।')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// ❌ Cancel a bill (with reason)
// ---------------------------------------------------------------------
const QUICK_REASONS_EN = ['Customer left', 'Wrong order', 'Customer cancelled', 'Duplicate bill', 'Food problem'];

export function CancelBillDialog({
  open,
  lang,
  title,
  amount,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  lang: Lang;
  title: string;
  amount: number;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!open) return;
    setReason('');
    window.setTimeout(() => ref.current?.focus(), 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;
  const ok = reason.trim().length >= 3;

  return (
    <Portal>
      <EditorStyles />
      <div className="be-fade fixed inset-0 z-[160] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
        <div role="alertdialog" aria-modal="true" aria-labelledby="cancel-bill-title" className="be-pop w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
          <div className="flex items-start gap-3 border-b border-rose-100 bg-gradient-to-br from-rose-50 to-white px-6 py-5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-600 text-white shadow-md shadow-rose-500/30">
              <Ban className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id="cancel-bill-title" className="text-base font-extrabold text-slate-900">{t(lang, 'Cancel this bill?', 'यो बिल रद्द गर्ने?')}</h2>
              <p className="truncate text-sm text-slate-500">
                {title} · <span className="font-mono font-bold text-slate-700">NPR {money(amount)}</span>
              </p>
            </div>
          </div>

          <div className="space-y-4 px-6 py-5">
            <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 ring-1 ring-inset ring-slate-200">
              {t(
                lang,
                'The bill is not deleted. It is marked CANCELLED with a credit note number and stays in Billing & VAT Audit. It is not counted in sales.',
                'बिल मेटिँदैन। क्रेडिट नोट नम्बरसहित "रद्द" भनेर बिलिङ र भ्याट अडिटमा रहन्छ। बिक्रीमा गनिँदैन।'
              )}
            </p>
            <div className="space-y-2">
              <label htmlFor="cancel-reason" className="text-xs font-bold text-slate-700">
                {t(lang, 'Reason', 'कारण')} <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="cancel-reason"
                ref={ref}
                rows={2}
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t(lang, 'Why is this bill cancelled?', 'किन रद्द गर्दै हुनुहुन्छ?')}
                className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-rose-400 focus:bg-white focus:ring-4 focus:ring-rose-400/15"
              />
              <div className="flex flex-wrap gap-1.5">
                {QUICK_REASONS_EN.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReason(r)}
                    className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${reason === r ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-700'}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
            {error && (
              <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
              </p>
            )}
          </div>

          <div className="flex gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-4">
            <button type="button" onClick={onClose} disabled={busy} className={`flex-1 cursor-pointer rounded-xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 ${FOCUS}`}>
              {t(lang, 'Keep bill', 'बिल राख्नुहोस्')}
            </button>
            <button
              type="button"
              onClick={() => ok && onConfirm(reason.trim())}
              disabled={!ok || busy}
              className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-rose-600 py-3 text-sm font-bold text-white shadow-md shadow-rose-500/25 transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none ${FOCUS}`}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              {t(lang, 'Cancel bill', 'बिल रद्द गर्नुहोस्')}
            </button>
          </div>
        </div>
      </div>
    </Portal>
  );
}

// ---------------------------------------------------------------------
// 🛵 Rider picker (riders from the Delivery page)
// ---------------------------------------------------------------------
const STATUS_TONE: Record<string, string> = {
  Available: 'bg-emerald-500',
  Busy: 'bg-amber-500',
  Offline: 'bg-slate-300',
};

export function useRiders() {
  const [riders, setRiders] = useState<Rider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE}/api/delivery/riders`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success === false) throw new Error(json?.message || 'Could not load riders.');
      setRiders(
        ((json.data || []) as any[])
          .filter((r) => r && r._id && r.isActive !== false)
          .map((r) => ({
            _id: String(r._id),
            name: String(r.name || ''),
            phone: String(r.phone || ''),
            status: String(r.status || 'Offline'),
            isActive: r.isActive !== false,
            vehicleType: r.vehicleType || '',
            vehicleNumber: r.vehicleNumber || '',
            activeOrders: Number(r.activeOrders) || 0,
          }))
      );
    } catch (e: any) {
      setError(e?.message || 'Could not load riders.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);
  return { riders, loading, error, reload: load };
}

export function RiderPicker({
  value,
  fallbackName,
  onChange,
  lang,
  disabled = false,
}: {
  value: string; // riderId ('' = none)
  fallbackName?: string; // rider name saved on the bill (if the rider was removed from the Delivery page)
  onChange: (rider: Rider | null) => void;
  lang: Lang;
  disabled?: boolean;
}) {
  const { riders, loading, error, reload } = useRiders();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = riders.find((r) => r._id === value) || null;

  // The list opens inside the page (not floating), so make sure it is in view
  useEffect(() => {
    if (open) window.setTimeout(() => listRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const order = { Available: 0, Busy: 1, Offline: 2 } as Record<string, number>;
    return riders
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.phone.includes(q) || (r.vehicleNumber || '').toLowerCase().includes(q))
      .sort((a, b) => (order[a.status || 'Offline'] ?? 3) - (order[b.status || 'Offline'] ?? 3) || a.name.localeCompare(b.name));
  }, [riders, query]);

  const shownName = selected?.name || (value ? fallbackName : '') || '';

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => !disabled && setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full cursor-pointer items-center gap-3 rounded-xl border bg-white px-3 py-2.5 text-left transition disabled:opacity-60 ${open ? 'border-sky-400 ring-4 ring-sky-400/20' : 'border-slate-200 hover:border-sky-300'} ${FOCUS}`}
      >
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${shownName ? 'bg-sky-500 text-white' : 'bg-slate-100 text-slate-400'}`}>
          <Bike className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          {shownName ? (
            <>
              <span className="block truncate text-sm font-bold text-slate-900">{shownName}</span>
              <span className="flex items-center gap-1.5 truncate text-[11px] text-slate-500">
                {selected?.status && <span className={`h-1.5 w-1.5 rounded-full ${STATUS_TONE[selected.status] || 'bg-slate-300'}`} />}
                {selected ? `${selected.status} · ${selected.phone}` : t(lang, 'Saved on bill', 'बिलमा सेभ')}
              </span>
            </>
          ) : (
            <>
              <span className="block text-sm font-semibold text-slate-500">{t(lang, 'Choose a rider', 'राइडर छान्नुहोस्')}</span>
              <span className="block text-[11px] text-slate-400">{t(lang, 'From the Delivery page', 'डेलिभरी पेजबाट')}</span>
            </>
          )}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div ref={listRef} className="be-pop relative z-10 mt-1.5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
          <EditorStyles />
          <div className="relative border-b border-slate-100 p-2">
            <Search className="pointer-events-none absolute left-5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              autoFocus
              data-esc-local
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setOpen(false);
                }
              }}
              placeholder={t(lang, 'Search name, phone or bike no.', 'नाम, फोन वा गाडी नम्बर')}
              aria-label={t(lang, 'Search riders', 'राइडर खोज्नुहोस्')}
              className="w-full rounded-xl bg-slate-50 py-2 pl-9 pr-3 text-sm outline-none focus:bg-white focus:ring-2 focus:ring-sky-400/30"
            />
          </div>
          <div role="listbox" className="max-h-64 overflow-y-auto">
            {loading ? (
              <p className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> {t(lang, 'Loading riders…', 'राइडर लोड हुँदै…')}</p>
            ) : error ? (
              <div className="space-y-2 px-4 py-5 text-center">
                <p className="text-xs font-semibold text-rose-600">{error}</p>
                <button type="button" onClick={reload} className="cursor-pointer rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200">{t(lang, 'Try again', 'फेरि प्रयास')}</button>
              </div>
            ) : list.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-400">
                {riders.length ? t(lang, 'No rider matches.', 'कुनै राइडर भेटिएन।') : t(lang, 'No riders yet. Add riders in Delivery → Riders.', 'राइडर छैन। डेलिभरी → राइडरमा थप्नुहोस्।')}
              </p>
            ) : (
              list.map((r) => (
                <button
                  key={r._id}
                  type="button"
                  role="option"
                  aria-selected={r._id === value}
                  onClick={() => {
                    onChange(r);
                    setOpen(false);
                    setQuery('');
                  }}
                  className={`flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left transition hover:bg-sky-50 ${r._id === value ? 'bg-sky-50' : ''}`}
                >
                  <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-sky-400 to-indigo-500 text-xs font-extrabold text-white">
                    {r.name.slice(0, 1).toUpperCase()}
                    <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${STATUS_TONE[r.status || 'Offline'] || 'bg-slate-300'}`} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-slate-900">{r.name}</span>
                    <span className="flex items-center gap-1 truncate text-[11px] text-slate-500">
                      <Phone className="h-3 w-3" /> {r.phone}
                      {r.vehicleNumber ? ` · ${r.vehicleNumber}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <span className="text-[10px] font-bold text-slate-500">{r.status}</span>
                    {(r.activeOrders || 0) > 0 && <span className="rounded-md bg-amber-50 px-1.5 text-[10px] font-bold text-amber-700">{r.activeOrders} {t(lang, 'on road', 'बाटोमा')}</span>}
                  </span>
                  {r._id === value && <Check className="h-4 w-4 shrink-0 text-sky-600" />}
                </button>
              ))
            )}
          </div>
          {value && (
            <button
              type="button"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 border-t border-slate-100 py-2.5 text-xs font-bold text-slate-500 hover:bg-slate-50 hover:text-rose-600"
            >
              <X className="h-3.5 w-3.5" /> {t(lang, 'No rider', 'राइडर हटाउनुहोस्')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}