import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Loader2, ImageOff, RefreshCw, Images, Clock3, BadgeCheck, Unlink, Trash2, ZoomIn, Phone } from 'lucide-react';
import { api, money, useSocket, staffSocketAuth } from '../../delivery/shared';
import { walletStyle } from '../../delivery/PayQr';
import { ProofLightbox, AmountCheck, fullDateTime, canMarkPaid } from '../../delivery/ProofViewer';

// =====================================================================
// 📷 DELIVERY → PAYMENT SCREENSHOTS
//   Every payment screenshot customers uploaded for online orders,
//   with the order it belongs to and when it was uploaded.
//   Staff can open each one, mark the order as paid, or delete it.
// =====================================================================
interface ProofRow {
  _id: string;
  url: string;
  provider: string;
  amount: number;
  uploadedAt: string;
  orderId: string;
  orderNo: string;
  customerName: string;
  customerPhone: string;
  order: { totalAmount: number; paymentStatus: string; paymentProvider: string; status: string; createdAt: string } | null;
}

type Filter = 'all' | 'waiting' | 'verified' | 'unlinked';

const dayLabel = (d: string) => {
  const day = new Date(d);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(day, today)) return 'Today';
  if (same(day, y)) return 'Yesterday';
  return day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};
const timeOnly = (d: string) => new Date(d).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });

export default function PaymentProofs() {
  const [rows, setRows] = useState<ProofRow[]>([]);
  const [canDelete, setCanDelete] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState('');
  const [toast, setToast] = useState('');

  const flash = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(''), 3000);
  };

  const load = useCallback(async () => {
    try {
      const json = await api<{ data: ProofRow[]; canDelete: boolean }>('/api/delivery/payment-proofs');
      setRows(json.data || []);
      setCanDelete(!!json.canDelete);
      setError('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // 🔴 LIVE: a new screenshot / a paid order / a delete shows up at once
  const connected = useSocket(staffSocketAuth(), {
    'delivery:proof': () => load(),
    'delivery:order': () => load(),
  });
  useEffect(() => {
    const id = setInterval(load, connected ? 60000 : 15000);
    return () => clearInterval(id);
  }, [connected, load]);

  const isWaiting = (r: ProofRow) => !!r.order && r.order.paymentStatus !== 'Paid' && r.order.status !== 'Cancelled';
  const isVerified = (r: ProofRow) => r.order?.paymentStatus === 'Paid';
  const stats = useMemo(
    () => ({
      all: rows.length,
      waiting: rows.filter(isWaiting).length,
      verified: rows.filter(isVerified).length,
      unlinked: rows.filter((r) => !r.order).length,
    }),
    [rows]
  );

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter === 'waiting' && !isWaiting(r)) return false;
      if (filter === 'verified' && !isVerified(r)) return false;
      if (filter === 'unlinked' && r.order) return false;
      if (!s) return true;
      return [r.orderNo, r.customerName, r.customerPhone, r.provider].some((v) => String(v || '').toLowerCase().includes(s));
    });
  }, [rows, filter, q]);

  // group by upload day
  const groups = useMemo(() => {
    const m = new Map<string, ProofRow[]>();
    shown.forEach((r) => {
      const k = dayLabel(r.uploadedAt);
      m.set(k, [...(m.get(k) || []), r]);
    });
    return Array.from(m.entries());
  }, [shown]);

  const open = rows.find((r) => r._id === openId) || null;

  const del = async (r: ProofRow) => {
    await api(`/api/delivery/payment-proofs/${r._id}`, { method: 'DELETE' });
    setRows((p) => p.filter((x) => x._id !== r._id));
    setOpenId('');
    flash('Screenshot deleted');
  };
  const markPaid = async (r: ProofRow) => {
    await api(`/api/delivery/orders/${r.orderId}/payment`, { method: 'PATCH', body: JSON.stringify({ paymentStatus: 'Paid' }) });
    setRows((p) => p.map((x) => (x._id === r._id && x.order ? { ...x, order: { ...x.order, paymentStatus: 'Paid' } } : x)));
    flash(`${r.orderNo} marked as paid`);
  };

  const CHIPS: { k: Filter; label: string; n: number; icon: React.ElementType; tone: string }[] = [
    { k: 'all', label: 'All', n: stats.all, icon: Images, tone: 'text-purple-700' },
    { k: 'waiting', label: 'Waiting for check', n: stats.waiting, icon: Clock3, tone: 'text-amber-600' },
    { k: 'verified', label: 'Verified', n: stats.verified, icon: BadgeCheck, tone: 'text-emerald-600' },
    { k: 'unlinked', label: 'Not linked to an order', n: stats.unlinked, icon: Unlink, tone: 'text-slate-500' },
  ];

  return (
    <div className="space-y-5" id="payment-proofs">
      {/* summary + filters */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {CHIPS.map((c) => {
          const on = filter === c.k;
          return (
            <button
              key={c.k}
              type="button"
              onClick={() => setFilter(c.k)}
              aria-pressed={on}
              className={`group rounded-2xl p-4 text-left ring-1 transition ${on ? 'bg-white shadow-lg shadow-purple-500/10 ring-2 ring-purple-500' : 'bg-white/80 ring-slate-200 hover:ring-purple-300'}`}
            >
              <p className={`flex items-center gap-1.5 text-xs font-bold ${c.tone}`}>
                <c.icon className="h-4 w-4" /> {c.label}
              </p>
              <p className="mt-1 font-display text-3xl font-bold tabular-nums text-slate-900">{c.n}</p>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search order no., customer, phone or wallet…"
            className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3 text-sm outline-none transition focus:border-purple-500 focus:ring-4 focus:ring-purple-500/10"
          />
        </div>
        <button type="button" onClick={() => { setLoading(true); load(); }} className="inline-flex items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-purple-700 ring-1 ring-purple-200 hover:bg-purple-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {loading && rows.length === 0 ? (
        <div className="flex h-52 items-center justify-center text-purple-500"><Loader2 className="h-7 w-7 animate-spin" /></div>
      ) : error ? (
        <div className="rounded-2xl bg-rose-50 p-6 text-center text-sm font-semibold text-rose-700 ring-1 ring-rose-200">{error}</div>
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-slate-200 bg-white/60 px-6 py-16 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-purple-50 text-purple-500"><ImageOff className="h-7 w-7" /></span>
          <p className="mt-3 font-display text-lg font-bold text-slate-800">{rows.length ? 'No screenshots match' : 'No payment screenshots yet'}</p>
          <p className="mt-1 max-w-sm text-sm text-slate-500">{rows.length ? 'Try another filter or search.' : 'When a customer pays online, the screenshot they upload appears here.'}</p>
        </div>
      ) : (
        groups.map(([day, list]) => (
          <section key={day} className="space-y-3">
            <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest text-slate-400">
              {day} <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500">{list.length}</span>
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {list.map((r) => {
                const w = walletStyle(r.provider);
                return (
                  <article key={r._id} className="group flex overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200 transition hover:-translate-y-0.5 hover:shadow-lg hover:shadow-purple-500/10 hover:ring-purple-300">
                    <button type="button" onClick={() => setOpenId(r._id)} className="relative w-28 shrink-0 overflow-hidden bg-slate-100" aria-label={`View screenshot ${r.orderNo || ''}`}>
                      <img src={r.url} alt="" loading="lazy" className="h-full min-h-[150px] w-full object-cover transition duration-300 group-hover:scale-105" />
                      <span className="absolute inset-0 flex items-center justify-center bg-slate-900/40 opacity-0 transition group-hover:opacity-100"><ZoomIn className="h-6 w-6 text-white" /></span>
                    </button>
                    <div className="flex min-w-0 flex-1 flex-col p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        {r.order ? (
                          <p className="font-display text-lg font-bold leading-tight text-slate-900">{r.orderNo}</p>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600"><Unlink className="h-3 w-3" /> Not linked</span>
                        )}
                        <span className="shrink-0 text-[11px] font-semibold text-slate-400">{timeOnly(r.uploadedAt)}</span>
                      </div>
                      {r.customerName ? (
                        <p className="mt-0.5 truncate text-sm font-semibold text-slate-700">{r.customerName}</p>
                      ) : (
                        <p className="mt-0.5 text-xs text-slate-500">Uploaded, but the order was not placed.</p>
                      )}
                      {r.customerPhone && <p className="flex items-center gap-1 text-xs text-slate-500"><Phone className="h-3 w-3" /> {r.customerPhone}</p>}

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {r.provider && (
                          <span className="rounded-full px-2 py-0.5 text-[10px] font-extrabold" style={{ color: w.color, backgroundColor: w.soft }}>{r.provider === 'manual' ? 'Manual' : r.provider}</span>
                        )}
                        {r.order && (
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-inset ${r.order.paymentStatus === 'Paid' ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : r.order.status === 'Cancelled' ? 'bg-slate-100 text-slate-500 ring-slate-200' : 'bg-amber-50 text-amber-700 ring-amber-200'}`}>
                            {r.order.paymentStatus === 'Paid' ? 'Verified' : r.order.status === 'Cancelled' ? 'Order cancelled' : 'Waiting for check'}
                          </span>
                        )}
                      </div>

                      <div className="mt-auto flex items-end justify-between gap-2 pt-3">
                        <div>
                          <p className="font-display text-base font-bold tabular-nums text-purple-700">{money(r.order ? r.order.totalAmount : r.amount)}</p>
                          {r.order && <AmountCheck paid={r.amount} total={r.order.totalAmount} />}
                        </div>
                        <div className="flex gap-1.5">
                          <button type="button" onClick={() => setOpenId(r._id)} className="rounded-lg bg-purple-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-purple-700">View</button>
                          {canDelete && (
                            <button type="button" onClick={() => setOpenId(r._id)} aria-label="Delete screenshot" title="Delete (opens the screenshot first)" className="rounded-lg bg-white p-1.5 text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))
      )}

      {open && (
        <ProofLightbox
          url={open.url}
          title={open.order ? open.orderNo : 'Not linked to an order'}
          subtitle={open.customerName ? `${open.customerName}${open.customerPhone ? ` · ${open.customerPhone}` : ''}` : 'The customer uploaded it but did not place the order.'}
          paid={open.amount}
          total={open.order ? open.order.totalAmount : open.amount}
          provider={open.provider}
          paymentStatus={open.order?.paymentStatus}
          details={[
            { label: 'Uploaded', value: fullDateTime(open.uploadedAt) },
            ...(open.order
              ? [
                  { label: 'Order placed', value: fullDateTime(open.order.createdAt) },
                  { label: 'Order status', value: open.order.status === 'OutForDelivery' ? 'Out for delivery' : open.order.status },
                  { label: 'Payment', value: open.order.paymentStatus },
                ]
              : []),
            ...(open.customerPhone ? [{ label: 'Phone', value: <a className="text-purple-700 hover:underline" href={`tel:${open.customerPhone}`}>{open.customerPhone}</a> }] : []),
          ]}
          onClose={() => setOpenId('')}
          onMarkPaid={open.order && open.order.status !== 'Cancelled' && canMarkPaid() ? () => markPaid(open) : undefined}
          onDelete={canDelete ? () => del(open) : undefined}
        />
      )}

      {toast && <div className="fixed bottom-6 left-1/2 z-[90] -translate-x-1/2 anim-pop rounded-2xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white shadow-2xl">{toast}</div>}
    </div>
  );
}