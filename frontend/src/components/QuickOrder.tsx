import React, { useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import CreateOrder from './CreateOrder';
import CreateBill from './CreateBill';

// =====================================================================
// 🛒 CREATE ORDER  (quick page)
//   Opens the order screen straight away — no need to pick a table or a
//   customer first. It is the SAME order screen as in "Tables & Orders"
//   (Menu, New Order, table / customer, note, paid or not, "Place & bill").
//   After an order is placed the screen is cleared for the next order.
// =====================================================================
const BILL_ROLES = ['Manager', 'Cashier'];

type Lang = 'en' | 'ne';

export default function QuickOrder({ lang = 'en' as Lang }: { lang?: Lang }) {
  const canBill = (() => {
    try {
      return BILL_ROLES.includes(localStorage.getItem('staffRole') || '');
    } catch {
      return false;
    }
  })();

  const [screenKey, setScreenKey] = useState(0); // new key = a fresh, empty order screen
  const [billOrder, setBillOrder] = useState<any>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const flash = (ok: boolean, text: string) => {
    setToast({ ok, text });
    window.setTimeout(() => setToast(null), 3200);
  };

  // Clear the screen for the next order
  const fresh = () => {
    setScreenKey((k) => k + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 💳 "Place & bill" → the bill window closed
  const billClosed = (billed: boolean, how?: 'cancelled') => {
    const o = billOrder;
    setBillOrder(null);
    if (how === 'cancelled') {
      flash(true, 'Bill cancelled. It is kept in Billing & VAT Audit.');
    } else if (billed) {
      const cooking = o && ['Pending', 'Preparing'].includes(o.orderStatus);
      flash(true, cooking ? 'Bill created. The kitchen is still cooking this order.' : 'Bill created.');
    } else {
      flash(true, 'Order saved. You can bill it later from Tables & Orders or Create Bill.');
    }
    fresh();
  };

  return (
    <div className="space-y-4" id="quick-order">
      <div key={`quick-${screenKey}`}>
        <CreateOrder
          canBill={canBill}
          onDone={(_o, mode) => {
            flash(true, mode === 'updated' ? 'Order updated.' : 'Order placed and sent to the kitchen.');
            fresh();
          }}
          onBill={(o) => setBillOrder(o)}
        />
      </div>

      {/* The full Create Bill window (opens as a pop-up) */}
      {billOrder && (
        <div hidden>
          <CreateBill lang={lang} embedOrder={billOrder} onEmbedClose={billClosed} />
        </div>
      )}

      {toast && (
        <div
          role="status"
          className={`fixed right-5 top-5 z-[140] flex max-w-sm items-center gap-2.5 rounded-xl px-4 py-3 text-sm font-semibold text-white shadow-2xl ${
            toast.ok ? 'bg-emerald-600' : 'bg-rose-600'
          }`}
        >
          {toast.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />} {toast.text}
        </div>
      )}
    </div>
  );
}