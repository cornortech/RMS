import React, { useEffect, useRef, useState } from 'react';
import { Loader2, QrCode, AlertTriangle, RefreshCw, UploadCloud, CheckCircle2, ImageUp, Trash2, ShieldCheck, Info } from 'lucide-react';
import { API_BASE, money } from './shared';
import { walletStyle } from './PayQr';

// =====================================================================
// 💳 ONLINE PAYMENT AT CHECKOUT (customer website)
//   Step 1  Scan the QR and pay the exact total (QR is made by the server from the cart)
//   Step 2  Upload the payment screenshot (→ Cloudinary)
//   Only after step 2 can the customer press "Place order".
// =====================================================================
export interface Proof {
  proofId: string;
  proofToken: string;
  url: string;
  amount: number;
}

interface CartBody {
  items: { menuItemId: string; quantity: number; addons: string[]; note: string }[];
  areaId: string;
  lat: number | null;
  lng: number | null;
}

const MAX_MB = 8;

export default function CheckoutPayment({
  restaurantKey,
  provider,
  hasProviders,
  cartBody,
  total,
  note,
  proof,
  onProof,
}: {
  restaurantKey: string;
  provider: string;
  hasProviders: boolean;
  cartBody: CartBody;
  total: number | null; // server-checked total (null while it is being calculated)
  note?: string;
  proof: Proof | null;
  onProof: (p: Proof | null) => void;
}) {
  // ---------- step 1: QR ----------
  const [img, setImg] = useState<string | null>(null);
  const [shown, setShown] = useState('');
  const [qrAmount, setQrAmount] = useState<number | null>(null);
  const [amountIncluded, setAmountIncluded] = useState(true);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrErr, setQrErr] = useState('');
  const [reload, setReload] = useState(0);
  const reqId = useRef(0);
  const bodyKey = JSON.stringify(cartBody);

  useEffect(() => {
    if (total == null || !hasProviders) return;
    const id = ++reqId.current;
    setQrLoading(true);
    setQrErr('');
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/online/${restaurantKey}/pay-qr`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...cartBody, provider }),
        });
        const j = await res.json();
        if (id !== reqId.current) return; // an older request finished late — ignore it
        if (!res.ok || !j.success) throw new Error(j.message || 'Could not create the QR.');
        setImg(j.image || null);
        setShown(j.providerName || provider);
        setQrAmount(typeof j.amount === 'number' ? j.amount : null);
        setAmountIncluded(j.amountIncluded !== false);
        if (!j.image) setQrErr(`${provider || 'This wallet'} QR is not available right now.`);
      } catch (e: any) {
        if (id === reqId.current) {
          setImg(null);
          setQrErr(e?.message || 'Could not load the QR. Check your internet and try again.');
        }
      } finally {
        if (id === reqId.current) setQrLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restaurantKey, provider, total, bodyKey, hasProviders, reload]);

  // ---------- step 2: screenshot ----------
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [localPreview, setLocalPreview] = useState('');
  const [upErr, setUpErr] = useState('');
  const [staleMsg, setStaleMsg] = useState('');
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const payAmount = total ?? qrAmount ?? 0;

  // Total changed after the screenshot was uploaded → that screenshot is for the wrong amount
  useEffect(() => {
    if (proof && total != null && proof.amount > 0 && Math.abs(proof.amount - total) > 0.01) {
      setStaleMsg(`Your total changed from ${money(proof.amount)} to ${money(total)}. Please pay ${money(total)} and upload a new screenshot.`);
      removeProof(proof, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  useEffect(() => () => { if (localPreview) URL.revokeObjectURL(localPreview); }, [localPreview]);

  const removeProof = async (p: Proof | null = proof, silent = false) => {
    onProof(null);
    setLocalPreview('');
    if (!silent) setStaleMsg('');
    if (!p) return;
    try {
      await fetch(`${API_BASE}/api/online/${restaurantKey}/payment-proof/${p.proofId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proofToken: p.proofToken }),
      });
    } catch {
      /* not important — an unused screenshot just stays "not linked" for the staff */
    }
  };

  const pick = (file?: File | null) => {
    setUpErr('');
    if (!file) return;
    if (!/^image\//.test(file.type)) return setUpErr('Please choose a picture (screenshot) — JPG, PNG or WebP.');
    if (file.size > MAX_MB * 1024 * 1024) return setUpErr(`This picture is too big. Please use one under ${MAX_MB} MB.`);
    if (total == null) return setUpErr('Please wait — your total is still being calculated.');
    const old = proof;
    const preview = URL.createObjectURL(file);
    setLocalPreview(preview);
    setUploading(true);
    setProgress(0);
    setStaleMsg('');

    const fd = new FormData();
    fd.append('screenshot', file);
    fd.append('provider', provider || '');
    fd.append('amount', String(total));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/online/${restaurantKey}/payment-proof`);
    xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      setUploading(false);
      let j: any = {};
      try { j = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && j.success) {
        onProof({ proofId: j.data.proofId, proofToken: j.data.proofToken, url: j.data.url, amount: j.data.amount || total });
        if (old) removeProof(old, true); // replaced → remove the old one
      } else {
        setLocalPreview('');
        setUpErr(j.message || 'Could not upload the screenshot. Please try again.');
      }
    };
    xhr.onerror = () => {
      setUploading(false);
      setLocalPreview('');
      setUpErr('No internet connection. Please try again.');
    };
    xhr.send(fd);
  };

  const st = walletStyle(shown || provider);
  const done = !!proof && !uploading;
  const previewSrc = localPreview || proof?.url || '';

  return (
    <div className="space-y-3">
      {/* progress line: 1 Pay → 2 Upload → ready */}
      <ol className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider">
        <Step n={1} label="Pay" active={!done} done={done} />
        <span className={`h-px flex-1 ${done ? 'bg-emerald-300' : 'bg-stone-200'}`} />
        <Step n={2} label="Upload proof" active={!done} done={done} />
        <span className={`h-px flex-1 ${done ? 'bg-emerald-300' : 'bg-stone-200'}`} />
        <Step n={3} label="Place order" active={done} done={false} />
      </ol>

      {/* ---------- STEP 1 · QR ---------- */}
      <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-stone-200">
        <div className="flex items-center justify-between gap-2 border-b border-stone-100 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-extrabold text-stone-900">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-purple-600 text-[11px] text-white">1</span>
            Scan &amp; pay
          </p>
          <span className="oo-display text-lg font-extrabold tabular-nums text-stone-900">{total == null ? '…' : money(payAmount)}</span>
        </div>

        {hasProviders ? (
          <div className="p-4 text-center">
            <p className="mb-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-extrabold uppercase tracking-widest" style={{ color: st.color, backgroundColor: st.soft }}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: st.color }} /> Scan with {shown || provider}
            </p>
            <div
              className="relative mx-auto flex aspect-square w-full max-w-[15rem] items-center justify-center rounded-2xl bg-white p-3"
              style={{ boxShadow: `0 0 0 3px ${st.color}26, 0 10px 30px -12px ${st.color}55` }}
              aria-live="polite"
              aria-busy={qrLoading}
            >
              {qrLoading || total == null ? (
                <div className="flex flex-col items-center gap-2">
                  <Loader2 className="h-8 w-8 animate-spin" style={{ color: st.color }} />
                  <span className="text-xs font-semibold text-stone-500">Creating {provider} QR…</span>
                </div>
              ) : img ? (
                <img src={img} alt={`${shown || provider} payment QR`} className="h-full w-full rounded-xl object-contain" />
              ) : (
                <div className="flex flex-col items-center gap-2 px-4">
                  <AlertTriangle className="h-8 w-8 text-amber-500" />
                  <p className="text-xs font-semibold text-amber-800">{qrErr || 'QR is not available right now.'}</p>
                  <button type="button" onClick={() => setReload((k) => k + 1)} className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-3 py-1.5 text-[11px] font-bold text-amber-800 ring-1 ring-inset ring-amber-200 hover:bg-amber-100">
                    <RefreshCw className="h-3 w-3" /> Try again
                  </button>
                </div>
              )}
            </div>
            {img && !amountIncluded ? (
              <p className="mt-3 rounded-xl bg-amber-50 p-3 text-left text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
                This QR does not include the amount. After scanning, please type <b>{money(payAmount)}</b>.
              </p>
            ) : (
              <p className="mt-2.5 text-xs text-stone-500">The amount is already filled in. Scan, pay, then take a screenshot of the success screen.</p>
            )}
          </div>
        ) : (
          <div className="flex items-start gap-2.5 p-4 text-sm text-stone-600">
            <QrCode className="mt-0.5 h-4 w-4 shrink-0 text-purple-500" />
            <p>{note || 'Pay the restaurant using the details they gave you, then upload the payment screenshot below.'}</p>
          </div>
        )}
        {hasProviders && note && <p className="border-t border-stone-100 px-4 py-3 text-xs text-stone-600">{note}</p>}
      </div>

      {/* ---------- STEP 2 · SCREENSHOT ---------- */}
      <div className={`overflow-hidden rounded-2xl ring-1 transition ${done ? 'bg-emerald-50/60 ring-emerald-200' : 'bg-white ring-stone-200'}`}>
        <div className="flex items-center justify-between gap-2 border-b border-stone-100 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-extrabold text-stone-900">
            <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] text-white ${done ? 'bg-emerald-500' : 'bg-purple-600'}`}>
              {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : 2}
            </span>
            Upload payment screenshot <span className="text-rose-500">*</span>
          </p>
          {done && <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-extrabold text-emerald-700">Attached</span>}
        </div>

        <div className="p-4">
          {staleMsg && (
            <p className="mb-3 flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
              <Info className="mt-0.5 h-4 w-4 shrink-0" /> {staleMsg}
            </p>
          )}

          {previewSrc ? (
            <div className="flex items-center gap-4">
              <div className="relative h-28 w-20 shrink-0 overflow-hidden rounded-xl bg-stone-100 ring-1 ring-stone-200">
                <img src={previewSrc} alt="Your payment screenshot" className="h-full w-full object-cover" />
                {uploading && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-white/80">
                    <Loader2 className="h-5 w-5 animate-spin text-purple-600" />
                    <span className="text-[10px] font-extrabold tabular-nums text-purple-700">{progress}%</span>
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                {uploading ? (
                  <>
                    <p className="text-sm font-bold text-stone-800">Uploading screenshot…</p>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                      <div className="h-full rounded-full bg-purple-500 transition-all" style={{ width: `${progress}%` }} />
                    </div>
                  </>
                ) : (
                  <>
                    <p className="flex items-center gap-1.5 text-sm font-extrabold text-emerald-700"><ShieldCheck className="h-4 w-4" /> Screenshot received</p>
                    <p className="mt-0.5 text-xs text-stone-500">For {money(proof?.amount ?? payAmount)}. The restaurant will check it before cooking.</p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-purple-700 ring-1 ring-purple-200 hover:bg-purple-50">
                        <ImageUp className="h-3.5 w-3.5" /> Replace
                      </button>
                      <button type="button" onClick={() => removeProof()} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50">
                        <Trash2 className="h-3.5 w-3.5" /> Remove
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}
              className={`flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-7 text-center transition ${
                drag ? 'border-purple-500 bg-purple-50' : 'border-stone-300 bg-stone-50/60 hover:border-purple-400 hover:bg-purple-50/50'
              }`}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-purple-600 shadow-sm ring-1 ring-purple-100">
                <UploadCloud className="h-6 w-6" />
              </span>
              <span className="text-sm font-extrabold text-stone-800">Tap to upload your payment screenshot</span>
              <span className="text-xs text-stone-500">The success screen from {provider || 'your wallet'} · JPG, PNG or WebP · max {MAX_MB} MB</span>
            </button>
          )}

          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }}
          />
          {upErr && (
            <p className="mt-3 flex items-start gap-2 rounded-xl bg-rose-50 p-2.5 text-xs font-semibold text-rose-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {upErr}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Step({ n, label, active, done }: { n: number; label: string; active: boolean; done: boolean }) {
  return (
    <li className={`flex items-center gap-1.5 ${done ? 'text-emerald-600' : active ? 'text-purple-700' : 'text-stone-400'}`}>
      <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${done ? 'bg-emerald-500 text-white' : active ? 'bg-purple-600 text-white' : 'bg-stone-200 text-stone-500'}`}>
        {done ? '✓' : n}
      </span>
      {label}
    </li>
  );
}