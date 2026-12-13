import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLiveRefresh, quietReload } from '../utils/liveSync'; // 🔄 live updates (no F5)
import { useScrollEnd, LoadMoreSpot } from '../utils/infiniteScroll'; // ⚡ load 20 at a time
import { createPortal } from 'react-dom';
import {
  FileText,
  Search,
  Activity,
  Loader2,
  PackageX,
  Database,
  Receipt,
  X,
  Printer,
  RefreshCcw,
  TrendingUp,
  ShieldCheck,
  Wallet,
  Sparkles,
  CheckCircle2,
  Ban,
  Bike,
  History,
  PencilLine
} from 'lucide-react';
import { CancelBillDialog } from './BillEditor'; // ❌ cancel with a reason
import { Sale, Customer } from '../types';
import { TRANSLATIONS } from '../translations';
import { printReceipt } from '../utils/printReceipt';
import { toBS } from '../utils/nepaliDate';
import ItemLabel, { useMenuDescriptions, pickDescription } from './ItemLabel'; // 📝 name + description

const API_BASE = (import.meta.env.VITE_API_URL || (import.meta.env.VITE_API_URL || 'https://rms-elhj.onrender.com').trim().replace(/\/+$/, '')).trim().replace(/\/+$/, '');
const BILLS_URL = `${API_BASE}/api/bills`;

const getLoggedInRESTAURANTId = (): string => {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return (parsed?.id || parsed?._id) ? String(parsed.id || parsed._id) : '';
  } catch {
    return '';
  }
};

interface BillingManagerProps {
  Customers: Customer[];
  lang: 'en' | 'ne';
  currentUserRole: 'Viewer' | 'restoacist' | 'Owner';
  onBillingUpdated: () => void;
  onViewInvoice: (sale: Sale) => void;
}

interface RawBillItem {
  itemName: string;
  description?: string; // 📝
  quantity: number;
  rate: number;
  total: number;
}

interface RawBill {
  id: string;
  _id: string;
  restaurantName: string;
  location: string;
  panOrVat: string;
  invoiceNo: string;
  billTo: string;
  tableNumber: string;
  paymentMethod: string;
  cashPaidMoney?: number;
  eSewaPaidMoney?: number;
  khaltiPaidMoney?: number;
fonepayPaidMoney?: number;
  date: string;
  paidAt?: string | null; // 💰 when the money came in (empty = not paid yet)
  items: RawBillItem[];
  subtotal: number;
  discount: number;
  discountPercent?: number;
  taxableAmount: number;
  vatCollected: number;
  vatRate?: number;
  grandTotal: number;
  restaurantId: string;
  createdAt?: string;
  // 🧾 credit note (cancelled bill)
  status?: 'Active' | 'Cancelled';
  creditNoteNo?: string;
  cancelReason?: string;
  cancelledBy?: string;
  cancelledDateBS?: string;
  cancelStage?: string; // where it was cancelled: Create Bill / Pending / Delivery / Paid
  // 🛵 rider · ✏️ changes made before it was paid
  riderName?: string;
  riderPhone?: string;
  edits?: { at: string; by: string; note: string; before?: any; after?: any }[];
}

const UNPAID_METHODS = ['Pending', 'Delivery', 'Due'];

function money(n: number): string {
  return (Number.isFinite(n) ? n : 0).toFixed(2);
}

function getPaidBreakdown(bill: RawBill): { label: string; amount: number }[] {
  return [
    { label: 'Cash', amount: bill.cashPaidMoney ?? 0 },
    { label: 'eSewa', amount: bill.eSewaPaidMoney ?? 0 },
    { label: 'Khalti', amount: bill.khaltiPaidMoney ?? 0 },
    { label: 'Fonepay', amount: bill.fonepayPaidMoney ?? 0 },
  ].filter((p) => p.amount > 0);
}

// ==========================================
// PORTAL — renders children straight into document.body so a
// position:fixed modal always centers on the real viewport and
// can never be trapped by an ancestor's transform/overflow/filter.
// ==========================================
const ModalPortal: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
};

// ==========================================
// PRINT STYLES — only #printable-bill is visible when printing,
// forced to 80mm thermal-paper width with bold black text.
// ==========================================


// ==========================================
// LIGHT CLEAN THERMAL INVOICE MODAL
// ==========================================

function InvoiceModal({
  bill,
  lang,
  onClose,
  onCancelled,
}: {
  bill: RawBill;
  lang: 'en' | 'ne';
  onClose: () => void;
  onCancelled: () => void;
}) {
  // 🧾 Cancel a bill with a credit note (Manager only - the server checks this too)
  const isCancelled = bill.status === 'Cancelled';
  // Manager: any bill · Cashier: only bills that are not paid yet (the server checks this too)
  const staffRole = localStorage.getItem('staffRole') || '';
  const isManager = staffRole === 'Manager' || (staffRole === 'Cashier' && UNPAID_METHODS.includes(bill.paymentMethod));
  const [cancelling, setCancelling] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [showEdits, setShowEdits] = useState(false);

  const cancelBill = async (reason: string) => {
    setCancelling(true);
    setCancelError('');
    try {
      const res = await fetch(`${BILLS_URL}/${bill._id || bill.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.message || 'Could not cancel the bill.');
      setCancelOpen(false);
      onCancelled();
    } catch (err: any) {
      setCancelError(err.message || 'Could not cancel the bill.');
    } finally {
      setCancelling(false);
    }
  };
  const billItems: RawBillItem[] = bill?.items ?? [];
  const menuDesc = useMenuDescriptions(); // 📝 description for old bills
  const vatRate = bill?.vatRate ?? (bill?.taxableAmount > 0 ? (bill.vatCollected / bill.taxableAmount) * 100 : 0);
  const hasVat = (bill?.vatCollected ?? 0) > 0;
  const discountPercent = bill?.discountPercent ?? (bill?.subtotal > 0 ? (bill.discount / bill.subtotal) * 100 : 0);
  const hasDiscount = (bill?.discount ?? 0) > 0;
  const paidBreakdown = getPaidBreakdown(bill);

  // Escape closes the modal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !cancelOpen && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, cancelOpen]);

  // Lock page scroll while the modal is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 bg-slate-900/30 backdrop-blur-sm flex items-center justify-center p-4 z-[9999] animate-in fade-in duration-200 overflow-y-auto"
        onClick={onClose}
      >
        <div
          className="bg-white rounded-2xl max-w-lg w-full my-auto p-5 space-y-4 shadow-2xl border border-slate-100 relative overflow-hidden max-h-[min(680px,calc(100vh-48px))] flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >

          {/* Decorative background shapes */}
          <div className="absolute -top-24 -right-24 w-48 h-48 bg-violet-100 rounded-full blur-2xl pointer-events-none" />
          <div className="absolute -bottom-24 -left-24 w-48 h-48 bg-sky-100 rounded-full blur-2xl pointer-events-none" />

          <div className="flex justify-between items-center border-b border-slate-100 pb-3 relative z-10 flex-shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-violet-600 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-violet-500/30">
                <Receipt className="h-4 w-4" />
              </div>
              <div>
                <h3 className="font-extrabold text-slate-800 text-sm">
                  {lang === 'en' ? 'Thermal Invoice Preview' : 'बिजक प्रिभ्यु'}
                </h3>
                <p className="text-[11px] text-slate-400 font-semibold">Invoice No: {bill.invoiceNo}</p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-slate-50 text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-all cursor-pointer border border-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* 80mm Thermal Receipt Preview Container */}
          <div className="flex justify-center bg-slate-50 p-4 rounded-xl overflow-y-auto flex-1 min-h-0 border border-slate-200/60 shadow-inner relative z-10">
            <div
              id="printable-bill"
              style={{
                fontFamily: "'Courier New', Courier, monospace",
                width: '72mm',
                margin: '0 auto',
                padding: '4mm 2mm',
                color: '#000000',
                backgroundColor: '#ffffff',
                fontWeight: 900,
              }}
              className="space-y-2.5 shadow-md rounded-sm text-xs border border-slate-200"
            >
              {isCancelled && (
                <div style={{ border: '2px solid #000', textAlign: 'center', padding: '2px 0', fontWeight: 900 }}>
                  *** CANCELLED ***
                  <div style={{ fontSize: '9px' }}>Credit Note: {bill.creditNoteNo}</div>
                  {bill.cancelledDateBS && <div style={{ fontSize: '9px' }}>Date (BS): {bill.cancelledDateBS}</div>}
                </div>
              )}
              <div className="text-center space-y-0.5 pb-2 border-b-2 border-black border-dashed">
                <h3 className="text-xs font-black uppercase tracking-tight text-black">
                  {bill.restaurantName}
                </h3>
                <p className="text-[9px] font-bold text-black">{bill.location}</p>
                <p className="font-black text-[9px]">PAN / VAT No: {bill.panOrVat}</p>
                <h4 className="text-[10px] font-black uppercase border-y border-black py-0.5 tracking-wider mt-1 text-black">
                  {lang === 'en' ? 'INVOICE / BILL' : 'बिजक'}
                </h4>
              </div>

              <div className="space-y-0.5 border-b-2 border-black pb-2 text-[10px] leading-tight font-black">
                <div className="flex justify-between">
                  <span>Invoice No:</span>
                  <span className="font-mono">{bill.invoiceNo}</span>
                </div>
                <div className="flex justify-between">
                  <span>Date:</span>
                  <span className="font-mono">{new Date(bill.date || bill.createdAt || '').toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span>Date (BS):</span>
                  <span className="font-mono">{toBS(bill.date || bill.createdAt, (bill as any).dateBS)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Bill To:</span>
                  <span>{bill.billTo}</span>
                </div>
                {(bill as any).customerPhone && (
                  <div className="flex justify-between">
                    <span>Phone:</span>
                    <span>{(bill as any).customerPhone}</span>
                  </div>
                )}
                {(bill as any).customerAddress && (
                  <div className="flex justify-between gap-2">
                    <span className="shrink-0">Address:</span>
                    <span className="text-right">{(bill as any).customerAddress}</span>
                  </div>
                )}
                {bill.tableNumber && !['no table', 'n/a'].includes(String(bill.tableNumber).trim().toLowerCase()) && (
                  <div className="flex justify-between">
                    <span>Table:</span>
                    <span>{bill.tableNumber}</span>
                  </div>
                )}
                {bill.riderName && (
                  <div className="flex justify-between gap-2">
                    <span className="shrink-0">Rider:</span>
                    <span className="text-right">{bill.riderName}{bill.riderPhone ? ` (${bill.riderPhone})` : ''}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Payment:</span>
                  <span>{bill.paymentMethod}</span>
                </div>
              </div>

              <table className="w-full text-[10px] leading-tight font-black">
                <thead>
                  <tr className="border-b border-black text-left">
                    <th className="pb-1">Item</th>
                    <th className="pb-1 text-center">Qty</th>
                    <th className="pb-1 text-right">Rate</th>
                    <th className="pb-1 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-dashed divide-black border-b-2 border-black">
                  {billItems.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-0.5 pr-1">
                        <ItemLabel variant="print" name={item.itemName} desc={pickDescription(menuDesc, item.itemName, item.description)} />
                      </td>
                      <td className="py-0.5 text-center font-mono">{item.quantity}</td>
                      <td className="py-0.5 pl-2 text-right font-mono">{money(item.rate)}</td>
                      <td className="py-0.5 pl-2 text-right font-mono">{money(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="space-y-0.5 text-[10px] font-black">
                <div className="flex justify-between">
                  <span>Subtotal:</span>
                  <span className="font-mono">NPR {money(bill.subtotal)}</span>
                </div>
                {hasDiscount && (
                  <div className="flex justify-between">
                    <span>Discount ({discountPercent.toFixed(1)}%):</span>
                    <span className="font-mono">-NPR {money(bill.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Taxable Amount:</span>
                  <span className="font-mono">NPR {money(bill.taxableAmount)}</span>
                </div>
                {hasVat && (
                  <div className="flex justify-between">
                    <span>VAT ({vatRate.toFixed(1)}%):</span>
                    <span className="font-mono">NPR {money(bill.vatCollected)}</span>
                  </div>
                )}
                                {((bill as any).deliveryCharge ?? 0) > 0 && (
                  <div className="flex justify-between">
                    <span>Delivery Charge:</span>
                    <span className="font-mono">NPR {money((bill as any).deliveryCharge)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t-2 border-black pt-1 text-[11px] font-black">
                  <span>GRAND TOTAL:</span>
                  <span className="font-mono">NPR {money(bill.grandTotal)}</span>
                </div>

                {paidBreakdown.length > 0 && (
                  <div className="pt-1 mt-1 border-t border-dashed border-black space-y-0.5">
                    {paidBreakdown.map((p) => (
                      <div className="flex justify-between" key={p.label}>
                        <span>Paid via {p.label}:</span>
                        <span className="font-mono">NPR {money(p.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-4 border-t border-dashed border-black text-[8px] font-black space-y-1 text-center">
                <div>Thank you, visit again!</div>
                <div>Powered By: Atithi RMS by Cornor Tech Pvt. Ltd.</div>
              </div>
            </div>
          </div>

          {isCancelled && (
            <div className="relative z-10 flex flex-shrink-0 items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
              <Ban className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div className="space-y-0.5">
                <div>
                  <b>CANCELLED BILL</b> · Credit note <span className="font-mono font-bold">{bill.creditNoteNo}</span>
                </div>
                {bill.cancelReason && <div>Reason: {bill.cancelReason}</div>}
                <div className="text-rose-700/80">
                  {[bill.cancelStage && `Cancelled in: ${bill.cancelStage === 'Paid' ? 'after payment' : bill.cancelStage}`, bill.cancelledBy && `By: ${bill.cancelledBy}`, bill.cancelledDateBS && `Date (BS): ${bill.cancelledDateBS}`]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <div className="font-semibold">Not counted in sales or VAT totals.</div>
              </div>
            </div>
          )}

          {(bill.edits || []).length > 0 && (
            <div className="relative z-10 flex-shrink-0 rounded-xl border border-amber-200 bg-amber-50/60 text-xs text-amber-900">
              <button type="button" onClick={() => setShowEdits((v) => !v)} className="flex w-full cursor-pointer items-center justify-between px-3 py-2 font-bold">
                <span className="flex items-center gap-1.5"><History className="h-3.5 w-3.5" /> Changed {bill.edits!.length} time(s) before payment</span>
                <span className="text-[10px] underline">{showEdits ? 'Hide' : 'Show'}</span>
              </button>
              {showEdits && (
                <ul className="max-h-36 space-y-1.5 overflow-y-auto border-t border-amber-200 px-3 py-2">
                  {[...(bill.edits || [])].reverse().map((e, i) => (
                    <li key={i} className="leading-snug">
                      <span className="font-bold">{new Date(e.at).toLocaleString()}</span> · {e.by}
                      <div>{e.note}</div>
                      {e.before && e.after && <div className="font-mono text-amber-700">NPR {money(e.before.grandTotal)} → {money(e.after.grandTotal)}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1 relative z-10 flex-shrink-0">
            {!isCancelled && isManager && (
              <button
                type="button"
                onClick={() => {
                  setCancelError('');
                  setCancelOpen(true);
                }}
                disabled={cancelling}
                className="mr-auto px-4 py-2 border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-bold uppercase tracking-wider rounded-xl transition-all cursor-pointer disabled:opacity-50"
              >
                {cancelling ? 'Cancelling…' : 'Cancel bill'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold uppercase tracking-wider rounded-xl transition-all cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => printReceipt('printable-bill')}
              className="px-4 py-2 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white text-xs font-bold uppercase tracking-wider rounded-xl transition-all shadow-md shadow-violet-500/20 flex items-center gap-1.5 cursor-pointer active:scale-95"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Receipt
            </button>
          </div>
        </div>
      </div>
      <CancelBillDialog
        open={cancelOpen}
        lang={lang}
        title={`${bill.billTo || 'Bill'} · #${bill.invoiceNo}`}
        amount={bill.grandTotal || 0}
        busy={cancelling}
        error={cancelError}
        onClose={() => setCancelOpen(false)}
        onConfirm={cancelBill}
      />
    </ModalPortal>
  );
}

// ==========================================
// MAIN VIBRANT LIGHT BILLING MANAGER
// ==========================================

export default function BillingManager({
  Customers,
  lang,
}: BillingManagerProps) {
  const t = TRANSLATIONS[lang];
  const [, setRESTAURANTId] = useState<string>(getLoggedInRESTAURANTId());
  const [bills, setBills] = useState<RawBill[]>([]);
  const [billsLoading, setBillsLoading] = useState(true);
  const [billsError, setBillsError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewingBill, setViewingBill] = useState<RawBill | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'cancelled' | 'edited'>('all'); // ❌ / ✏️

  // ⚡ Only 20 bills are loaded at first; more load when you scroll down.
  //    The tabs and the search ask the server, so they still find every bill.
  const PAGE = 20;
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [counts, setCounts] = useState<{ all: number; cancelled: number; edited: number } | null>(null);
  const [todayBills, setTodayBills] = useState<RawBill[]>([]); // bills paid today (for the cards)
  const listState = useRef({ status: 'all', search: '', loaded: 0, req: 0 });
  listState.current.status = statusFilter;
  listState.current.search = searchQuery.trim();
  listState.current.loaded = bills.length;

  const listQuery = () => {
    const { status, search } = listState.current;
    return `&includeCancelled=1${status !== 'all' ? `&status=${status}` : ''}${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  };

  // Today's business day starts at 5 AM
  const businessDayStart = () => {
    const d = new Date();
    if (d.getHours() < 5) d.setDate(d.getDate() - 1);
    d.setHours(5, 0, 0, 0);
    return d;
  };

  const fetchBills = async () => {
    const quiet = quietReload();
    if (!quiet) setBillsLoading(true);
    setBillsError('');

    const currentRESTAURANTId = getLoggedInRESTAURANTId();
    setRESTAURANTId(currentRESTAURANTId);

    if (!currentRESTAURANTId) {
      setBillsError(
        lang === 'en'
          ? 'No RESTAURANT ID found. Please log in again.'
          : 'रेस्टुरेन्ट आईडी फेला परेन। कृपया फेरि लगइन गर्नुहोस्।'
      );
      setBills([]);
      setBillsLoading(false);
      return;
    }

    const req = ++listState.current.req;
    try {
      // a live refresh keeps the bills you already scrolled to
      const want = quiet ? Math.min(Math.max(PAGE, listState.current.loaded), 300) : PAGE;
      const [res, todayRes] = await Promise.all([
        fetch(`${BILLS_URL}?limit=${want}&counts=1${listQuery()}`),
        fetch(`${BILLS_URL}?paidFrom=${encodeURIComponent(businessDayStart().toISOString())}`),
      ]);
      const result = await res.json();
      if (!res.ok || !result.success) {
        throw new Error(result.message || 'Failed to load billing ledger.');
      }
      const todayResult = await todayRes.json().catch(() => ({}));
      if (req !== listState.current.req) return; // a newer search already answered

      setBills(result.data || []);
      setHasMore(!!result.hasMore);
      if (result.counts) setCounts(result.counts);
      if (todayRes.ok && todayResult.success) setTodayBills(todayResult.data || []);
    } catch (err: any) {
      if (req === listState.current.req) setBillsError(err.message || 'Could not connect to the server.');
    } finally {
      setBillsLoading(false);
    }
  };

  const loadMoreBills = async () => {
    const last = bills[bills.length - 1];
    if (loadingMore || !hasMore || !last) return;
    setLoadingMore(true);
    const req = listState.current.req;
    try {
      const res = await fetch(`${BILLS_URL}?limit=${PAGE}&before=${encodeURIComponent(String(last._id))}${listQuery()}`);
      const result = await res.json();
      if (!res.ok || !result.success || req !== listState.current.req) return;
      const seen = new Set(bills.map((b) => String(b._id)));
      const fresh = ((result.data || []) as RawBill[]).filter((b) => !seen.has(String(b._id)));
      setBills((prev) => [...prev, ...fresh]);
      setHasMore(!!result.hasMore && fresh.length > 0);
    } catch {
      /* try again on the next scroll */
    } finally {
      setLoadingMore(false);
    }
  };
  const moreSpotRef = useScrollEnd(loadMoreBills, hasMore && !loadingMore && !billsLoading, bills.length);

  // First load + whenever the tab or the search changes (search waits until you stop typing)
  useEffect(() => {
    const t = window.setTimeout(() => fetchBills(), searchQuery.trim() ? 350 : 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, searchQuery]);

  // 🔄 New / cancelled bills show by themselves
  useLiveRefresh(['bills'], fetchBills);

  // Tab numbers come from the server (all bills, not only the loaded ones)
  const cancelledCount = useMemo(() => (counts ? counts.cancelled : bills.filter((b) => b.status === 'Cancelled').length), [bills, counts]);
  const editedCount = useMemo(() => (counts ? counts.edited : bills.filter((b) => (b.edits || []).length > 0).length), [bills, counts]);
  const allCount = counts ? counts.all : bills.length;

  const filteredInvoices = useMemo(() => {
    const byStatus = bills.filter((b) =>
      statusFilter === 'all' ? true
        : statusFilter === 'cancelled' ? b.status === 'Cancelled'
        : statusFilter === 'edited' ? (b.edits || []).length > 0
        : b.status !== 'Cancelled'
    );
    if (!searchQuery.trim()) return byStatus;
    const q = searchQuery.toLowerCase().trim();
    return byStatus.filter((inv) => {
      const Customer = Customers.find((p) => p.fullName === inv.billTo);
      return (
        inv.invoiceNo.toLowerCase().includes(q) ||
        (inv.billTo || '').toLowerCase().includes(q) ||
        (inv.creditNoteNo || '').toLowerCase().includes(q) ||
        (inv.riderName || '').toLowerCase().includes(q) ||
        (Customer && Customer.id.toLowerCase().includes(q))
      );
    });
  }, [searchQuery, bills, Customers, statusFilter]);

  // 💰 "Today" = bills PAID today (Nepal / this computer's time, not world UTC time).
  //    A pending or delivery bill made yesterday and paid today counts today. Unpaid and cancelled bills don't count.
  //    🕔 Business day starts at 5 AM (same as the Dashboard): 12 AM – 5 AM still counts as the previous day.
  const DAY_START_HOUR = 5;
  const localDay = (raw: Date) => {
    const d = new Date(raw.getTime() - DAY_START_HOUR * 3600000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const todayStr = localDay(new Date());
  const todaysInvoices = todayBills.filter(
    (inv) => inv.status !== 'Cancelled' && !!inv.paidAt && localDay(new Date(inv.paidAt)) === todayStr
  );

  const cashToday = todaysInvoices.reduce((sum, s) => sum + (s.cashPaidMoney || 0), 0);
  const esewaToday = todaysInvoices.reduce((sum, s) => sum + (s.eSewaPaidMoney || 0), 0);
  const khaltiToday = todaysInvoices.reduce((sum, s) => sum + (s.khaltiPaidMoney || 0), 0);
  const fonepayToday = todaysInvoices.reduce((sum, s) => sum + (s.fonepayPaidMoney || 0), 0);

  const totalTaxableToday = todaysInvoices.reduce((sum, s) => sum + (s.taxableAmount || 0), 0);
  const totalVatToday = todaysInvoices.reduce((sum, s) => sum + (s.vatCollected || 0), 0);

  return (
    <div className="space-y-6 pb-8 font-sans" id="billing-root">

      {/* SECTION 1: Colorful Light Mode Summary Cards */}
      <div className="space-y-3" id="daily-summary-ledger">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
              <div className="p-2 bg-gradient-to-tr from-violet-600 to-indigo-600 text-white rounded-xl shadow-sm shadow-violet-500/20">
                <Activity className="h-4 w-4" />
              </div>
              {t.dailySummary}
            </h2>
            <p className="text-[11px] text-slate-500 font-medium">Live collection overview & revenue streams for today</p>
          </div>
          <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-slate-200/80 shadow-2xs">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-[11px] font-bold text-slate-700">
              {new Date(Date.now() - 5 * 3600000).toLocaleDateString(lang === 'en' ? 'en-US' : 'ne-NP', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5" id="daily-summary-grid">

          {/* Cash Card */}
          <div className="bg-gradient-to-br from-emerald-500/5 via-white to-white p-4.5 rounded-2xl border border-emerald-100 shadow-2xs hover:shadow-sm hover:border-emerald-300 transition-all duration-200 relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-20 h-20 bg-emerald-400/10 rounded-full blur-xl pointer-events-none group-hover:scale-115 transition-transform" />
            <div className="flex items-center justify-between mb-2 relative z-10">
              <span className="text-[11px] uppercase font-extrabold text-emerald-700 tracking-wider flex items-center gap-1.5">
                <Wallet className="h-3.5 w-3.5" /> Cash Drawer
              </span>
              <span className="px-1.5 py-0.5 bg-emerald-100/80 text-emerald-800 rounded-md text-[9px] font-extrabold">Active</span>
            </div>
            <p className="font-mono font-black text-slate-900 text-xl tracking-tight relative z-10">NPR {money(cashToday)}</p>
            <div className="mt-1.5 text-[10px] text-emerald-700/80 font-semibold relative z-10 flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> Reconciled
            </div>
          </div>

          {/* eSewa Card */}
          <div className="bg-gradient-to-br from-[#60bb46]/10 via-white to-white p-4.5 rounded-2xl border border-[#60bb46]/30 shadow-2xs hover:shadow-sm hover:border-[#60bb46] transition-all duration-200 relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-20 h-20 bg-[#60bb46]/15 rounded-full blur-xl pointer-events-none group-hover:scale-115 transition-transform" />
            <div className="flex items-center justify-between mb-2 relative z-10">
              <span className="text-[11px] uppercase font-extrabold text-[#3a7c28] tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#60bb46]"></span> eSewa Total
              </span>
              <span className="px-1.5 py-0.5 bg-[#60bb46]/20 text-[#3a7c28] rounded-md text-[9px] font-extrabold">Gateway</span>
            </div>
            <p className="font-mono font-black text-slate-900 text-xl tracking-tight relative z-10">NPR {money(esewaToday)}</p>
            <div className="mt-1.5 text-[10px] text-[#3a7c28] font-semibold relative z-10 flex items-center gap-1">
              <Sparkles className="h-3 w-3" /> Instant digital transfers
            </div>
          </div>

          {/* Khalti Card */}
          <div className="bg-gradient-to-br from-purple-500/5 via-white to-white p-4.5 rounded-2xl border border-purple-100 shadow-2xs hover:shadow-sm hover:border-purple-300 transition-all duration-200 relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-20 h-20 bg-purple-400/10 rounded-full blur-xl pointer-events-none group-hover:scale-115 transition-transform" />
            <div className="flex items-center justify-between mb-2 relative z-10">
              <span className="text-[11px] uppercase font-extrabold text-purple-700 tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-purple-600"></span> Khalti Total
              </span>
              <span className="px-1.5 py-0.5 bg-purple-100 text-purple-700 rounded-md text-[9px] font-extrabold">Gateway</span>
            </div>
            <p className="font-mono font-black text-slate-900 text-xl tracking-tight relative z-10">NPR {money(khaltiToday)}</p>
            <div className="mt-1.5 text-[10px] text-purple-700/80 font-semibold relative z-10 flex items-center gap-1">
              <Sparkles className="h-3 w-3" /> Verified mobile payments
            </div>
          </div>

          {/* IME Pay Card */}
          <div className="bg-gradient-to-br from-rose-500/5 via-white to-white p-4.5 rounded-2xl border border-rose-100 shadow-2xs hover:shadow-sm hover:border-rose-300 transition-all duration-200 relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-20 h-20 bg-rose-400/10 rounded-full blur-xl pointer-events-none group-hover:scale-115 transition-transform" />
            <div className="flex items-center justify-between mb-2 relative z-10">
              <span className="text-[11px] uppercase font-extrabold text-rose-700 tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-rose-500"></span> Fonepay Total
              </span>
              <span className="px-1.5 py-0.5 bg-rose-100 text-rose-700 rounded-md text-[9px] font-extrabold">Gateway</span>
            </div>
            <p className="font-mono font-black text-slate-900 text-xl tracking-tight relative z-10">NPR {money(fonepayToday)}</p>
            <div className="mt-1.5 text-[10px] text-rose-700/80 font-semibold relative z-10 flex items-center gap-1">
              <Sparkles className="h-3 w-3" /> Secure transactions
            </div>
          </div>

        </div>

        {/* Taxable & VAT Summary Banner */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-0.5" id="daily-vat-summary">

          {/* Taxable Revenue Card */}
          <div className="p-5 bg-gradient-to-br from-violet-50/80 via-violet-50/30 to-white border border-violet-200 hover:border-violet-300 rounded-2xl shadow-sm flex items-center justify-between relative overflow-hidden transition-all duration-200 group">
            <div className="absolute -right-8 -top-8 w-36 h-36 bg-violet-200/30 rounded-full blur-2xl pointer-events-none group-hover:scale-115 transition-transform" />
            <div className="space-y-1.5 relative z-10">
              <span className="text-[11px] uppercase font-bold tracking-wider text-violet-700 bg-white px-2.5 py-1 rounded-lg inline-block border border-violet-200/60 shadow-2xs">
                {lang === 'en' ? 'Taxable Revenue (Today)' : 'कर योग्य कुल संकलन'}
              </span>
              <p className="font-mono font-black text-2xl tracking-tight text-slate-900">
                NPR {money(totalTaxableToday)}
              </p>
            </div>
            <div className="p-3 bg-white text-violet-700 rounded-xl relative z-10 shadow-2xs border border-violet-100 group-hover:scale-105 transition-transform">
              <TrendingUp className="h-6 w-6" />
            </div>
          </div>

          {/* VAT Collected Card */}
          <div className="p-5 bg-gradient-to-br from-sky-50/80 via-sky-50/30 to-white border border-sky-200 hover:border-sky-300 rounded-2xl shadow-sm flex items-center justify-between relative overflow-hidden transition-all duration-200 group">
            <div className="absolute -right-8 -top-8 w-36 h-36 bg-sky-200/30 rounded-full blur-2xl pointer-events-none group-hover:scale-115 transition-transform" />
            <div className="space-y-1.5 relative z-10">
              <span className="text-[11px] uppercase font-bold tracking-wider text-sky-700 bg-white px-2.5 py-1 rounded-lg inline-block border border-sky-200/60 shadow-2xs">
                {t.vatCollected}
              </span>
              <p className="font-mono font-black text-2xl tracking-tight text-slate-900">
                NPR {money(totalVatToday)}
              </p>
            </div>
            <div className="p-3 bg-white text-sky-700 rounded-xl relative z-10 shadow-2xs border border-sky-100 group-hover:scale-105 transition-transform">
              <ShieldCheck className="h-6 w-6" />
            </div>
          </div>

        </div>
      </div>

      {/* SECTION 2: Invoice Ledger Table & Filtering */}
      <div className="bg-white rounded-2xl border border-slate-200/85 shadow-sm p-5 sm:p-6 space-y-4" id="invoices-ledger-panel">
        <div className="flex flex-col sm:flex-row justify-between sm:items-center pb-4 border-b border-slate-100 gap-3">
          <div>
            <h2 className="text-base font-extrabold text-slate-900 tracking-tight flex items-center gap-2 uppercase">
              <div className="p-2 bg-violet-50 text-violet-600 rounded-xl">
                <FileText className="h-4 w-4" />
              </div>
              {t.invoiceList}
            </h2>
            <p className="text-[11px] text-slate-400 font-semibold mt-0.5">Explore full invoice logs, payment breakdowns, and receipt prints</p>
          </div>
          {billsLoading ? null : (
            <button
              onClick={fetchBills}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-violet-600 hover:text-violet-700 bg-violet-50 hover:bg-violet-100/70 px-3.5 py-2 rounded-xl transition-all cursor-pointer shadow-2xs active:scale-95"
            >
              <RefreshCcw className="h-3.5 w-3.5" />
              {lang === 'en' ? 'Refresh Ledger' : 'ताजा गर्नुहोस्'}
            </button>
          )}
        </div>

        {/* Search Bar */}
        <div className="relative text-xs" id="invoice-search-group">
          <Search className="absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={lang === 'en' ? 'Search by Invoice No, Customer ID, or Customer Name...' : 'बिल नम्बर वा ग्राहकको नाम हाल्नुहोस्...'}
            className="w-full pl-10 pr-4 py-2.5 bg-slate-50/80 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-600 transition-all font-semibold text-slate-800 placeholder-slate-400 shadow-2xs"
          />
        </div>

                {/* ❌ Cancelled / ✏️ changed bills are easy to find */}
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter bills">
          {([
            { id: 'all', label: lang === 'en' ? 'All bills' : 'सबै बिल', n: allCount, tone: 'violet' },
            { id: 'active', label: lang === 'en' ? 'Active' : 'सक्रिय', n: allCount - cancelledCount, tone: 'emerald' },
            { id: 'cancelled', label: lang === 'en' ? 'Cancelled' : 'रद्द', n: cancelledCount, tone: 'rose' },
            { id: 'edited', label: lang === 'en' ? 'Changed' : 'परिवर्तित', n: editedCount, tone: 'amber' },
          ] as const).map((c) => {
            const on = statusFilter === c.id;
            const tones: Record<string, string> = {
              violet: on ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-violet-700 border-violet-200 hover:bg-violet-50',
              emerald: on ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50',
              rose: on ? 'bg-rose-600 text-white border-rose-600' : 'bg-white text-rose-700 border-rose-200 hover:bg-rose-50',
              amber: on ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-amber-700 border-amber-200 hover:bg-amber-50',
            };
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setStatusFilter(c.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${tones[c.tone]}`}
              >
                {c.id === 'cancelled' && <Ban className="h-3 w-3" />}
                {c.id === 'edited' && <PencilLine className="h-3 w-3" />}
                {c.label}
                <span className={`rounded-full px-1.5 font-mono text-[10px] ${on ? 'bg-white/25' : 'bg-slate-100 text-slate-600'}`}>{c.n}</span>
              </button>
            );
          })}
        </div>

        {/* Ledger Table */}
        <div className="overflow-x-auto border border-slate-200/80 rounded-xl shadow-2xs" id="invoice-ledger-table-wrapper">
          <table className="min-w-full divide-y divide-slate-100 text-xs">
            <thead>
              <tr className="text-left text-slate-400 uppercase font-black tracking-wider bg-slate-50/90 text-[11px]">
                <th className="px-4 py-3">Invoice ID</th>
                <th className="px-4 py-3">{lang === 'en' ? 'Customer Client' : 'ग्राहक'}</th>
                <th className="px-4 py-3">{lang === 'en' ? 'Method' : 'भुक्तानी'}</th>
                <th className="px-4 py-3 text-right">{t.taxableAmount}</th>
                <th className="px-4 py-3 text-right">VAT</th>
                <th className="px-4 py-3 text-right">Total Invoice</th>
                <th className="px-4 py-3 text-center">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white" id="invoice-ledger-table-body">
              {billsLoading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-16 text-center text-slate-400">
                    <Loader2 className="h-6 w-6 mx-auto animate-spin mb-2 text-violet-600" />
                    <p className="font-bold text-xs">{lang === 'en' ? 'Loading billing ledger...' : 'लोड हुँदैछ...'}</p>
                  </td>
                </tr>
              ) : billsError ? (
                <tr>
                  <td colSpan={7} className="px-4 py-16 text-center text-rose-500">
                    <PackageX className="h-6 w-6 mx-auto mb-2" />
                    <p className="font-bold text-xs mb-1.5">{billsError}</p>
                    <button onClick={fetchBills} className="text-violet-600 font-bold text-xs underline hover:text-violet-700">
                      {lang === 'en' ? 'Retry Connection' : 'फेरि प्रयास गर्नुहोस्'}
                    </button>
                  </td>
                </tr>
              ) : filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-16 text-center text-slate-400">
                    <div className="p-3 bg-slate-50 rounded-full w-fit mx-auto mb-2 text-slate-300">
                      <Database className="h-6 w-6 stroke-1" />
                    </div>
                    <p className="font-bold text-xs">No invoices match criteria.</p>
                  </td>
                </tr>
              ) : (
                filteredInvoices.map((invoice) => {
                  const pat = Customers.find((p) => p.fullName === invoice.billTo);
                  const paidBreakdown = getPaidBreakdown(invoice);
                  const isSplit = invoice.paymentMethod === 'Split' || paidBreakdown.length > 1;

                  return (
                    <tr key={invoice.invoiceNo} className={`transition-colors group ${invoice.status === 'Cancelled' ? 'bg-rose-50/50 hover:bg-rose-50' : 'hover:bg-violet-50/30'}`}>
                      <td className={`px-4 py-3 font-mono text-slate-800 font-extrabold ${invoice.status === 'Cancelled' ? 'border-l-4 border-rose-500' : ''}`}>
                        <span className={invoice.status === 'Cancelled' ? 'line-through text-slate-400' : ''}>{invoice.invoiceNo}</span>
                        {invoice.status === 'Cancelled' && (
                          <span className="ml-1.5 inline-flex items-center gap-1 rounded-md bg-rose-600 px-1.5 py-0.5 font-sans text-[9px] font-bold uppercase text-white" title={`Credit note ${invoice.creditNoteNo || ''}`}>
                            <Ban className="h-2.5 w-2.5" /> Cancelled
                          </span>
                        )}
                        {(invoice.edits || []).length > 0 && (
                          <span className="ml-1.5 inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-sans text-[9px] font-bold uppercase text-amber-700" title="Changed before payment">
                            <PencilLine className="h-2.5 w-2.5" /> Changed
                          </span>
                        )}
                        {invoice.status === 'Cancelled' && (
                          <span className="mt-0.5 block font-sans text-[10px] font-semibold text-rose-700">
                            {invoice.creditNoteNo}
                            {invoice.cancelStage ? ` · ${invoice.cancelStage === 'Paid' ? 'after payment' : invoice.cancelStage}` : ''}
                            {invoice.cancelReason ? ` · ${invoice.cancelReason}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {pat ? (
                          <div className="space-y-0.5">
                            <span className="font-bold text-slate-900">{pat.fullName}</span>
                            <span className="text-[10px] text-slate-400 block font-mono">({pat.id})</span>
                          </div>
                        ) : (
                          <span className="text-slate-600 font-semibold italic">{invoice.billTo || t.walkIn}</span>
                        )}
                        {invoice.riderName && (
                          <span className="mt-0.5 flex items-center gap-1 text-[10px] font-bold text-sky-700">
                            <Bike className="h-3 w-3" /> {invoice.riderName}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="space-y-1">
                          <span className={`inline-flex px-2 py-0.5 rounded-lg font-extrabold text-[10px] uppercase border tracking-wide shadow-2xs ${
                            invoice.paymentMethod === 'Cash' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' :
                            invoice.paymentMethod === 'eSewa' ? 'bg-[#60bb46]/10 text-[#3a7c28] border-[#60bb46]/30' :
                            invoice.paymentMethod === 'Khalti' ? 'bg-purple-50 text-purple-700 border-purple-200' :
                            invoice.paymentMethod === 'Fonepay' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                            invoice.paymentMethod === 'Pending' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                                                        invoice.paymentMethod === 'Delivery' ? 'bg-sky-50 text-sky-700 border-sky-200' :
                            'bg-indigo-50 text-indigo-700 border-indigo-200'
                          }`}>
                            {/* a bill cancelled before it was paid was never paid */}
                            {invoice.status === 'Cancelled' && UNPAID_METHODS.includes(invoice.paymentMethod) ? 'Not paid' : invoice.paymentMethod}
                          </span>
                          {isSplit && paidBreakdown.length > 0 && (
                            <div className="flex flex-wrap gap-x-1.5 gap-y-0.5 text-[9px] font-mono text-slate-500 font-semibold">
                              {paidBreakdown.map((p) => (
                                <span key={p.label} className="bg-slate-100 px-1 py-0.5 rounded border border-slate-200/60">
                                  {p.label}: {money(p.amount)}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-600 font-semibold">
                        NPR {(invoice.taxableAmount || 0).toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-600 font-semibold">
                        NPR {(invoice.vatCollected || 0).toFixed(2)}
                      </td>
                      <td className={`px-4 py-3 text-right font-mono font-black text-xs ${invoice.status === 'Cancelled' ? 'text-slate-400 line-through' : 'text-violet-700'}`}>
                        NPR {invoice.grandTotal.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <button
                          onClick={() => setViewingBill(invoice)}
                          className="px-3 py-1.5 bg-slate-100 hover:bg-violet-600 rounded-lg text-slate-600 hover:text-white transition-all cursor-pointer shadow-2xs inline-flex items-center gap-1 active:scale-95 font-bold text-[11px]"
                          title="View/Print Thermal Invoice"
                        >
                          <FileText className="h-3 w-3" />
                          <span>View</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
              {!billsLoading && !billsError && hasMore && (
                <LoadMoreSpot spotRef={moreSpotRef} loading={loadingMore} onClick={loadMoreBills} colSpan={7} />
              )}
            </tbody>
          </table>
        </div>
      </div>

      {viewingBill && (
        <InvoiceModal
          bill={viewingBill}
          lang={lang}
          onClose={() => setViewingBill(null)}
          onCancelled={() => {
            setViewingBill(null);
            fetchBills();
          }}
        />
      )}
    </div>
  );
}