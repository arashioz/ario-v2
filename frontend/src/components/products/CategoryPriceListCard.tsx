import React, { useEffect, useMemo, useState } from 'react';
import { MessageSquare, Share2 } from 'lucide-react';
import { customersService } from '../../services/customers.service';
import type { Customer } from '../../services/customers.service';
import { productsService } from '../../services/products.service';
import type { CatalogProduct, CatalogTier } from '../../services/products.service';
import { useSettings } from '../../services/settings.service';
import { useNotification } from '../../context/NotificationContext';
import { Sheet } from '../ui/Sheet';
import { openSms, priceListSms } from '../../lib/sms';
import { catalogUrl } from './CatalogShareSheet';

const TIER_LABEL: Record<CatalogTier, string> = {
  retail: 'تک‌فروشی',
  supermarket: 'سوپرمارکت',
  wholesale: 'عمده',
};

const NO_CATEGORY = 'بدون دسته';
const categoryOf = (p: { category?: string }) => (p.category || '').trim() || NO_CATEGORY;

/** Distributors and unset types get the retail price list, same as the customer segments. */
const tierOf = (c: Customer): CatalogTier =>
  c.customerType === 'supermarket' || c.customerType === 'wholesale' ? c.customerType : 'retail';

/** Builds the SMS body for one price tier, limited to products in `name`. */
const buildText = async (tier: CatalogTier, name: string, shopFallback: string) => {
  const catalog = await productsService.getCatalog(tier);
  const items = catalog.products.filter((p) => categoryOf(p) === name);
  return priceListSms(catalog.shopName || shopFallback, tier, catalogUrl(tier), items);
};

/**
 * Home-page card with one row per product category. "به مشتری‌ها" lists the customers and
 * opens the phone's SMS app for the chosen one, with that customer's price tier. "ارسال" shares
 * the retail list through the native share sheet. There is no SMS gateway in the backend, so
 * bulk sending is not possible; each message is sent from the device.
 */
export const CategoryPriceListCard: React.FC = () => {
  const settings = useSettings();
  const { showNotification } = useNotification();
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    productsService
      .getCatalog('retail')
      .then((c) => setProducts(c.products))
      .catch(() => setProducts([]));
    customersService
      .getCustomers()
      .then(setCustomers)
      .catch(() => setCustomers([]));
  }, []);

  const categories = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) map.set(categoryOf(p), (map.get(categoryOf(p)) || 0) + 1);
    return [...map.entries()].map(([name, count]) => ({ name, count }));
  }, [products]);

  const recipients = useMemo(() => customers.filter((c) => c.kind !== 'walkin' && c.phoneNumber), [customers]);

  const sendTo = async (c: Customer, name: string) => {
    setBusy(true);
    try {
      await openSms(c.phoneNumber, await buildText(tierOf(c), name, settings.shopName));
      setCategory(null);
    } catch {
      showNotification({ title: 'لیست قیمت', message: 'لیست قیمت آماده نشد.', type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const shareCategory = async (name: string) => {
    try {
      const text = await buildText('retail', name, settings.shopName);
      if (navigator.share) await navigator.share({ title: `لیست قیمت ${name}`, text }).catch(() => undefined);
      else await openSms(undefined, text);
    } catch {
      showNotification({ title: 'لیست قیمت', message: 'لیست قیمت آماده نشد.', type: 'error' });
    }
  };

  if (categories.length === 0) return null;


  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm space-y-3">
      <div className="text-right">
        <h2 className="text-sm font-bold text-slate-800">ارسال لیست قیمت به مشتری‌ها</h2>
        <p className="text-[11px] text-slate-500 mt-0.5">برای هر دسته، لیست قیمت را به مشتری‌ها پیامک کنید.</p>
      </div>

      <div className="space-y-2">
        {categories.map((cat) => (
          <div key={cat.name} className="flex items-center gap-2 rounded-xl border border-slate-100 px-3 py-2.5">
            <div className="flex-1 min-w-0 text-right">
              <div className="text-xs font-bold text-slate-800 truncate">{cat.name}</div>
              <div className="text-[10px] text-slate-400 mt-0.5">{cat.count.toLocaleString('fa-IR')} کالا</div>
            </div>
            <button
              type="button"
              onClick={() => void shareCategory(cat.name)}
              className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-sky-50 text-sky-700 text-[11px] font-bold active:scale-95"
            >
              <Share2 className="w-3.5 h-3.5" />
              ارسال
            </button>
            <button
              type="button"
              onClick={() => setCategory(cat.name)}
              className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white text-[11px] font-bold active:scale-95"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              به مشتری‌ها
            </button>
          </div>
        ))}
      </div>

      <Sheet
        open={!!category}
        onClose={() => !busy && setCategory(null)}
        title={category || ''}
        subtitle="هر مشتری لیست قیمت سطح خودش را دریافت می‌کند"
      >
        <div className="space-y-2">
          {recipients.length === 0 && (
            <div className="bg-slate-50 rounded-2xl p-4 text-center text-xs text-slate-400">مشتری با شماره تلفن پیدا نشد.</div>
          )}
          {category &&
            recipients.map((c) => (
              <button
                key={c._id}
                type="button"
                disabled={busy}
                onClick={() => void sendTo(c, category)}
                className="w-full flex items-center justify-between gap-2 rounded-2xl border border-slate-100 px-3 py-2.5 text-right active:scale-[0.99]"
              >
                <span className="min-w-0">
                  <span className="block text-xs font-bold text-slate-800 truncate">{c.name}</span>
                  <span className="block text-[10px] text-slate-400 mt-0.5 font-mono" dir="ltr">
                    {c.phoneNumber}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-bold text-emerald-700">{TIER_LABEL[tierOf(c)]}</span>
              </button>
            ))}
        </div>
      </Sheet>
    </div>
  );
};
