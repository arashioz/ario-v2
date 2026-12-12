import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { IonContent, IonPage } from '@ionic/react';
import { BadgePercent, Check, Eye } from 'lucide-react';
import { ReportHeader } from '../components/reports/ReportUI';
import { productsService, type BulkPricePreviewItem, type BulkPriceUpdateInput } from '../services/products.service';
import { apiErrorMessage } from '../services/invoices.service';
import { useNotification } from '../context/NotificationContext';
import { formatToman, num, parseDecimal } from '../lib/format';

type PriceType = BulkPriceUpdateInput['type'];

const TYPES: { id: PriceType; label: string; hint: string }[] = [
  { id: 'percentage', label: 'درصد روی قیمت فروش', hint: 'مثلاً ۵ یعنی ۵٪ گران‌تر' },
  { id: 'fixed', label: 'مبلغ ثابت', hint: 'به هر قیمت فروش اضافه یا کم شود' },
  { id: 'profit', label: 'سود روی خرید', hint: 'قیمت تکی از روی buyPrice' },
  { id: 'base', label: 'درصد روی قیمت خرید', hint: 'buyPrice و فروش با هم جابه‌جا می‌شود' },
  { id: 'round', label: 'گرد کردن', hint: 'قیمت‌های فعلی به مضرب انتخابی' },
];

const ROUNDS: BulkPriceUpdateInput['roundTo'][] = [1, 10, 100, 1000, 10000];

export const BulkPricePage: React.FC = () => {
  const { showNotification } = useNotification();
  const [categories, setCategories] = useState<string[]>(['all']);
  const [category, setCategory] = useState('all');
  const [type, setType] = useState<PriceType>('percentage');
  const [value, setValue] = useState('5');
  const [roundTo, setRoundTo] = useState<BulkPriceUpdateInput['roundTo']>(1000);
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<BulkPricePreviewItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    productsService
      .getProductStats()
      .then((s) => setCategories(['all', ...(s.categories || []).sort((a, b) => a.localeCompare(b, 'fa'))]))
      .catch(() => undefined);
  }, []);

  const payload = useCallback(
    (previewMode: boolean): BulkPriceUpdateInput => ({
      category: category === 'all' ? undefined : category,
      type,
      value: type === 'round' ? 0 : parseDecimal(value),
      roundTo,
      reason: reason.trim() || undefined,
      preview: previewMode,
    }),
    [category, type, value, roundTo, reason],
  );

  const changed = useMemo(
    () => (preview || []).filter((row) => row.after !== row.before || row.afterSupermarket !== row.beforeSupermarket),
    [preview],
  );

  const runPreview = async () => {
    setLoading(true);
    try {
      const items = await productsService.previewBulkPrices(payload(true));
      setPreview(items);
      if (!items.length) {
        showNotification({ title: 'پیش‌نمایش', message: 'کالایی برای این فیلتر پیدا نشد.', type: 'info' });
      }
    } catch (err) {
      showNotification({ title: 'پیش‌نمایش نشد', message: apiErrorMessage(err, 'محاسبه قیمت‌ها ناموفق بود'), type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const apply = async () => {
    if (!preview?.length) {
      await runPreview();
      return;
    }
    if (!window.confirm(`قیمت ${num(changed.length || preview.length)} کالا عوض شود؟`)) return;
    setSaving(true);
    try {
      const res = await productsService.bulkUpdatePrices(payload(false));
      showNotification({ title: 'قیمت‌ها ذخیره شد', message: res.message, type: 'success' });
      window.dispatchEvent(new Event('ario-prices-applied'));
      setPreview(null);
    } catch (err) {
      showNotification({ title: 'ذخیره نشد', message: apiErrorMessage(err, 'تغییر گروهی قیمت انجام نشد'), type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <IonPage>
      <ReportHeader title="تغییر گروهی قیمت" subtitle="پیش‌نمایش ببینید، بعد اعمال کنید" />
      <IonContent fullscreen className="bg-slate-50">
        <div className="p-3 max-w-md mx-auto pb-8 space-y-3">
          <div className="bg-white rounded-3xl border border-slate-100 p-4 space-y-3">
            <label className="block">
              <span className="text-[10px] text-slate-500">دسته</span>
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPreview(null);
                }}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold"
              >
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c === 'all' ? 'همه کالاها' : c}
                  </option>
                ))}
              </select>
            </label>

            <div>
              <span className="text-[10px] text-slate-500 block mb-1">نوع تغییر</span>
              <div className="space-y-1">
                {TYPES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setType(t.id);
                      setPreview(null);
                    }}
                    className={`w-full text-right rounded-xl border px-3 py-2 transition ${
                      type === t.id ? 'border-sky-500 bg-sky-50' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="text-xs font-bold text-slate-800">{t.label}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">{t.hint}</div>
                  </button>
                ))}
              </div>
            </div>

            {type !== 'round' && (
              <label className="block">
                <span className="text-[10px] text-slate-500">{type === 'fixed' ? 'مبلغ (تومان)' : 'درصد'}</span>
                <input
                  inputMode="decimal"
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setPreview(null);
                  }}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-center font-mono text-sm"
                />
              </label>
            )}

            <label className="block">
              <span className="text-[10px] text-slate-500">گرد کردن قیمت جدید به</span>
              <select
                value={roundTo}
                onChange={(e) => {
                  setRoundTo(Number(e.target.value) as BulkPriceUpdateInput['roundTo']);
                  setPreview(null);
                }}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-mono"
              >
                {ROUNDS.map((r) => (
                  <option key={r} value={r}>
                    {num(r)} تومان
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-[10px] text-slate-500">دلیل (اختیاری)</span>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                placeholder="مثلاً گرانی مواد اولیه"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => void runPreview()}
                className="py-2.5 rounded-xl border border-sky-200 bg-sky-50 text-sky-800 text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <Eye className="w-3.5 h-3.5" />
                {loading ? 'در حال محاسبه…' : 'پیش‌نمایش'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void apply()}
                className="py-2.5 rounded-xl bg-violet-600 text-white text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {saving ? 'در حال ذخیره…' : 'اعمال'}
              </button>
            </div>
          </div>

          {preview && (
            <div className="bg-white rounded-3xl border border-slate-100 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2">
                <BadgePercent className="w-4 h-4 text-violet-600" />
                <span className="text-xs font-bold text-slate-800">
                  {num(changed.length)} کالا عوض می‌شود از {num(preview.length)}
                </span>
              </div>
              <div className="divide-y divide-slate-100 max-h-[50vh] overflow-y-auto">
                {preview.map((row) => {
                  const delta = row.after - row.before;
                  if (row.skipped) {
                    return (
                      <div key={row.name} className="px-4 py-2 text-[10px] text-slate-400">
                        {row.name} — {row.skipped}
                      </div>
                    );
                  }
                  if (delta === 0 && row.afterSupermarket === row.beforeSupermarket) {
                    return null;
                  }
                  return (
                    <div key={row.name} className="px-4 py-2 flex items-center justify-between gap-2 text-[11px]">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-800 truncate">{row.name}</div>
                        <div className="font-mono text-[10px] text-slate-400 mt-0.5">
                          {formatToman(row.before)} → {formatToman(row.after)}
                        </div>
                      </div>
                      <span className={`font-mono font-bold shrink-0 ${delta >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                        {delta > 0 ? '+' : ''}
                        {formatToman(delta)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </IonContent>
    </IonPage>
  );
};