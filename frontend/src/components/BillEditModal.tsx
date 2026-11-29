import React, { useEffect, useMemo, useState } from 'react';
import { X, Loader2, AlertTriangle, Ban, Bike, ChevronDown, PencilLine, Save, Receipt, Percent, Truck, History } from 'lucide-react';
import { BillItemsEditor, CancelBillDialog, RiderPicker, Portal, EditorStyles, withTotal, type EditItem } from './BillEditor';

// =====================================================================
// ✏️ CHANGE A PENDING / DELIVERY BILL (before it is paid)
//   items (− / + / remove / add) · discount · delivery charge · rider · cancel
// The SERVER checks prices and works out the final totals. The totals here are the
// same maths, only to show the new amount while typing.
// =====================================================================

const API_BASE = (import.meta.env.VITE_API_URL || 'https://rms-elhj.onrender.com').trim().replace(/\/+$/, '');

type Lang = 'en' | 'ne';
const t = (lang: Lang, en: string, ne: string) => (lang === 'en' ? en : ne);
const money = (n: number) => (Number.isFinite(n) ? n : 0).toFixed(2);
const FOCUS = 'outline-none focus-visible:ring-4 focus-visible:ring-purple-500/25';

/** Same maths as the server (discount → taxable → VAT → + delivery charge). */
export function computeBillTotals(
  items: EditItem[],
  opts: { discountMode: 'percent' | 'flat'; discountPercent: number; discount: number; vatRate: number; deliveryCharge: number }
) {
  const subtotal = items.reduce((s, i) => s + i.rate * i.quantity, 0);
  const pct = Math.min(Math.max(opts.discountPercent || 0, 0), 100);
  const discount = opts.discountMode === 'percent' ? (subtotal * pct) / 100 : Math.min(Math.max(opts.discount || 0, 0), subtotal);
  const vatRate = Math.min(Math.max(opts.vatRate || 0, 0), 100);
  const taxableAmount = Math.max(subtotal - discount, 0);
  const vatCollected = vatRate > 0 ? (taxableAmount * vatRate) / 100 : 0;
  const deliveryCharge = Math.min(Math.max(opts.deliveryCharge || 0, 0), 100000);
  return {
    subtotal,
    discount,
    discountPercent: subtotal > 0 ? (discount / subtotal) * 100 : 0,
    taxableAmount,
    vatCollected,
    vatRate,
    deliveryCharge,
    grandTotal: taxableAmount + vatCollected + deliveryCharge,
  };
}

export interface EditableBill {
  _id: string;
  invoiceNo: string;
  billTo: string;
  paymentMethod: string;
  items: EditItem[];
  subtotal: number;
  discount?: number;
  discountPercent?: number;
  vatRate?: number;
  taxableAmount?: number;
  vatCollected?: number;
  deliveryCharge?: number;
  grandTotal: number;
  riderId?: string;
  riderName?: string;
  edits?: { at: string; by: string; note: string; before?: any; after?: any }[];
}

export default function BillEditModal({
  bill,
  lang,
  onClose,
  onSaved,
  onCancelled,
}: {
  bill: EditableBill;
  lang: Lang;
  onClose: () => void;
  onSaved: (updated: any) => void;
  onCancelled: (cancelled: any) => void;
}) {
  const original = useMemo(() => (bill.items || []).map((i) => withTotal({ ...i, quantity: Number(i.quantity) || 1, rate: Number(i.rate) || 0 })), [bill]);
  const vatRate = Number(bill.vatRate) || (Number(bill.taxableAmount) > 0 ? ((Number(bill.vatCollected) || 0) / Number(bill.taxableAmount)) * 100 : 0);
  const isDelivery = bill.paymentMethod === 'Delivery';

  const [items, setItems] = useState<EditItem[]>(original);
  const [discountMode, setDiscountMode] = useState<'percent' | 'flat'>('flat');
  const [discountPercent, setDiscountPercent] = useState<number>(Number(bill.discountPercent) || 0);
  const [discount, setDiscount] = useState<number>(Number(bill.discount) || 0);
  const [deliveryCharge, setDeliveryCharge] = useState<number>(Number(bill.deliveryCharge) || 0);
  const [riderId, setRiderId] = useState<string>(bill.riderId || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const totals = computeBillTotals(items, { discountMode, discountPercent, discount, vatRate, deliveryCharge });
  const changed =
    JSON.stringify(items.map((i) => [i.itemName, i.quantity])) !== JSON.stringify(original.map((i) => [i.itemName, i.quantity])) ||
    Math.abs(totals.discount - (Number(bill.discount) || 0)) > 0.004 ||
    Math.abs(totals.deliveryCharge - (Number(bill.deliveryCharge) || 0)) > 0.004 ||
    riderId !== (bill.riderId || '');
  const diff = totals.grandTotal - (Number(bill.grandTotal) || 0);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-esc-local]')) return; // Escape in a search box closes only that box
      if (e.key === 'Escape' && !saving && !cancelOpen) {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey, true);
    };
  }, [saving, cancelOpen, onClose]);

  const save = async () => {
    if (!changed || items.length === 0 || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE}/api/bills/${bill._id}/items`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: items.map((i) => ({ itemName: i.itemName, description: i.description || '', quantity: i.quantity, rate: i.rate })),
          discountMode,
          discountPercent: Number(discountPercent) || 0,
          discount: discountMode === 'flat' ? Number(discount) || 0 : totals.discount,
          deliveryCharge: totals.deliveryCharge,
          ...(isDelivery || bill.riderId || riderId ? { riderId } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success === false) throw new Error(json?.message || 'Could not save the bill.');
      onSaved(json.data);
    } catch (e: any) {
      setError(navigator.onLine === false ? t(lang, 'Changing a bill needs internet.', 'बिल परिवर्तन गर्न इन्टरनेट चाहिन्छ।') : e?.message || 'Could not save the bill.');
    } finally {
      setSaving(false);
    }
  };

  const cancelBill = async (reason: string) => {
    setCancelBusy(true);
    setCancelError('');
    try {
      const res = await fetch(`${API_BASE}/api/bills/${bill._id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success === false) throw new Error(json?.message || 'Could not cancel the bill.');
      setCancelOpen(false);
      onCancelled(json.data);
    } catch (e: any) {
      setCancelError(navigator.onLine === false ? t(lang, 'Cancelling a bill needs internet.', 'बिल रद्द गर्न इन्टरनेट चाहिन्छ।') : e?.message || 'Could not cancel the bill.');
    } finally {
      setCancelBusy(false);
    }
  };

  const numInput =
    'be-no-spin w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-sm text-slate-900 outline-none transition focus:border-purple-500 focus:bg-white focus:ring-4 focus:ring-purple-500/15';

  return (
    <Portal>
      <EditorStyles />
      <div className="be-fade fixed inset-0 z-[130] flex items-end justify-center bg-slate-900/60 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
        <div role="dialog" aria-modal="true" aria-labelledby="edit-bill-title" className="be-pop flex max-h-[96dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
          {/* Header */}
          <header className="flex shrink-0 items-center gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-white shadow-md ${isDelivery ? 'bg-gradient-to-br from-sky-500 to-indigo-600 shadow-sky-500/25' : 'bg-gradient-to-br from-purple-500 to-violet-600 shadow-purple-500/25'}`}>
              <PencilLine className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-purple-500">
                {isDelivery ? t(lang, 'Change delivery bill', 'डेलिभरी बिल परिवर्तन') : t(lang, 'Change pending bill', 'बाँकी बिल परिवर्तन')}
              </p>
              <h2 id="edit-bill-title" className="truncate text-lg font-black tracking-tight text-slate-900">{bill.billTo}</h2>
              <p className="font-mono text-[11px] text-slate-400">#{bill.invoiceNo}</p>
            </div>
            <button type="button" onClick={onClose} disabled={saving} aria-label={t(lang, 'Close', 'बन्द गर्नुहोस्')} className={`cursor-pointer rounded-xl p-2.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-900 ${FOCUS}`}>
              <X className="h-5 w-5" />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:overflow-hidden">
            {/* Items */}
            <section className="flex min-h-[300px] flex-col border-b border-slate-100 lg:min-h-0 lg:border-b-0 lg:border-r" aria-labelledby="edit-items-title">
              <div className="flex shrink-0 items-center justify-between px-4 py-3 sm:px-5">
                <h3 id="edit-items-title" className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <Receipt className="h-4 w-4 text-purple-600" /> {t(lang, 'Items', 'परिकारहरू')}
                </h3>
                <span className="rounded-full bg-purple-50 px-2.5 py-0.5 font-mono text-xs font-bold text-purple-700">
                  {items.reduce((s, i) => s + i.quantity, 0)} {t(lang, 'qty', 'मात्रा')}
                </span>
              </div>
              <BillItemsEditor items={items} onChange={setItems} lang={lang} disabled={saving} originalItems={original} />
            </section>

            {/* Discount · delivery · rider · totals */}
            <aside className="flex flex-col lg:min-h-0">
              <div className="space-y-5 p-4 sm:p-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-slate-700"><Percent className="h-3.5 w-3.5 text-purple-600" /> {t(lang, 'Discount', 'छुट')}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="relative">
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={100}
                        value={totals.discountPercent === 0 ? '' : Number(totals.discountPercent.toFixed(2))}
                        onChange={(e) => {
                          setDiscountMode('percent');
                          setDiscountPercent(Math.min(Math.max(Number(e.target.value) || 0, 0), 100));
                        }}
                        placeholder="0"
                        aria-label={t(lang, 'Discount percent', 'छुट प्रतिशत')}
                        className={`${numInput} pr-8`}
                      />
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">%</span>
                    </div>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">NPR</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        value={totals.discount === 0 ? '' : Number(totals.discount.toFixed(2))}
                        onChange={(e) => {
                          setDiscountMode('flat');
                          setDiscount(Math.max(Number(e.target.value) || 0, 0));
                        }}
                        placeholder="0.00"
                        aria-label={t(lang, 'Discount amount', 'छुट रकम')}
                        className={`${numInput} pl-11`}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[0, 5, 10, 15, 20].map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          setDiscountMode('percent');
                          setDiscountPercent(p);
                        }}
                        className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-bold transition ${Math.abs(totals.discountPercent - p) < 0.01 ? 'bg-purple-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-purple-50 hover:text-purple-700'}`}
                      >
                        {p === 0 ? t(lang, 'None', 'छैन') : `${p}%`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label htmlFor="edit-delivery-charge" className="flex items-center gap-1.5 text-xs font-bold text-slate-700"><Truck className="h-3.5 w-3.5 text-sky-600" /> {t(lang, 'Delivery charge', 'डेलिभरी शुल्क')}</label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">NPR</span>
                    <input
                      id="edit-delivery-charge"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      value={deliveryCharge === 0 ? '' : deliveryCharge}
                      onChange={(e) => setDeliveryCharge(Math.min(Math.max(Number(e.target.value) || 0, 0), 100000))}
                      placeholder="0.00"
                      className={`${numInput} pl-11`}
                    />
                  </div>
                </div>

                {(isDelivery || bill.riderId) && (
                  <div className="space-y-2">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-slate-700"><Bike className="h-3.5 w-3.5 text-sky-600" /> {t(lang, 'Delivery rider', 'डेलिभरी राइडर')}</p>
                    <RiderPicker value={riderId} fallbackName={bill.riderName} onChange={(r) => setRiderId(r?._id || '')} lang={lang} disabled={saving} />
                  </div>
                )}

                {(bill.edits || []).length > 0 && (
                  <div className="rounded-xl border border-slate-200">
                    <button type="button" onClick={() => setShowHistory((s) => !s)} className="flex w-full cursor-pointer items-center justify-between px-3 py-2.5 text-xs font-bold text-slate-600">
                      <span className="flex items-center gap-1.5"><History className="h-3.5 w-3.5" /> {t(lang, `Changed ${bill.edits!.length} time(s)`, `${bill.edits!.length} पटक परिवर्तन`)}</span>
                      <ChevronDown className={`h-3.5 w-3.5 transition ${showHistory ? 'rotate-180' : ''}`} />
                    </button>
                    {showHistory && (
                      <ul className="max-h-40 space-y-2 overflow-y-auto border-t border-slate-100 px-3 py-2.5">
                        {[...(bill.edits || [])].reverse().map((e, i) => (
                          <li key={i} className="text-[11px] leading-snug text-slate-600">
                            <span className="font-bold text-slate-800">{new Date(e.at).toLocaleString()}</span> · {e.by}
                            <br />
                            {e.note}
                            {e.before && e.after && (
                              <span className="block font-mono text-slate-400">NPR {money(e.before.grandTotal)} → {money(e.after.grandTotal)}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* Totals + actions */}
              <div className="shrink-0 space-y-3 border-t border-slate-100 bg-gradient-to-b from-white to-slate-50 p-4 sm:p-5">
                <dl className="space-y-1 text-sm">
                  <div className="flex justify-between text-slate-500"><dt>{t(lang, 'Subtotal', 'उप-जम्मा')}</dt><dd className="font-mono">NPR {money(totals.subtotal)}</dd></div>
                  {totals.discount > 0 && <div className="flex justify-between text-rose-600"><dt>{t(lang, 'Discount', 'छुट')}</dt><dd className="font-mono">-NPR {money(totals.discount)}</dd></div>}
                  {totals.vatCollected > 0 && <div className="flex justify-between text-slate-500"><dt>VAT ({Number(vatRate.toFixed(2))}%)</dt><dd className="font-mono">NPR {money(totals.vatCollected)}</dd></div>}
                  {totals.deliveryCharge > 0 && <div className="flex justify-between text-sky-700"><dt>{t(lang, 'Delivery charge', 'डेलिभरी शुल्क')}</dt><dd className="font-mono">NPR {money(totals.deliveryCharge)}</dd></div>}
                </dl>
                <div className="flex items-baseline justify-between border-t border-dashed border-slate-200 pt-2.5">
                  <span className="text-sm font-extrabold text-slate-900">{t(lang, 'New total', 'नयाँ जम्मा')}</span>
                  <span className="text-right">
                    <span className="block font-mono text-2xl font-extrabold tabular-nums text-purple-700">NPR {money(totals.grandTotal)}</span>
                    {changed && Math.abs(diff) >= 0.005 && (
                      <span className={`block font-mono text-[11px] font-bold ${diff > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {t(lang, 'was', 'पहिले')} {money(Number(bill.grandTotal) || 0)} ({diff > 0 ? '+' : ''}{money(diff)})
                      </span>
                    )}
                  </span>
                </div>
                {error && (
                  <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
                  </p>
                )}
                {items.length === 0 && (
                  <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                    {t(lang, 'A bill needs at least one item. To remove everything, cancel the bill.', 'बिलमा कम्तीमा एक परिकार चाहिन्छ। सबै हटाउन बिल रद्द गर्नुहोस्।')}
                  </p>
                )}
                <button
                  type="button"
                  onClick={save}
                  disabled={!changed || items.length === 0 || saving}
                  className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-purple-600 via-violet-600 to-indigo-600 py-3.5 text-sm font-bold text-white shadow-lg shadow-purple-500/25 transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:translate-y-0 disabled:bg-none disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none ${FOCUS}`}
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {changed ? t(lang, 'Save changes', 'परिवर्तन सेभ गर्नुहोस्') : t(lang, 'No changes yet', 'कुनै परिवर्तन छैन')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCancelError('');
                    setCancelOpen(true);
                  }}
                  disabled={saving}
                  className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-rose-200 bg-white py-3 text-sm font-bold text-rose-600 transition hover:bg-rose-50 disabled:opacity-50 ${FOCUS}`}
                >
                  <Ban className="h-4 w-4" /> {t(lang, 'Cancel this bill', 'यो बिल रद्द गर्नुहोस्')}
                </button>
              </div>
            </aside>
          </div>
        </div>
      </div>

      <CancelBillDialog
        open={cancelOpen}
        lang={lang}
        title={`${bill.billTo} · #${bill.invoiceNo}`}
        amount={Number(bill.grandTotal) || 0}
        busy={cancelBusy}
        error={cancelError}
        onClose={() => setCancelOpen(false)}
        onConfirm={cancelBill}
      />
    </Portal>
  );
}