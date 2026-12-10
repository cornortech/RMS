import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, ShieldCheck, CheckCircle2, AlertCircle, RotateCcw, Save, LayoutDashboard, Settings as SettingsIcon, EyeOff } from 'lucide-react';
import { MENU_GROUPS, ROLE_PAGES } from './FeatureSettings';

// =====================================================================
// 🛡️ SUPER ADMIN → open a restaurant → "Pages & features"
//   Choose which pages THIS restaurant may use.
//   OFF here → hidden from that restaurant's sidebar, and its own
//   Settings → Features shows it as "Locked" (it cannot turn it on).
//   ON here  → the restaurant can still hide it itself in Settings → Features.
//   Dashboard and Settings are always available.
// =====================================================================
const API = (import.meta.env.VITE_API_URL || 'https://rms-elhj.onrender.com').trim().replace(/\/+$/, '');

const authHeader = (): Record<string, string> => {
  try {
    const t = localStorage.getItem('token') || localStorage.getItem('authToken') || localStorage.getItem('accessToken') || sessionStorage.getItem('token') || '';
    return t ? { Authorization: `Bearer ${t}` } : {};
  } catch {
    return {};
  }
};

const ALL_KEYS = MENU_GROUPS.flatMap((g) => g.pages.map((p) => p.key));

export default function AdminPageAccess({ restaurantId, restaurantName }: { restaurantId: string; restaurantName: string }) {
  const [saved, setSaved] = useState<string[] | null>(null); // what is saved on the server
  const [draft, setDraft] = useState<string[]>([]); // what the admin is choosing now
  const [ownHidden, setOwnHidden] = useState<string[]>([]); // pages the restaurant hid itself (info only)
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMsg(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/features/admin/${encodeURIComponent(restaurantId)}`, { headers: { ...authHeader() } });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.message || 'Could not load page access.');
        if (!alive) return;
        const list: string[] = json.data?.adminDisabledPages || [];
        setSaved(list);
        setDraft(list);
        setOwnHidden(json.data?.hiddenPages || []);
      } catch (e: any) {
        if (alive) setMsg({ ok: false, text: e.message || 'Could not load page access.' });
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [restaurantId]);

  const dirty = useMemo(() => !!saved && (saved.length !== draft.length || saved.some((k) => !draft.includes(k))), [saved, draft]);
  const enabledCount = ALL_KEYS.filter((k) => !draft.includes(k)).length;

  // A staff role with no page left would open to an empty screen
  const emptyRoles = Object.entries(ROLE_PAGES)
    .filter(([, pages]) => !pages.some((p) => p === 'dashboard' || p === 'settings') && pages.every((p) => draft.includes(p) || ownHidden.includes(p)))
    .map(([role]) => role);

  const toggle = (key: string) => {
    setMsg(null);
    setDraft((d) => (d.includes(key) ? d.filter((k) => k !== key) : [...d, key]));
  };

  const save = async () => {
    if (emptyRoles.length) {
      setMsg({ ok: false, text: `${emptyRoles.join(', ')} would have no pages left. Keep at least one of their pages ON.` });
      return;
    }
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch(`${API}/api/features/admin/${encodeURIComponent(restaurantId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-RMS-Online-Only': '1', ...authHeader() },
        body: JSON.stringify({ adminDisabledPages: draft }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.message || 'Could not save.');
      const list: string[] = json.data?.adminDisabledPages || [];
      setSaved(list);
      setDraft(list);
      setOwnHidden(json.data?.hiddenPages || ownHidden);
      setMsg({ ok: true, text: `Saved. ${restaurantName}'s sidebar is updated now.` });
    } catch (e: any) {
      setMsg({ ok: false, text: e.message || 'Could not save.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xs" id="admin-page-access">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-4">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-500/25">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-lg font-bold tracking-tight text-slate-900">Pages &amp; features</h3>
            <p className="mt-0.5 max-w-xl text-sm text-slate-500">
              Choose which pages <b className="text-slate-700">{restaurantName}</b> can use. Pages turned OFF here are hidden from their sidebar and locked in their Settings → Features.
            </p>
            {!loading && saved && (
              <div className="mt-2.5 flex items-center gap-2">
                <div className="h-1.5 w-32 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-purple-600 transition-all" style={{ width: `${(enabledCount / ALL_KEYS.length) * 100}%` }} />
                </div>
                <span className="text-xs font-bold text-slate-500">{enabledCount} of {ALL_KEYS.length} pages allowed</span>
              </div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={() => { setDraft([]); setMsg(null); }}
            disabled={loading || saving || draft.length === 0}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Allow all
          </button>
          <button
            type="button"
            onClick={save}
            disabled={loading || saving || !dirty}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-purple-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-purple-600/25 transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {dirty ? 'Save changes' : 'Saved'}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-10 text-purple-500">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : saved ? (
        <div className="mt-6 space-y-5">
          {/* always available */}
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-bold uppercase tracking-wider text-slate-400">Always on:</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-600"><LayoutDashboard className="h-3.5 w-3.5" /> Dashboard</span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-600"><SettingsIcon className="h-3.5 w-3.5" /> Settings</span>
          </div>

          {MENU_GROUPS.map((g) => (
            <div key={g.title}>
              <p className="mb-2 text-[10px] font-extrabold uppercase tracking-[0.2em] text-slate-400">{g.title}</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {g.pages.map((p) => {
                  const on = !draft.includes(p.key);
                  const changed = saved.includes(p.key) !== draft.includes(p.key);
                  const hiddenByRestaurant = on && ownHidden.includes(p.key);
                  const Icon = p.icon;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`${p.name}: ${on ? 'allowed' : 'turned off'}`}
                      disabled={saving}
                      onClick={() => toggle(p.key)}
                      className={`relative flex cursor-pointer items-center gap-3 rounded-2xl border p-3 text-left transition-all disabled:cursor-wait ${
                        on ? 'border-purple-200 bg-purple-50/50 hover:border-purple-300' : 'border-slate-200 bg-slate-50 hover:border-slate-300'
                      } ${changed ? 'ring-2 ring-amber-300 ring-offset-1' : ''}`}
                    >
                      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${on ? 'bg-white text-purple-600 ring-1 ring-purple-100' : 'bg-slate-200/70 text-slate-400'}`}>
                        <Icon className="h-[18px] w-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm font-bold ${on ? 'text-slate-900' : 'text-slate-400 line-through decoration-slate-300'}`}>{p.name}</span>
                        <span className="flex items-center gap-1 truncate text-[11px] text-slate-500">
                          {hiddenByRestaurant ? (
                            <>
                              <EyeOff className="h-3 w-3 shrink-0" /> Hidden by the restaurant itself
                            </>
                          ) : (
                            p.info
                          )}
                        </span>
                      </span>
                      <span className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors ${on ? 'bg-purple-600' : 'bg-slate-300'}`}>
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-1'}`} />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {dirty && <p className="text-xs font-semibold text-amber-700">You have unsaved changes (outlined in yellow). Press “Save changes”.</p>}
        </div>
      ) : null}

      {msg && (
        <p className={`mt-4 flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
          {msg.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          {msg.text}
        </p>
      )}
    </section>
  );
}