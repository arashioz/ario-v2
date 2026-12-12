import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IonPage, IonHeader, IonToolbar, IonContent, useIonViewWillEnter } from '@ionic/react';
import { useNavigate } from 'react-router-dom';
import { Calendar, ClipboardList, Factory, FileCheck2, Minus, Plus, ShoppingCart, Sparkles, Trash2 } from 'lucide-react';
import { productsService, type Product } from '../../services/products.service';
import { customersService, type Customer } from '../../services/customers.service';
import { apiErrorMessage, invoicesService, INVOICE_SAVED, type Invoice } from '../../services/invoices.service';
import { enqueueOrder, sendOrder, ORDERS_SYNCED, reserveQueuedStock, pendingOrders } from '../../services/offlineOrders';
import { proformasService, type Proforma } from '../../services/proformas.service';
import { SALE_TYPE_LABELS, SALE_TYPE_TONE, saleTypeForKg, useSettings, type SaleType } from '../../services/settings.service';
import { useNotification } from '../../context/NotificationContext';
import { InvoiceDateModal } from '../../components/pos/InvoiceDateModal';
import { InvoiceDetailModal } from '../../components/invoices/InvoiceDetailModal';
import { ProductBrowser } from '../../components/pos/ProductBrowser';
import { CardGridSkeleton } from '../../components/ui/Skeleton';
import { QuantitySheet } from '../../components/pos/QuantitySheet';
import { Sheet } from '../../components/ui/Sheet';
import { CheckoutSheet, type CheckoutResult } from '../../components/pos/CheckoutSheet';
import { ProformaSheet } from '../../components/proformas/ProformaSheet';
import { termsFinal, termsPayload } from '../../components/pos/PaymentTermsForm';
import { kgPerUnit, lineKg, lineTotal, r3, tierPrice, toInvoiceItem, type CartLine } from '../../components/pos/cart';
import { formatJalali, todayYmd } from '../../lib/jalali';
import { formatToman, num, weight } from '../../lib/format';
import { confirmSaleLoss } from '../../lib/saleLoss';
import './PosTab.css';

const TIER_FIELDS: { id: SaleType; label: string }[] = [
  { id: 'retail', label: 'تکی' },
  { id: 'supermarket', label: 'سوپرمارکت' },
  { id: 'wholesale', label: 'عمده' },
];

export const PosTab: React.FC = () => {
  const { showNotification } = useNotification();
  const navigate = useNavigate();
  const settings = useSettings();

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);

  const [tierMode, setTierMode] = useState<'auto' | 'manual'>('manual');
  const [manualTier, setManualTier] = useState<SaleType | null>(null);
  const hasInvoiceType = manualTier !== null;
  const [invoiceDate, setInvoiceDate] = useState<string>(todayYmd);
  const [costOnDate, setCostOnDate] = useState<Record<string, number>>({});
  const [dateOpen, setDateOpen] = useState(false);

  const [lines, setLines] = useState<CartLine[]>([]);
  const [shipFrom, setShipFrom] = useState<'shop' | 'factory'>('shop');
  const fromFactory = shipFrom === 'factory' && !!settings.factorySalesEnabled;
  const [editing, setEditing] = useState<Product | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  // Option: the cart opens as a popup first; "ثبت فاکتور" inside the popup goes to the next step.
  const [cartOpen, setCartOpen] = useState(false);
  const cartFirst = !!settings.posView?.cartPopupBeforeInvoice;
  const [preparingCheckout, setPreparingCheckout] = useState(false);
  const checkoutRequest = useRef(false);
  const submittingRef = useRef(false);
  const productRequest = useRef<Promise<void> | null>(null);
  const productVersion = useRef(0);
  const pendingRequest = useRef<Promise<void> | null>(null);

  const pickProduct = useCallback(
    (product: Product) => {
      if (!hasInvoiceType) return;
      if (!fromFactory && product.stock <= 0) {
        showNotification({
          title: 'ناموجود',
          message: `«${product.name}» در انبار نیست و نمی‌توان روی فاکتور آورد.`,
          type: 'warning',
        });
        return;
      }
      setEditing(product);
    },
    [hasInvoiceType, fromFactory, showNotification],
  );
  // The required first step always stays above the configurable product sections.
  const productLayout = useMemo(() => settings.posSections.filter((section) => section.id !== 'tiers'), [settings.posSections]);

  const [createdInvoice, setCreatedInvoice] = useState<Invoice | null>(null);
  const [createdProforma, setCreatedProforma] = useState<Proforma | null>(null);
  const [pendingProformas, setPendingProformas] = useState(0);

  const loadPending = useCallback(() => {
    if (pendingRequest.current) return pendingRequest.current;
    const request = proformasService.summary().then((s) => setPendingProformas(s.pendingCount))
      .catch(() => undefined).finally(() => { pendingRequest.current = null; });
    pendingRequest.current = request;
    return request;
  }, []);

  // Ionic entry and React mount can fire together. Share only the active request;
  // a later visit always asks the server for fresh prices and stock.
  const loadData = useCallback((force = false) => {
    if (!force && productRequest.current) return productRequest.current;
    const version = ++productVersion.current;
    setLoading(true);
    const request = productsService.getForSale().then((prods) => {
      if (version === productVersion.current) setProducts(reserveQueuedStock(prods));
    }).catch(() => {
      if (version === productVersion.current) showNotification({ title: 'خطا در بارگذاری', message: 'دریافت کالاها انجام نشد؛ دوباره تلاش کنید.', type: 'error' });
    }).finally(() => {
      if (version === productVersion.current) { setLoading(false); productRequest.current = null; }
    });
    productRequest.current = request;
    return request;
  }, [showNotification]);

  useEffect(() => { void loadData(); void loadPending(); }, [loadData, loadPending]);
  useEffect(() => {
    const refresh = () => { void loadData(true); void loadPending(); };
    window.addEventListener(ORDERS_SYNCED, refresh);
    window.addEventListener('ario-prices-applied', refresh);
    // Keep the customer picker usable on the next offline visit.
    if (navigator.onLine) void customersService.getAll().then(setCustomers).catch(() => undefined);
    return () => {
      window.removeEventListener(ORDERS_SYNCED, refresh);
      window.removeEventListener('ario-prices-applied', refresh);
    };
  }, [loadData, loadPending]);
  useIonViewWillEnter(() => { void loadData(); void loadPending(); });

  const openCheckout = async () => {
    if (cartFirst && !cartOpen) {
      setCartOpen(true);
      return;
    }
    if (!hasInvoiceType || !lines.length || checkoutRequest.current) return;
    checkoutRequest.current = true;
    setPreparingCheckout(true);
    try {
      const list = await customersService.getAll();
      setCustomers(list);
      setCheckoutOpen(true);
    } catch {
      setCheckoutOpen(true);
      showNotification({ title: 'دسترسی محدود به مشتریان', message: 'می‌توانید مشتری ذخیره‌شده یا خرید حضوری را انتخاب کنید.', type: 'warning' });
    } finally {
      checkoutRequest.current = false;
      setPreparingCheckout(false);
    }
  };

  const totalKg = useMemo(() => lines.reduce((s, l) => s + lineKg(l), 0), [lines]);
  const subtotal = useMemo(() => lines.reduce((s, l) => s + lineTotal(l), 0), [lines]);
  const auto = hasInvoiceType && tierMode === 'auto' && settings.autoSaleType;
  const saleType: SaleType = auto ? saleTypeForKg(totalKg, settings) : manualTier ?? 'retail';

  // Lines without a hand-typed price follow the active tier.
  useEffect(() => {
    setLines((prev) => {
      let changed = false;
      const next = prev.map((l) => {
        if (l.priceOverride) return l;
        const p = tierPrice(l.product, saleType);
        if (p === l.unitPrice) return l;
        changed = true;
        return { ...l, unitPrice: p };
      });
      return changed ? next : prev;
    });
  }, [saleType]);

  const inCart = useMemo(() => new Map(lines.map((l) => [l.product._id, l.quantity])), [lines]);
  const editingLine = editing ? lines.find((l) => l.product._id === editing._id) : undefined;

  const upsert = (line: CartLine) => {
    if (!hasInvoiceType) return;
    if (!fromFactory) {
      const reserved = lines.filter((l) => l.product._id === line.product._id && l !== editingLine).reduce((s, l) => s + l.quantity, 0);
      const available = Math.max(0, line.product.stock - reserved);
      if (line.quantity > available + 1e-9) {
        showNotification({
          title: 'موجودی کافی نیست',
          message: `حداکثر ${num(available, 3)} ${line.product.unit} از «${line.product.name}» مانده.`,
          type: 'warning',
        });
        return;
      }
    }
    setLines((prev) => {
      const i = prev.findIndex((l) => l.product._id === line.product._id);
      if (i < 0) return [...prev, line];
      const next = [...prev];
      next[i] = line;
      return next;
    });
    setEditing(null);
  };

  const remove = (id: string) => {
    setLines((prev) => prev.filter((l) => l.product._id !== id));
    setEditing(null);
  };

  const step = (l: CartLine, delta: number) => {
    const q = r3(l.quantity + delta);
    if (q <= 0) return remove(l.product._id);
    if (!fromFactory && delta > 0) {
      const reserved = lines.filter((x) => x.product._id === l.product._id).reduce((s, x) => s + x.quantity, 0);
      if (reserved + delta > l.product.stock + 1e-9) {
        showNotification({ title: 'ناموجود', message: 'بیشتر از موجودی انبار نمی‌شود.', type: 'warning' });
        return;
      }
    }
    upsert({ ...l, quantity: q });
  };

  const nextTierHint = useMemo(() => {
    if (!auto) return '';
    if (saleType === 'retail') return `${num(Math.max(0, settings.supermarketMinKg - totalKg), 1)} کیلو تا قیمت سوپرمارکت`;
    if (saleType === 'supermarket') return `${num(Math.max(0, settings.wholesaleMinKg - totalKg), 1)} کیلو تا قیمت عمده`;
    return 'قیمت عمده فعال است';
  }, [auto, saleType, totalKg, settings]);

  const toggleAuto = () => {
    if (!hasInvoiceType) return;
    if (auto) {
      setManualTier(saleType);
      setTierMode('manual');
    } else {
      setTierMode('auto');
    }
  };

  const lineKey = lines.map((l) => l.product._id).sort().join(',');
  useEffect(() => {
    const ids = lineKey.split(',').filter(Boolean);
    if (!ids.length) { setCostOnDate({}); return; }
    let cancel = false;
    invoicesService.costOnDate(invoiceDate, ids)
      .then((costs) => { if (!cancel) setCostOnDate(costs); })
      .catch(() => { if (!cancel) setCostOnDate({}); });
    return () => { cancel = true; };
  }, [invoiceDate, lineKey]);

  const submit = async ({ customer, terms, asProforma, fulfillment, factoryUnitCosts, factorySellPrices, branchName, customerName, customerPhone }: CheckoutResult) => {
    if (!hasInvoiceType || !lines.length || submittingRef.current) return;
    submittingRef.current = true;
    const items = lines.map((l) => {
      const base = toInvoiceItem(l);
      // A price quoted in the checkout sheet wins over the cart line — for a factory sale and for a pre-invoice alike.
      const quoted = factorySellPrices?.[l.product._id];
      const unitPrice = Math.round(quoted != null && quoted > 0 ? quoted : base.unitPrice);
      return {
        ...base,
        unitPrice,
        totalPrice: Math.round(base.quantity * unitPrice),
        ...(fulfillment === 'factory'
          ? { factoryUnitCost: Math.round(factoryUnitCosts?.[l.product._id] || 0) }
          : {}),
      };
    });
    const goods = items.reduce((s, it) => s + it.totalPrice, 0);
    const final = termsFinal(goods, terms);
    const input = {
      type: 'sale' as const,
      saleType,
      customerId: customer?._id,
      customerName: customer?.name || customerName || 'مشتری حضوری',
      customerPhone: customer?.phoneNumber || customerPhone || undefined,
      invoiceDate,
      items,
      totalAmount: goods,
      finalAmount: final,
      totalWeightKg: Math.round(totalKg * 10) / 10,
      ...termsPayload(final, terms),
      fulfillment,
      branchName,
    };
    try {
      if (!confirmSaleLoss(items.map((item, index) => ({
        name: item.productName, quantity: item.quantity, unitPrice: item.unitPrice,
        unitCost: fulfillment === 'factory' ? (item.factoryUnitCost ?? 0) : ((costOnDate[lines[index].product._id] ?? lines[index].product.buyPrice) || 0),
      })), terms.discount, fulfillment === 'factory', asProforma)) return;
      setSubmitting(true);
      const order = enqueueOrder(asProforma ? 'proforma' : 'invoice', input);
      const saved = await sendOrder(order);
      if (!saved) {
        const needsReview = pendingOrders().find((pending) => pending.id === order.id)?.review;
        showNotification({ title: needsReview ? 'سفارش نیاز به بررسی دارد' : 'سفارش روی دستگاه ذخیره شد', message: needsReview ? 'سفارش حذف نشده است؛ خطای ثبت را در صف دستگاه بررسی کنید.' : 'پس از اتصال، ثبت خودکار انجام می‌شود. وضعیت سفارش در صف دستگاه قابل مشاهده است.', type: needsReview ? 'warning' : 'info' });
        void loadData(true);
      } else if (asProforma) {
        const p = saved as Proforma;
        showNotification({
          title: 'پیش‌فاکتور ثبت شد',
          message:
            fulfillment === 'factory'
              ? `${p.number} از کارخانه ثبت شد. با ارسال، از موجودی آریو کم نمی‌شود.`
              : `${p.number} تا زمان ارسال بار در «پیش‌فاکتورها» می‌ماند و از انبار کسر نمی‌شود.`,
          type: 'success',
        });
        if (settings.openDetailAfterSave) setCreatedProforma(p);
        loadPending();
      } else {
        const inv = saved as Invoice;
        const split = inv.splitInto;
        showNotification({
          title: 'فاکتور صادر شد',
          message: split?.length
            ? `${split.length} فاکتور جدا برای شرکت‌ها ثبت شد: ${split.map((s) => `${s.invoiceNumber} (${s.supplierCompany})`).join('، ')}`
            : fulfillment === 'factory'
              ? `فاکتور ${inv.invoiceNumber} ثبت شد. از موجودی آریو کم نشد و خرید شرکت مادر هم ثبت شد.`
              : `فاکتور ${inv.invoiceNumber} به مبلغ ${formatToman(inv.finalAmount)} ثبت شد.`,
          type: 'success',
        });
        if (settings.openDetailAfterSave) setCreatedInvoice(inv);
        window.dispatchEvent(new CustomEvent<Invoice>(INVOICE_SAVED, { detail: inv }));
        void loadData(true);
      }
      setLines([]);
      setCheckoutOpen(false);
      setManualTier(null);
    } catch (err) {
      showNotification({ title: 'ثبت انجام نشد', message: apiErrorMessage(err, 'خطا در صدور فاکتور'), type: 'error' });
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  const tiersBlock = (
    <section className="space-y-1.5 mb-3" aria-label="نوع فاکتور">
      {(auto || fromFactory || pendingProformas > 0) && (
        <div className="flex flex-wrap gap-1.5 px-0.5">
          {auto && <span className="text-[10px] font-bold text-violet-700 bg-violet-50 border border-violet-100 px-2 py-0.5 rounded-lg">خودکار فعال است</span>}
          {fromFactory && <span className="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-lg">کارخانه فعال است</span>}
          {pendingProformas > 0 && <span className="text-[10px] font-bold text-amber-800 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-lg">پیش‌فاکتور فعال است</span>}
        </div>
      )}
    <div className="bg-white rounded-3xl p-1.5 border border-sky-100 shadow-sm">
      <div className="grid gap-1 grid-cols-3">
        {TIER_FIELDS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={hasInvoiceType && saleType === t.id}
            onClick={() => {
              setManualTier(t.id);
              setTierMode('manual');
            }}
            className={`py-2 px-1 rounded-2xl text-[12px] font-bold whitespace-nowrap transition ${
              hasInvoiceType && saleType === t.id ? `${SALE_TYPE_TONE[t.id].solid} shadow` : 'text-slate-700 bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {auto && (
        <p className="text-[10px] text-violet-600 text-center pt-1.5 pb-0.5">
          زیر {num(settings.supermarketMinKg)} کیلو تک · از {num(settings.supermarketMinKg)} سوپرمارکت · از {num(settings.wholesaleMinKg)} عمده
          {lines.length > 0 && <span className="text-slate-400"> — {nextTierHint}</span>}
        </p>
      )}
    </div>
    </section>
  );

  const cartBlock = lines.length > 0 && (
    <div className="bg-white rounded-3xl border border-slate-100 shadow-sm overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
        <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
          <ShoppingCart className="w-4 h-4 text-sky-600" /> سبد ({num(lines.length)} قلم)
        </span>
        <button onClick={() => setLines([])} className="text-[11px] text-rose-500 font-bold flex items-center gap-1">
          <Trash2 className="w-3.5 h-3.5" /> خالی کردن
        </button>
      </div>
      <div className="divide-y divide-slate-100">
        {lines.map((l) => {
          const perKg = kgPerUnit(l.product);
          return (
            <div key={l.product._id} className="px-3 py-2.5 flex items-center gap-2">
              <button onClick={() => setEditing(l.product)} className="flex-1 min-w-0 text-right">
                <div className="text-xs font-bold text-slate-800 truncate">{l.product.name}</div>
                <div className="text-[10px] text-slate-500 font-mono mt-0.5 truncate">
                  {formatToman(l.unitPrice)} هر {l.product.unit}
                  {l.priceOverride && <span className="text-amber-600"> (دستی)</span>}
                </div>
                {perKg > 0 && perKg !== 1 && (
                  <div className="text-[10px] text-slate-500 font-mono truncate">
                    {formatToman(Math.round(l.unitPrice / perKg))} هر کیلو · {weight(lineKg(l))}
                  </div>
                )}
                <div className="text-[11px] font-mono font-bold text-sky-700 mt-0.5">{formatToman(lineTotal(l))}</div>
              </button>
              <div className="flex items-center gap-1 bg-slate-50 rounded-2xl p-1 shrink-0">
                <button onClick={() => step(l, 1)} className="w-8 h-8 rounded-xl bg-white shadow-sm flex items-center justify-center text-sky-600 active:scale-90">
                  <Plus className="w-4 h-4" />
                </button>
                <button onClick={() => setEditing(l.product)} className="min-w-[42px] px-1 text-center">
                  <div className="text-xs font-bold font-mono text-slate-800">{num(l.quantity, 3)}</div>
                  <div className="text-[9px] text-slate-400">{l.product.unit}</div>
                </button>
                <button onClick={() => step(l, -1)} className="w-8 h-8 rounded-xl bg-white shadow-sm flex items-center justify-center text-rose-500 active:scale-90">
                  <Minus className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <IonPage className="pos-page">
      <IonHeader className="ion-no-border">
        <IonToolbar className="pos-toolbar px-4 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-2">
              <h1 className="text-sm font-bold text-white">فروش</h1>
              {settings.autoSaleType && (
                <button
                  type="button"
                  onClick={toggleAuto}
                  disabled={!hasInvoiceType}
                  aria-label="خودکار"
                  title="خودکار"
                  className={`w-8 h-8 rounded-xl flex items-center justify-center border active:scale-95 disabled:opacity-40 ${
                    auto ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-slate-500 border-slate-200'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                </button>
              )}
              {settings.factorySalesEnabled && (
                <button
                  type="button"
                  onClick={() => setShipFrom((v) => (v === 'factory' ? 'shop' : 'factory'))}
                  aria-label="کارخانه"
                  title="کارخانه"
                  className={`w-8 h-8 rounded-xl flex items-center justify-center border active:scale-95 ${
                    fromFactory ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-slate-500 border-slate-200'
                  }`}
                >
                  <Factory className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() => navigate('/proformas')}
                className={`relative w-9 h-9 rounded-2xl flex items-center justify-center border active:scale-95 ${
                  pendingProformas > 0
                    ? 'bg-amber-500 text-white border-amber-500 shadow-md shadow-amber-500/30'
                    : 'bg-amber-50 text-amber-700 border-amber-200/60'
                }`}
                aria-label="پیش‌فاکتور"
                title="پیش‌فاکتور"
              >
                <ClipboardList className="w-4 h-4" />
                {pendingProformas > 0 && (
                  <span className="absolute -top-2 -left-2 min-w-[20px] h-5 px-1 rounded-full bg-rose-600 text-white text-[11px] font-bold font-mono flex items-center justify-center ring-2 ring-white animate-pulse">
                    {num(pendingProformas)}
                  </span>
                )}
              </button>
              <button
                onClick={() => setDateOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-sky-50 text-sky-700 text-xs font-medium border border-sky-200/60 active:scale-95"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>{formatJalali(invoiceDate, { year: false })}</span>
              </button>
            </div>
          </div>
        </IonToolbar>
      </IonHeader>

      <IonContent className="pos-content">
        <div className={`pos-workspace p-3 max-w-md mx-auto ${lines.length ? 'pb-24' : 'pb-6'}`}>
          {tiersBlock}
          <p id="pos-product-instruction" role="status" className="mb-3 px-1 text-xs text-slate-500">
            {hasInvoiceType ? 'محصولات سفارش را انتخاب کنید' : 'برای فعال شدن محصولات، ابتدا نوع فاکتور را از بالا انتخاب کنید.'}
          </p>
          {!loading && !products.length && <button onClick={() => void loadData()} className="mb-3 text-xs text-white underline">دریافت دوبارهٔ کالاها</button>}
          {loading && !products.length ? <CardGridSkeleton /> : (
          <fieldset disabled={!hasInvoiceType} aria-describedby="pos-product-instruction" className={`m-0 min-w-0 border-0 p-0 ${hasInvoiceType ? '' : 'pos-products-locked'}`}>
          <legend className="sr-only">محصولات سفارش</legend>
          <ProductBrowser
            products={products}
            saleType={saleType}
            inCart={inCart}
            onPick={pickProduct}
            view={settings.posView}
            categoryOrder={settings.categoryOrder}
            subcategoryOrder={settings.subcategoryOrder}
            productOrder={settings.productOrder}
            layout={productLayout}
            slots={{ cart: cartBlock }}
            ignoreStock={fromFactory}
          />
          </fieldset>
          )}
        </div>

        {lines.length > 0 && (
          <div
            slot="fixed"
            className="absolute inset-x-0 bottom-2 z-20 px-3"
          >
            <button
              onClick={() => void openCheckout()}
              disabled={preparingCheckout}
              className={`max-w-md mx-auto w-full flex items-center justify-between gap-3 rounded-2xl text-white pr-4 pl-2 py-2 shadow-lg active:scale-[0.99] transition ${
                fromFactory ? 'bg-amber-600 shadow-amber-900/25' : 'pos-checkout-button'
              }`}
            >
              <div className="text-right min-w-0">
                <div className={`text-[10px] truncate ${fromFactory ? 'text-amber-100' : 'text-sky-100'}`}>
                  {num(lines.length)} قلم · {weight(totalKg)} · {SALE_TYPE_LABELS[saleType]}
                </div>
                <div className="text-[15px] font-extrabold font-mono">{formatToman(subtotal)}</div>
              </div>
              <span className={`shrink-0 flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white text-sm font-bold ${fromFactory ? 'text-amber-700' : 'text-sky-700'}`}>
                <FileCheck2 className="w-4 h-4" />
                {preparingCheckout ? 'آماده‌سازی…' : 'ثبت فاکتور'}
              </span>
            </button>
          </div>
        )}

        {editing && <QuantitySheet
          product={editing}
          saleType={saleType}
          existing={editingLine}
          inCart={lines
            .filter((l) => l.product._id === editing._id && l !== editingLine)
            .reduce((sum, l) => sum + l.quantity, 0)}
          onClose={() => setEditing(null)}
          onConfirm={upsert}
          onRemove={remove}
          ignoreStock={fromFactory}
        />}

        {cartFirst && cartOpen && (
          <Sheet open title="سبد خرید" subtitle={`${num(lines.length)} قلم · ${weight(totalKg)}`} onClose={() => setCartOpen(false)}>
            {cartBlock}
            <button
              type="button"
              onClick={() => { setCartOpen(false); void openCheckout(); }}
              disabled={preparingCheckout || !lines.length}
              className="w-full h-12 rounded-2xl bg-sky-600 text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <FileCheck2 className="w-4 h-4" />
              ثبت فاکتور · {formatToman(subtotal)}
            </button>
          </Sheet>
        )}

        {checkoutOpen && <CheckoutSheet
          open={checkoutOpen}
          onClose={() => !submitting && setCheckoutOpen(false)}
          saleType={saleType}
          subtotal={subtotal}
          totalKg={totalKg}
          itemCount={lines.length}
          customers={customers}
          onCustomerCreated={(c) => setCustomers((prev) => [c, ...prev])}
          settings={settings}
          submitting={submitting}
          onSubmit={submit}
          shipFrom={fromFactory ? 'factory' : 'shop'}
          factoryLines={lines.map((l) => ({
            productId: l.product._id,
            name: l.product.name,
            unit: l.product.unit,
            quantity: l.quantity,
            buyPrice: l.product.buyPrice || 0,
            sellPrice: l.unitPrice,
            agencyBasePrice: l.product.agencyBasePrice || 0,
            agencyGap: l.product.agencyGap || 0,
            category: l.product.category,
            priceWholesale: l.product.priceWholesale || 0,
            kgPerUnit: kgPerUnit(l.product),
          }))}
        />}

        {createdProforma && <ProformaSheet
          proforma={createdProforma}
          onClose={() => setCreatedProforma(null)}
          onChanged={(p) => {
            setCreatedProforma(p.status === 'pending' ? p : null);
            loadPending();
          }}
          onShipped={(inv) => {
            setCreatedProforma(null);
            if (settings.openDetailAfterSave) setCreatedInvoice(inv);
            void loadData(true);
            loadPending();
          }}
        />}

        {dateOpen && <InvoiceDateModal
          isOpen={dateOpen}
          currentDate={invoiceDate}
          max={todayYmd()}
          onClose={() => setDateOpen(false)}
          onSelectDate={setInvoiceDate}
        />}

        {createdInvoice && <InvoiceDetailModal isOpen invoice={createdInvoice} onClose={() => setCreatedInvoice(null)} />}
      </IonContent>
    </IonPage>
  );
};
