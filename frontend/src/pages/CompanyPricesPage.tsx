import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { IonContent, IonHeader, IonPage, IonToolbar } from '@ionic/react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { invoicesService, type PriceBoardProduct } from '../services/invoices.service';
import { productsService } from '../services/products.service';
import { MoneyTextInput } from '../components/ui/AmountInput';
import { useNotification } from '../context/NotificationContext';
import { apiErrorMessage } from '../services/invoices.service';
import { formatToman, num, parseDecimal } from '../lib/format';
import { formatJalaliIso } from '../lib/jalali';
import { sellFromBase } from '../lib/packPrice';
import {
  buyBaseOf,
  effectivePct,
  kgOf,
  recomputeAgency,
  recomputeTiers,
  riseOf,
  rowOf,
  type PriceDraft,
  type PricingGlobals,
  type RoundDir,
  type TierLock,
  basePerKgOf,
} from '../lib/priceBoardQuote';

const field = 'w-full rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-bold';
const DEFAULT_GAP = 5000;

export const CompanyPricesPage: React.FC = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const company = params.get('company') || '';
  const { showNotification } = useNotification();
  const [active, setActive] = useState('');
  const [companies, setCompanies] = useState<string[]>([]);
  const [products, setProducts] = useState<PriceBoardProduct[]>([]);
  const [draft, setDraft] = useState<Record<string, PriceDraft>>({});
  const [tierLock, setTierLock] = useState<Record<string, TierLock>>({});
  const [agencyLock, setAgencyLock] = useState<Set<string>>(new Set());

  const [globalProfitPct, setGlobalProfitPct] = useState('');
  const [retailPct, setRetailPct] = useState('');
  const [superPct, setSuperPct] = useState('');
  const [wholePct, setWholePct] = useState('');
  const [basePlain, setBasePlain] = useState('');
  const [marginPlain, setMarginPlain] = useState('');
  const [gapPlain, setGapPlain] = useState(String(DEFAULT_GAP));
  const [roundStep, setRoundStep] = useState(1000);
  const [roundDir, setRoundDir] = useState<RoundDir>('near');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const globals = useMemo<PricingGlobals>(
    () => ({
      basePlain,
      marginPlain,
      globalProfitPct,
      retailPct,
      superPct,
      wholePct,
      roundStep,
      roundDir,
      gapPlain,
    }),
    [basePlain, marginPlain, globalProfitPct, retailPct, superPct, wholePct, roundStep, roundDir, gapPlain],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const board = await invoicesService.priceBoard(company);
      setCompanies(board.companies);
      setActive(board.company);
      setProducts(board.products);
      setDraft(Object.fromEntries(board.products.map((p) => [p.productId, rowOf(p)])));
      setTierLock({});
      setAgencyLock(new Set());
    } catch (error) {
      showNotification({ title: 'قیمت‌ها', message: apiErrorMessage(error, 'لیست قیمت خوانده نشد'), type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [company, showNotification]);

  useEffect(() => {
    void load();
  }, [load]);

  const pick = (name: string) => navigate(name ? `/prices?company=${encodeURIComponent(name)}` : '/prices');

  /** Live tier prices when base / profit / percent knobs move. */
  useEffect(() => {
    if (!products.length || loading) return;
    setDraft((prev) => {
      const next = { ...prev };
      for (const p of products) {
        const row = next[p.productId] || rowOf(p);
        const lock = tierLock[p.productId] || {};
        next[p.productId] = recomputeTiers(p, row, globals, lock);
      }
      return next;
    });
  }, [products, loading, globals, tierLock]);

  /** Live agency base from gap (until user edits one product's agency fields). */
  useEffect(() => {
    if (!products.length || loading) return;
    setDraft((prev) => {
      const next = { ...prev };
      for (const p of products) {
        if (agencyLock.has(p.productId)) continue;
        const row = next[p.productId] || rowOf(p);
        next[p.productId] = recomputeAgency(p, row, globals);
      }
      return next;
    });
  }, [products, loading, gapPlain, roundStep, roundDir, globals, agencyLock]);

  const lockTier = (id: string, key: keyof TierLock) => {
    setTierLock((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), [key]: true },
    }));
  };

  const resetAuto = (id: string) => {
    setTierLock((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setAgencyLock((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setDraft((prev) => {
      const p = products.find((x) => x.productId === id);
      if (!p) return prev;
      const row = prev[id] || rowOf(p);
      return { ...prev, [id]: recomputeAgency(p, recomputeTiers(p, row, globals, {}), globals) };
    });
  };

  const setPrice = (id: string, key: keyof PriceDraft, plain: string) => {
    const n = Math.max(0, Math.round(Number(plain) || 0));
    if (key === 'agencyGap' || key === 'agencyBase') {
      setAgencyLock((s) => new Set(s).add(id));
    }
    if (key === 'retail' || key === 'supermarket' || key === 'wholesale') {
      lockTier(id, key);
    }
    setDraft((prev) => {
      const product = products.find((p) => p.productId === id);
      const buy = product ? buyBaseOf(product) : 0;
      const row = prev[id] || {
        retail: 0,
        supermarket: 0,
        wholesale: 0,
        agencyGap: 0,
        agencyBase: 0,
        feePerKg: 0,
        feePerPack: 0,
        kiloBase: 0,
      };
      let nextRow: PriceDraft = row;
      if (key === 'agencyGap') {
        nextRow = { ...row, agencyGap: n, agencyBase: buy > 0 ? buy + n : row.agencyBase };
      } else if (key === 'agencyBase') {
        nextRow = { ...row, agencyBase: n, agencyGap: buy > 0 ? Math.max(0, n - buy) : row.agencyGap };
      } else if (key === 'retail' || key === 'supermarket' || key === 'wholesale') {
        nextRow = { ...row, [key]: n };
      } else {
        nextRow = { ...row, [key]: n };
        if (product && (key === 'feePerKg' || key === 'feePerPack' || key === 'kiloBase')) {
          const lock = tierLock[id] || {};
          nextRow = recomputeTiers(product, nextRow, globals, lock);
        }
      }
      return { ...prev, [id]: nextRow };
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      const items = products.map((p) => {
        const row = draft[p.productId] || rowOf(p);
        const kg = kgOf(p);
        const buy = buyBaseOf(p);
        return {
          productId: p.productId,
          retail: row.retail,
          supermarket: row.supermarket,
          wholesale: row.wholesale,
          agencyBasePrice: row.agencyBase,
          agencyGap: row.agencyGap,
          commissionAmount: row.feePerKg,
          commissionUnit: 'kg' as const,
          packageFee: row.feePerPack,
          basePerKg: row.kiloBase || (kg > 0 && buy > 0 ? Math.round(buy / kg) : buy),
        };
      });
      const result = await productsService.applyChannelPrices(items);
      setProducts((list) =>
        list.map((p) => {
          const row = draft[p.productId] || rowOf(p);
          const kg = kgOf(p);
          const buy = buyBaseOf(p);
          return {
            ...p,
            retail: row.retail,
            supermarket: row.supermarket,
            wholesale: row.wholesale,
            agencyBasePrice: row.agencyBase,
            agencyGap: row.agencyGap,
            commissionAmount: row.feePerKg,
            commissionUnit: 'kg' as const,
            packageFee: row.feePerPack,
            basePerKg: row.kiloBase || (kg > 0 && buy > 0 ? Math.round(buy / kg) : buy),
          };
        }),
      );
      showNotification({
        title: 'قیمت فروش ثبت شد',
        message: `${result.modified.toLocaleString('fa-IR')} کالا به‌روز شد — بدون رفرش صفحه.`,
        type: 'success',
      });
      window.dispatchEvent(new Event('ario-prices-applied'));
    } catch (error) {
      showNotification({ title: 'ثبت نشد', message: apiErrorMessage(error, 'قیمت‌ها ذخیره نشد'), type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const hasAnyPct =
    globalProfitPct.trim() !== '' || retailPct.trim() !== '' || superPct.trim() !== '' || wholePct.trim() !== '';

  return (
    <IonPage>
      <IonHeader className="ion-no-border">
        <IonToolbar className="bg-white/90 backdrop-blur-md px-3 py-2 border-b border-sky-100">
          <div className="flex items-center gap-2">
            <button onClick={() => navigate(-1)} className="p-2 rounded-2xl bg-sky-50 text-sky-700" title="بازگشت">
              <ArrowRight className="w-5 h-5" />
            </button>
            <div>
              <h1 className="text-sm font-bold text-slate-800">تعیین قیمت</h1>
              <p className="text-[10px] text-slate-400">قیمت پایه + سود — محاسبهٔ لحظه‌ای روی هر کالا</p>
            </div>
          </div>
        </IonToolbar>
      </IonHeader>
      <IonContent className="bg-slate-50">
        <div className="p-3 max-w-md mx-auto space-y-3 pb-28">
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {companies.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => pick(name)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap ${active === name ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 border border-slate-200'}`}
              >
                {name}
              </button>
            ))}
          </div>

          {!company && <p className="text-xs text-slate-500 leading-6">شرکت را انتخاب کنید تا کالاها و آخرین فاکتور خریدشان بیاید.</p>}
          {company && loading && <p className="text-xs text-slate-400">در حال خواندن قیمت‌ها…</p>}

          {company && !loading && (
            <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-2.5 text-[10px] text-emerald-900 leading-5">
              با تغییر <b>قیمت پایه</b> یا <b>سود ٪</b>، قیمت تکی / سوپرمارکت / عمده روی کارت هر کالا <b>همان لحظه</b> عوض می‌شود. اگر روی یک قیمت دستی بنویسید، همان قلم قفل می‌ماند تا «محاسبه خودکار» را بزنید.
            </div>
          )}

          {company && !loading && (
            <div className="rounded-2xl bg-white border border-amber-100 p-3 space-y-2">
              <p className="text-[11px] font-bold text-amber-900">قیمت پایه نمایندگی (کارخانه)</p>
              <p className="text-[10px] text-slate-500 leading-5">اختلاف با آخرین خرید — بلافاصله روی همه کالاها (تا وقتی دستی عوض نکرده باشید).</p>
              <label className="text-[10px] text-slate-500 space-y-1 block">
                <span>اختلاف با آخرین خرید (تومان)</span>
                <MoneyTextInput className={field} value={Number(gapPlain) || 0} onChange={setGapPlain} />
              </label>
            </div>
          )}

          {company && !loading && (
            <div className="rounded-2xl bg-white border border-violet-100 p-3 space-y-2">
              <p className="text-[11px] font-bold text-violet-900">قیمت پایه و سود فروش فروشگاه</p>
              <label className="text-[10px] text-slate-600 space-y-1 block">
                <span>قیمت پایه هر کیلو (تومان) — خالی = آخرین خرید هر کالا</span>
                <div className="flex items-center gap-1">
                  <MoneyTextInput className={field} value={Number(basePlain) || 0} onChange={setBasePlain} />
                  <span className="text-[10px] text-slate-400 shrink-0">تومان / کیلو</span>
                </div>
              </label>
              <label className="text-[10px] text-violet-800 space-y-1 block bg-violet-50 rounded-xl p-2 border border-violet-100">
                <span className="font-bold">سود کلی ٪ (پیش‌فرض هر سه سطح)</span>
                <input
                  className={field}
                  inputMode="decimal"
                  placeholder="مثلاً ۱۲"
                  value={globalProfitPct}
                  onChange={(e) => setGlobalProfitPct(e.target.value)}
                />
                <span className="block text-[9px] text-violet-600">اگر زیر، درصد جدا برای تکی/سوپر/عمده بگذارید؛ همان سطح اولویت دارد.</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="text-[10px] text-slate-500 space-y-1">
                  <span>تکی ٪</span>
                  <input className={field} inputMode="decimal" value={retailPct} onChange={(e) => setRetailPct(e.target.value)} />
                </label>
                <label className="text-[10px] text-slate-500 space-y-1">
                  <span>سوپر ٪</span>
                  <input className={field} inputMode="decimal" value={superPct} onChange={(e) => setSuperPct(e.target.value)} />
                </label>
                <label className="text-[10px] text-slate-500 space-y-1">
                  <span>عمده ٪</span>
                  <input className={field} inputMode="decimal" value={wholePct} onChange={(e) => setWholePct(e.target.value)} />
                </label>
              </div>
              <div className="space-y-1.5">
                <p className="text-[10px] font-bold text-slate-600">رند</p>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      [1, 'بدون'],
                      [500, '۵۰۰'],
                      [1000, '۱۰۰۰'],
                    ] as const
                  ).map(([step, label]) => (
                    <button
                      key={step}
                      type="button"
                      onClick={() => setRoundStep(step)}
                      className={`py-2 rounded-xl text-[10px] font-bold border ${roundStep === step ? 'bg-slate-800 text-white border-slate-800' : 'bg-slate-50 text-slate-600 border-slate-200'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      ['down', 'پایین'],
                      ['near', 'نزدیک'],
                      ['up', 'بالا'],
                    ] as const
                  ).map(([dir, label]) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setRoundDir(dir)}
                      className={`py-2 rounded-xl text-[10px] font-bold border ${roundDir === dir ? 'bg-violet-700 text-white border-violet-700' : 'bg-slate-50 text-slate-600 border-slate-200'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <label className="text-[10px] text-slate-500 space-y-1 block">
                <span>سود ثابت هر بسته (تومان، روی هر کیلو پخش می‌شود)</span>
                <MoneyTextInput className={field} value={Number(marginPlain) || 0} onChange={setMarginPlain} />
              </label>
              {hasAnyPct && (
                <p className="text-[10px] text-violet-700 font-bold">
                  فرمول: (قیمت پایه کیلو + کارمزد) × (۱ + سود٪) + سود ثابت بسته → قیمت {num(products.length)} کالا به‌روز است.
                </p>
              )}
            </div>
          )}

          {company && !loading && products.length === 0 && (
            <p className="text-xs text-slate-500 leading-6">برای این شرکت کالایی پیدا نشد.</p>
          )}

          {products.map((p) => {
            const row = draft[p.productId] || rowOf(p);
            const buy = buyBaseOf(p);
            const kg = kgOf(p);
            const perKg = (amount: number) => (kg > 0 && amount > 0 ? Math.round(amount / kg) : 0);
            const buyPerKg = kg > 0 && buy > 0 ? buy / kg : buy;
            const basePerKg = basePerKgOf(p, row, globals);
            const perKgFee = (row.feePerKg || 0) + (kg > 0 ? (row.feePerPack || 0) / kg : row.feePerPack || 0);
            const rPctLive = effectivePct(retailPct, globalProfitPct);
            const preview =
              basePerKg > 0 && rPctLive !== null
                ? sellFromBase({
                    basePerKg,
                    feePerKg: row.feePerKg,
                    feePerPack: row.feePerPack,
                    percent: rPctLive,
                    kg,
                    marginPerPack: Math.max(0, Math.round(parseDecimal(marginPlain) || 0)),
                  })
                : null;
            const profit = row.agencyBase > 0 && buy > 0 ? row.agencyBase - buy : 0;
            const lock = tierLock[p.productId] || {};
            const tierProfit = (v: number) => (buy > 0 && v > 0 ? v - buy : null);
            const tierProfitText = (label: string, v: number) => {
              const t = tierProfit(v);
              if (t === null) return null;
              return (
                <span key={label} className={`font-bold ${t >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                  {label} {t >= 0 ? '+' : '−'}
                  {formatToman(Math.abs(t))}
                </span>
              );
            };
            const kiloLine = (amount: number) => (perKg(amount) > 0 ? `هر کیلو ${formatToman(perKg(amount))}` : kg > 0 ? '' : 'وزن هر واحد نیست');

            return (
              <article key={p.productId} className="rounded-2xl bg-white border border-slate-200 p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-slate-800">{p.name}</h2>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {p.category} · هر {p.unit}
                      {kg > 0 ? ` · ${num(kg, 2)} کیلو` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => resetAuto(p.productId)}
                    className="shrink-0 p-2 rounded-xl bg-slate-100 text-slate-600"
                    title="محاسبه خودکار دوباره"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex justify-between gap-2 text-[10px]">
                  <span className="text-slate-500">
                    آخرین خرید: <b className="text-slate-800">{buy > 0 ? formatToman(buy) : 'ندارد'}</b>
                  </span>
                  <span className="text-slate-500">
                    پایه کیلو: <b className="font-mono text-violet-800">{basePerKg > 0 ? formatToman(Math.round(basePerKg)) : '—'}</b>
                  </span>
                </div>
                {p.lastPurchase ? (
                  <p className="text-[10px] text-sky-800 bg-sky-50 rounded-xl px-2 py-1.5">
                    فاکتور {p.lastPurchase.invoiceNumber} · {formatJalaliIso(p.lastPurchase.invoiceDate)}
                  </p>
                ) : (
                  <p className="text-[10px] text-amber-700">فاکتور خریدی ثبت نشده — قیمت پایه را دستی بگذارید.</p>
                )}
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-amber-50/80 p-2">
                  <label className="text-[10px] text-slate-500 space-y-1">
                    <span>اختلاف نمایندگی</span>
                    <MoneyTextInput className={field} value={row.agencyGap} onChange={(v) => setPrice(p.productId, 'agencyGap', v)} />
                  </label>
                  <label className="text-[10px] text-slate-500 space-y-1">
                    <span>قیمت پایه نمایندگی</span>
                    <MoneyTextInput className={field} value={row.agencyBase} onChange={(v) => setPrice(p.productId, 'agencyBase', v)} />
                  </label>
                  {row.agencyBase > 0 && buy > 0 && (
                    <p className={`col-span-2 text-[10px] font-bold ${profit >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                      سود کارخانه {formatToman(profit)} / {p.unit}
                    </p>
                  )}
                </div>
                <div className="rounded-xl border border-slate-100 p-2 space-y-2">
                  <span className="text-[11px] font-bold text-slate-700">کارمزد و پایه این کالا</span>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[10px] text-slate-500 space-y-1">
                      <span>کارمزد هر کیلو</span>
                      <MoneyTextInput className={field} value={row.feePerKg} onChange={(v) => setPrice(p.productId, 'feePerKg', v)} />
                    </label>
                    <label className="text-[10px] text-slate-500 space-y-1">
                      <span>کارمزد هر {p.unit || 'بسته'}</span>
                      <MoneyTextInput className={field} value={row.feePerPack} onChange={(v) => setPrice(p.productId, 'feePerPack', v)} />
                    </label>
                  </div>
                  <label className="text-[10px] text-slate-500 space-y-1 block">
                    <span>قیمت پایه هر کیلو (این کالا)</span>
                    <MoneyTextInput
                      className={field}
                      value={row.kiloBase > 0 ? row.kiloBase : Math.round(buyPerKg) || 0}
                      onChange={(v) => setPrice(p.productId, 'kiloBase', v)}
                    />
                  </label>
                  {(row.feePerKg > 0 || row.feePerPack > 0) && (
                    <p className="text-[10px] text-slate-600">جمع کارمزد هر کیلو: {formatToman(Math.round(perKgFee))}</p>
                  )}
                  {preview && (
                    <p className="text-[10px] text-violet-800 bg-violet-50 rounded-lg px-2 py-1.5">
                      پیش‌نمایش تکی (زنده): هر کیلو {formatToman(Math.round(preview.sellPerKg))} → بسته {formatToman(row.retail)}
                    </p>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="text-[10px] text-slate-500 space-y-1">
                    <span>
                      تکی {lock.retail && <span className="text-amber-600">قفل</span>} {buy > 0 ? riseOf(row.retail, buy) : ''}
                    </span>
                    <MoneyTextInput className={field} value={row.retail} onChange={(v) => setPrice(p.productId, 'retail', v)} />
                    <span className="block text-slate-400">{kiloLine(row.retail)}</span>
                  </label>
                  <label className="text-[10px] text-slate-500 space-y-1">
                    <span>
                      سوپر {lock.supermarket && <span className="text-amber-600">قفل</span>} {buy > 0 ? riseOf(row.supermarket, buy) : ''}
                    </span>
                    <MoneyTextInput className={field} value={row.supermarket} onChange={(v) => setPrice(p.productId, 'supermarket', v)} />
                  </label>
                  <label className="text-[10px] text-slate-500 space-y-1">
                    <span>
                      عمده {lock.wholesale && <span className="text-amber-600">قفل</span>} {buy > 0 ? riseOf(row.wholesale, buy) : ''}
                    </span>
                    <MoneyTextInput className={field} value={row.wholesale} onChange={(v) => setPrice(p.productId, 'wholesale', v)} />
                  </label>
                </div>
                {buy > 0 && (
                  <p className="text-[10px] leading-5 flex flex-wrap gap-x-3 gap-y-0.5 rounded-xl bg-slate-50 px-2 py-1.5">
                    <span className="text-slate-500">سود نسبت به خرید:</span>
                    {tierProfitText('تکی', row.retail)}
                    {tierProfitText('سوپر', row.supermarket)}
                    {tierProfitText('عمده', row.wholesale)}
                  </p>
                )}
              </article>
            );
          })}
          {company && products.length > 0 && (
            <button type="button" disabled={saving} onClick={() => void save()} className="w-full rounded-2xl bg-sky-600 py-3 text-sm font-bold text-white disabled:opacity-40">
              {saving ? 'در حال ذخیره…' : 'ثبت قیمت در کاتالوگ و فروش'}
            </button>
          )}
        </div>
      </IonContent>
    </IonPage>
  );
};