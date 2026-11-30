import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ZoomIn, ZoomOut, ExternalLink, Trash2, Loader2, ShieldCheck, AlertTriangle, ImageOff, BadgeCheck, Image as ImageIcon } from 'lucide-react';
import { api, money, type DOrder } from './shared';
import { walletStyle as walletStyleSafe } from './PayQr';

// =====================================================================
// 📷 PAYMENT SCREENSHOT VIEWER (staff)
//   <ProofLightbox>       big view + details + Mark as paid + Delete
//   <OrderProofSection>   the "Payment screenshot" box inside Delivery → order details
// =====================================================================

const staffRole = () => {
  try {
    return localStorage.getItem('staffRole') || '';
  } catch {
    return '';
  }
};
export const canDeleteProofs = () => ['Manager', 'Cashier'].includes(staffRole());
export const canMarkPaid = () => ['Manager', 'Waiter', 'Cashier'].includes(staffRole());

export const fullDateTime = (d?: string | null) =>
  d
    ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
    : '—';

export function AmountCheck({ paid, total }: { paid: number; total: number }) {
  if (!(paid > 0)) return null;
  const same = Math.abs(paid - total) < 0.01;
  return same ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200">
      <ShieldCheck className="h-3 w-3" /> Matches order total
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700 ring-1 ring-inset ring-amber-200">
      <AlertTriangle className="h-3 w-3" /> QR was for {money(paid)}
    </span>
  );
}

export function ProofLightbox({
  url,
  title,
  subtitle,
  details,
  paid,
  total,
  provider,
  paymentStatus,
  onClose,
  onDelete,
  onMarkPaid,
}: {
  url: string;
  title: string;
  subtitle?: string;
  details: { label: string; value: React.ReactNode }[];
  paid?: number;
  total?: number;
  provider?: string;
  paymentStatus?: string;
  onClose: () => void;
  onDelete?: () => Promise<void>;
  onMarkPaid?: () => Promise<void>;
}) {
  const [zoom, setZoom] = useState(false);
  const [broken, setBroken] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState<'' | 'delete' | 'paid'>('');
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const run = async (kind: 'delete' | 'paid', fn?: () => Promise<void>) => {
    if (!fn) return;
    setBusy(kind);
    setErr('');
    try {
      await fn();
    } catch (e: any) {
      setErr(e?.message || 'Something went wrong.');
    } finally {
      setBusy('');
    }
  };

  const wallet = walletStyleSafe(provider || '');
  const isPaid = paymentStatus === 'Paid';

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-stretch justify-center bg-slate-950/80 p-0 backdrop-blur-sm anim-fade-in sm:items-center sm:p-6" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={`Payment screenshot ${title}`} className="flex w-full max-w-5xl flex-col overflow-hidden bg-white shadow-2xl anim-pop sm:max-h-[90vh] sm:rounded-3xl lg:flex-row">
        {/* picture */}
        <div className="relative flex min-h-[45vh] flex-1 items-center justify-center overflow-auto bg-[radial-gradient(circle_at_center,#1e1b4b_0%,#0f172a_70%)] p-4 lg:min-h-0">
          {broken ? (
            <div className="flex flex-col items-center gap-2 text-slate-300">
              <ImageOff className="h-10 w-10" />
              <p className="text-sm font-semibold">The picture could not be loaded.</p>
            </div>
          ) : (
            <img
              src={url}
              alt={`Payment screenshot for ${title}`}
              onError={() => setBroken(true)}
              onClick={() => setZoom((z) => !z)}
              className={`rounded-xl shadow-2xl transition-all duration-300 ${zoom ? 'max-h-none max-w-none cursor-zoom-out' : 'max-h-[70vh] max-w-full cursor-zoom-in object-contain lg:max-h-[80vh]'}`}
            />
          )}
          <div className="absolute left-3 top-3 flex gap-2">
            <button type="button" onClick={() => setZoom((z) => !z)} className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white ring-1 ring-white/20 backdrop-blur hover:bg-white/20">
              {zoom ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />} {zoom ? 'Fit' : 'Zoom'}
            </button>
            {/^https?:\/\//.test(url) && (
              <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-white ring-1 ring-white/20 backdrop-blur hover:bg-white/20">
                <ExternalLink className="h-4 w-4" /> Open original
              </a>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 top-3 rounded-xl bg-white/10 p-2 text-white ring-1 ring-white/20 backdrop-blur hover:bg-white/20 lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* details */}
        <aside className="flex w-full flex-col border-t border-slate-100 lg:w-[340px] lg:border-l lg:border-t-0">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-purple-500">Payment screenshot</p>
              <h3 className="truncate font-display text-xl font-bold text-slate-900">{title}</h3>
              {subtitle && <p className="truncate text-xs text-slate-500">{subtitle}</p>}
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="hidden rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 lg:block">
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {(paid != null || total != null) && (
              <div className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-100">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs font-semibold text-slate-500">Order total</span>
                  <span className="font-display text-2xl font-bold tabular-nums text-slate-900">{total != null ? money(total) : '—'}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {provider && (
                    <span className="rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ color: wallet.color, backgroundColor: wallet.soft }}>
                      {provider === 'manual' ? 'Manual payment' : provider}
                    </span>
                  )}
                  {paid != null && total != null && <AmountCheck paid={paid} total={total} />}
                </div>
                <p className="mt-3 text-[11px] leading-relaxed text-slate-500">Check the amount, the receiver name and the date on the screenshot, and that the money really arrived in your {provider && provider !== 'manual' ? provider : 'wallet / bank'} account.</p>
              </div>
            )}

            <dl className="divide-y divide-slate-100 text-sm">
              {details.map((d) => (
                <div key={d.label} className="flex items-start justify-between gap-4 py-2">
                  <dt className="shrink-0 text-slate-500">{d.label}</dt>
                  <dd className="min-w-0 text-right font-semibold text-slate-800">{d.value}</dd>
                </div>
              ))}
            </dl>
            {err && <p className="rounded-xl bg-rose-50 p-2.5 text-xs font-semibold text-rose-700">{err}</p>}
          </div>

          <div className="space-y-2 border-t border-slate-100 p-4">
            {onMarkPaid && !isPaid && (
              <button type="button" disabled={!!busy} onClick={() => run('paid', onMarkPaid)} className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-3 text-sm font-bold text-white shadow-md disabled:opacity-60">
                {busy === 'paid' ? <Loader2 className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />} Payment verified · Mark as paid
              </button>
            )}
            {isPaid && (
              <p className="flex items-center justify-center gap-2 rounded-xl bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-700 ring-1 ring-emerald-200">
                <BadgeCheck className="h-4 w-4" /> Payment marked as paid
              </p>
            )}
            {onDelete &&
              (confirmDel ? (
                <div className="rounded-xl bg-rose-50 p-3 ring-1 ring-rose-200">
                  <p className="text-xs font-semibold text-rose-800">Delete this screenshot for good? It is removed from Cloudinary and from the order. The order itself stays.</p>
                  <div className="mt-2.5 flex gap-2">
                    <button type="button" disabled={!!busy} onClick={() => run('delete', onDelete)} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60">
                      {busy === 'delete' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} Yes, delete
                    </button>
                    <button type="button" onClick={() => setConfirmDel(false)} className="flex-1 rounded-lg bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">Keep it</button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmDel(true)} className="flex w-full items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50">
                  <Trash2 className="h-4 w-4" /> Delete screenshot
                </button>
              ))}
          </div>
        </aside>
      </div>
    </div>,
    document.body
  );
}

/** "Payment screenshot" box inside Delivery → order details. */
export function OrderProofSection({ order: o }: { order: DOrder }) {
  const [open, setOpen] = useState(false);
  if (o.paymentMethod !== 'Online') return null;
  const p = o.paymentProof;

  if (!p || !p.url) {
    return (
      <section className="flex items-start gap-3 rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-200">
        <ImageOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
        <div>
          <p className="text-sm font-bold text-amber-800">No payment screenshot</p>
          <p className="text-xs text-amber-700">Check the payment in your wallet / bank app before marking it as paid.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
      <p className="mb-3 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400"><ImageIcon className="h-3.5 w-3.5" /> Payment screenshot</p>
      <div className="flex gap-4">
        <button type="button" onClick={() => setOpen(true)} className="group relative h-32 w-24 shrink-0 overflow-hidden rounded-xl bg-slate-100 ring-1 ring-slate-200 transition hover:ring-2 hover:ring-purple-400" aria-label={`View payment screenshot for ${o.orderNo}`}>
          <img src={p.url} alt="" className="h-full w-full object-cover transition group-hover:scale-105" />
          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent py-1.5 text-center text-[10px] font-bold text-white opacity-0 transition group-hover:opacity-100">View</span>
        </button>
        <div className="min-w-0 flex-1 space-y-1.5 text-sm">
          <p className="font-bold text-slate-900">Uploaded {fullDateTime(p.uploadedAt)}</p>
          <div className="flex flex-wrap gap-2">
            <AmountCheck paid={p.amount || 0} total={o.totalAmount} />
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${o.paymentStatus === 'Paid' ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : 'bg-amber-50 text-amber-700 ring-amber-200'}`}>
              {o.paymentStatus === 'Paid' ? 'Verified · paid' : 'Waiting for check'}
            </span>
          </div>
          <button type="button" onClick={() => setOpen(true)} className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-purple-700">
            <ZoomIn className="h-3.5 w-3.5" /> View screenshot
          </button>
        </div>
      </div>

      {open && (
        <ProofLightbox
          url={p.url}
          title={o.orderNo}
          subtitle={`${o.customer.name} · ${o.customer.phone}`}
          paid={p.amount || 0}
          total={o.totalAmount}
          provider={o.paymentProvider}
          paymentStatus={o.paymentStatus}
          details={[
            { label: 'Customer', value: o.customer.name },
            { label: 'Phone', value: <a className="text-purple-700 hover:underline" href={`tel:${o.customer.phone}`}>{o.customer.phone}</a> },
            { label: 'Uploaded', value: fullDateTime(p.uploadedAt) },
            { label: 'Order placed', value: fullDateTime(o.createdAt) },
            { label: 'Payment', value: o.paymentStatus },
          ]}
          onClose={() => setOpen(false)}
          onMarkPaid={
            canMarkPaid()
              ? async () => {
                  await api(`/api/delivery/orders/${o._id}/payment`, { method: 'PATCH', body: JSON.stringify({ paymentStatus: 'Paid' }) });
                }
              : undefined
          }
          onDelete={
            canDeleteProofs() && p.proofId
              ? async () => {
                  await api(`/api/delivery/payment-proofs/${p.proofId}`, { method: 'DELETE' });
                  setOpen(false);
                }
              : undefined
          }
        />
      )}
    </section>
  );
}