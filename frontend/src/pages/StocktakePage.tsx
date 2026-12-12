import React, { useEffect, useMemo, useState } from 'react';
import { IonContent, IonPage } from '@ionic/react';
import { ReportHeader } from '../components/reports/ReportUI';
import { productsService, type Product, type StockCountSummary } from '../services/products.service';
import { apiErrorMessage } from '../services/invoices.service';
import { useNotification } from '../context/NotificationContext';
import { num, parseDecimal } from '../lib/format';
import { formatJalaliIso as formatJalali } from '../lib/jalali';

type Step = 'start' | 'count' | 'review' | 'done';

function diffLines(products: Product[], counts: Record<string, number | null>) {
  return products.filter((p) => {
    if (counts[p._id] == null) return false;
    const qty = counts[p._id] ?? p.stock;
    return Math.abs(qty - p.stock) >= 0.0005;
  });
}

export const StocktakePage: React.FC = () => {
  const { showNotification } = useNotification();
  const [step, setStep] = useState<Step>('start');
  const [products, setProducts] = useState<Product[]>([]);
  const [index, setIndex] = useState(0);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [reviewCounts, setReviewCounts] = useState<Record<string, number | null>>({});
  const [draft, setDraft] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(0);
  const [history, setHistory] = useState<StockCountSummary[]>([]);
  const [openCount, setOpenCount] = useState('');

  useEffect(() => {
    productsService
      .listStockCounts(20)
      .then(setHistory)
      .catch(() => undefined);
  }, [changed]);

  const current = products[index];
  const activeCounts = step === 'review' || step === 'done' ? reviewCounts : counts;
  const diffs = useMemo(() => diffLines(products, activeCounts), [products, activeCounts]);
  const countedSoFar = useMemo(() => products.filter((p) => counts[p._id] != null).length, [products, counts]);

  const begin = async () => {
    setLoading(true);
    try {
      const list = (await productsService.getProducts())
        .filter((p) => p.isActive)
        .sort((a, b) => a.name.localeCompare(b.name, 'fa'));
      setProducts(list);
      setCounts({});
      setReviewCounts({});
      setIndex(0);
      setDraft(list[0]?.stock || 0);
      setStep('count');
    } catch (err) {
      showNotification({ title: 'کالاها نیامد', message: apiErrorMessage(err, 'لیست انبار خوانده نشد'), type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const go = (next: number, qty: number | null) => {
    const snap = current ? { ...counts, [current._id]: qty } : counts;
    setCounts(snap);
    const i = Math.max(0, Math.min(products.length - 1, next));
    setIndex(i);
    const id = products[i]?._id;
    const saved = id ? snap[id] : null;
    setDraft(saved != null ? saved : products[i]?.stock || 0);
  };

  const finish = (qty: number | null) => {
    const snap = { ...counts, ...(current ? { [current._id]: qty } : {}) };
    setCounts(snap);
    setReviewCounts(snap);
    setStep('review');
  };

  const apply = async () => {
    setSaving(true);
    try {
      const lines = diffs.map((p) => ({ productId: p._id, countedQty: reviewCounts[p._id] ?? p.stock }));
      const res = await productsService.applyStockCount(lines);
      setChanged(res.changed);
      setStep('done');
    } catch (err) {
      showNotification({ title: 'ثبت نشد', message: apiErrorMessage(err, 'انبارگردانی ذخیره نشد'), type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <IonPage>
      <ReportHeader
        title="انبارگردانی"
        subtitle={step === 'count' && products.length ? `کالای ${num(index + 1)} از ${num(products.length)}` : 'شمارش موجودی، قدم به قدم'}
      />
      <IonContent fullscreen className="bg-slate-50">
        <div className="p-3 max-w-md mx-auto pb-8 space-y-3">
          {step === 'start' && (
            <div className="bg-white rounded-3xl border border-slate-100 p-4 space-y-3">
              <p className="text-xs text-slate-600 leading-6">
                کالاها یکی‌یکی می‌آیند. عدد روی قفسه را وارد کنید. اگر کالایی را نخواستید بشمارید، «رد شو» را بزنید تا موجودی‌اش همان بماند. در پایان فقط اختلاف‌ها روی انبار نوشته می‌شود.
              </p>
              <button
                type="button"
                disabled={loading}
                onClick={() => void begin()}
                className="w-full py-3 rounded-2xl bg-sky-600 text-white text-sm font-bold disabled:opacity-40"
              >
                {loading ? 'در حال آماده‌سازی…' : 'شروع شمارش'}
              </button>
            </div>
          )}

          {step === 'start' && !!history.length && (
            <div className="bg-white rounded-3xl border border-slate-100 overflow-hidden">
              <div className="px-4 py-3 text-xs font-bold text-slate-700 border-b border-slate-100">انبارگردانی‌های قبلی (مغایرت‌ها)</div>
              <div className="divide-y divide-slate-100">
                {history.map((h) => (
                  <div key={h.id}>
                    <button
                      type="button"
                      onClick={() => setOpenCount((v) => (v === h.id ? '' : h.id))}
                      className="w-full px-4 py-2.5 text-right text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-700">{formatJalali(h.createdAt)}</span>
                        <span className="text-[10px] text-slate-400">{num(h.changed)} کالا مغایرت</span>
                      </div>
                      <div className="flex items-center gap-2 mt-1 font-mono text-[10px]">
                        <span className="text-rose-600">کم: {num(h.shrink, 2)}</span>
                        <span className="text-emerald-700">زیاد: {num(h.grow, 2)}</span>
                        {h.createdByName && <span className="text-slate-400">· {h.createdByName}</span>}
                      </div>
                    </button>
                    {openCount === h.id && (
                      <div className="px-4 pb-3 space-y-1">
                        {h.lines.map((l) => (
                          <div key={l.productId} className="flex items-center justify-between text-[10px]">
                            <span className="text-slate-600 truncate">{l.name}</span>
                            <span className={`font-mono font-bold ${l.delta < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                              {l.delta > 0 ? '+' : ''}
                              {num(l.delta, 2)} {l.unit}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === 'count' && current && (
            <div className="bg-white rounded-3xl border border-slate-100 p-4 space-y-3">
              <div>
                <div className="text-base font-black text-slate-800">{current.name}</div>
                <div className="text-[11px] text-slate-400 mt-1">موجودی سیستم: {num(current.stock, 2)} {current.unit}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">شمارش‌شده: {num(countedSoFar)} از {num(products.length)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 mb-1">موجودی شمارش‌شده ({current.unit})</div>
                <input
                  inputMode="decimal"
                  value={draft}
                  onChange={(e) => setDraft(parseDecimal(e.target.value) || 0)}
                  className="w-full p-3 rounded-2xl bg-slate-50 border border-slate-200 text-center font-mono text-base focus:outline-none focus:border-sky-500"
                />
              </div>
              <button type="button" onClick={() => (index >= products.length - 1 ? finish(draft) : go(index + 1, draft))} className="w-full py-3 rounded-2xl bg-sky-600 text-white text-sm font-bold">
                {index >= products.length - 1 ? 'پایان و دیدن اختلاف' : 'بعدی'}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={index === 0} onClick={() => go(index - 1, draft)} className="py-2.5 rounded-2xl bg-slate-100 text-slate-700 text-xs font-bold disabled:opacity-40">
                  قبلی
                </button>
                <button type="button" onClick={() => (index >= products.length - 1 ? finish(null) : go(index + 1, null))} className="py-2.5 rounded-2xl bg-slate-100 text-slate-700 text-xs font-bold">
                  رد شو
                </button>
              </div>
            </div>
          )}

          {step === 'review' && (
            <div className="bg-white rounded-3xl border border-slate-100 p-4 space-y-3">
              <p className="text-xs text-slate-600 leading-6">
                {diffs.length
                  ? `${num(diffs.length)} کالا با موجودی سیستم فرق دارد. با تأیید، موجودی همان‌ها عوض می‌شود.`
                  : 'شمارش با موجودی سیستم یکی است. چیزی برای اصلاح نیست.'}
              </p>
              <div className="divide-y divide-slate-100">
                {diffs.map((p) => {
                  const qty = reviewCounts[p._id] ?? p.stock;
                  const delta = qty - p.stock;
                  return (
                    <div key={p._id} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-800 truncate">{p.name}</div>
                        <div className="text-[10px] text-slate-400 font-mono">{num(p.stock, 2)} ← {num(qty, 2)} {p.unit}</div>
                      </div>
                      <span className={`font-mono font-bold shrink-0 ${delta > 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                        {delta > 0 ? '+' : ''}{num(delta, 2)}
                      </span>
                    </div>
                  );
                })}
              </div>
              <button type="button" disabled={saving || diffs.length === 0} onClick={() => void apply()} className="w-full py-3 rounded-2xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-40">
                {saving ? 'در حال ثبت…' : 'تأیید و اصلاح موجودی'}
              </button>
              <button type="button" onClick={() => setStep('count')} className="w-full py-2.5 rounded-2xl bg-slate-100 text-slate-700 text-xs font-bold">
                برگشت به شمارش
              </button>
            </div>
          )}

          {step === 'done' && (
            <div className="bg-white rounded-3xl border border-emerald-100 p-4 space-y-2">
              <div className="text-sm font-black text-emerald-800">انبارگردانی ثبت شد</div>
              <p className="text-xs text-slate-600 leading-6">{num(changed)} کالا با عدد شمارش‌شده یکی شد. محاسبهٔ بعدی انبار از روی فاکتورها این اختلاف را پاک نمی‌کند.</p>
              <button type="button" onClick={() => setStep('start')} className="w-full py-2.5 rounded-2xl bg-sky-600 text-white text-xs font-bold">
                بازگشت به شروع
              </button>
            </div>
          )}
        </div>
      </IonContent>
    </IonPage>
  );
};