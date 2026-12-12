import React, { useEffect, useMemo, useState } from 'react';
import { Ban, Check, History, Send, Trash2, Truck } from 'lucide-react';
import { Sheet } from '../ui/Sheet';
import { customersService, type Customer } from '../../services/customers.service';
import { productsService, type Product } from '../../services/products.service';
import {
  proformasService,
  PROFORMA_ACTION_LABELS,
  PROFORMA_STATUS_LABELS,
  type Proforma,
} from '../../services/proformas.service';
import { apiErrorMessage, SHIPPING_PAYER_LABELS, type Invoice } from '../../services/invoices.service';
import { SALE_TYPE_LABELS } from '../../services/settings.service';
import { useNotification } from '../../context/NotificationContext';
import { formatClock, formatJalaliIso as formatJalali } from '../../lib/jalali';
import { formatToman, num, weight } from '../../lib/format';
import {
  PaymentTermsForm,
  emptyTerms,
  termsError,
  termsFinal,
  termsFromSaved,
  termsPayload,
  type PaymentTerms,
} from '../pos/PaymentTermsForm';
import { useSettings } from '../../services/settings.service';
import { AmountInput } from '../ui/AmountInput';
import { JalaliDateField } from '../ui/JalaliDatePicker';
import { openSms, proformaSms } from '../../lib/sms';

interface Props {
  proforma: Proforma | null;
  onClose: () => void;
  onChanged: (p: Proforma) => void;
  onShipped: (invoice: Invoice, p: Proforma) => void;
}

/** One editable line of the pre-invoice. */
interface EditLine {
  productId: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  factoryUnitCost: number;
  kgPerUnit: number;
}

const r3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000;

export const ProformaSheet: React.FC<Props> = ({ proforma, onClose, onChanged, onShipped }) => {
  const { showNotification } = useNotification();
  const settings = useSettings();
  const [terms, setTerms] = useState<PaymentTerms>(emptyTerms());
  const [busy, setBusy] = useState<'save' | 'ship' | 'cancel' | 'send' | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [fromFactory, setFromFactory] = useState(false);
  const [branch, setBranch] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [lines, setLines] = useState<EditLine[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [orderDate, setOrderDate] = useState('');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [adding, setAdding] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (proforma) {
      setTerms(termsFromSaved(proforma));
      setConfirmCancel(false);
      setFromFactory(proforma.fulfillment === 'factory');
      setBranch(proforma.branchName || '');
      setBranches([]);
      setCustomerId(proforma.customerId ? String(proforma.customerId) : '');
      setOrderDate(proforma.orderDate ? String(proforma.orderDate).slice(0, 10) : '');
      setShowHistory(false);
      setAdding('');
      if (proforma.customerId && proforma.status === 'pending') {
        customersService
          .getCustomer(proforma.customerId)
          .then((c) => {
            const list = (c.branches || []).map((b) => b.trim()).filter(Boolean);
            setBranches(list);
            setBranch((current) => (list.length === 1 ? list[0] : list.includes(current) ? current : proforma.branchName || ''));
          })
          .catch(() => setBranches([]));
      }
      setLines(
        proforma.items.map((i) => ({
          productId: i.productId,
          productName: i.productName,
          unit: i.unit || '',
          quantity: r3(i.quantity),
          unitPrice: i.unitPrice,
          factoryUnitCost: i.factoryUnitCost || 0,
          kgPerUnit: i.quantity > 0 ? (i.weightKg || 0) / i.quantity : 0,
        })),
      );
    }
  }, [proforma]);

  // Customer list and catalog are only needed while the sheet is editable.
  useEffect(() => {
    if (!proforma || proforma.status !== 'pending') return;
    let alive = true;
    customersService
      .getCustomers()
      .then((list) => alive && setCustomers(list))
      .catch(() => undefined);
    productsService
      .getForSale()
      .then((list) => alive && setCatalog(list))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [proforma]);

  const branchesOf = useMemo(() => {
    const found = customers.find((c) => String(c._id) === customerId);
    return (found?.branches || []).map((b) => b.trim()).filter(Boolean);
  }, [customers, customerId]);

  if (!proforma) return null;
  const pending = proforma.status === 'pending';
  const factoryOn = !!settings.factorySalesEnabled || fromFactory;
  const goods = lines.reduce((s, l) => s + Math.round(l.quantity * l.unitPrice), 0);
  const totalKg = lines.reduce((s, l) => s + l.quantity * l.kgPerUnit, 0);
  const final = termsFinal(pending ? goods : proforma.totalAmount, terms);
  const customerChanged = !!customerId && customerId !== String(proforma.customerId || '');
  const activeBranches = pending ? (customerChanged ? branchesOf : branches.length ? branches : branchesOf) : [];
  const branchError = pending && activeBranches.length > 0 && !activeBranches.includes(branch) ? 'شعبه را انتخاب کنید' : '';
  const error =
    branchError ||
    (pending && !lines.length ? 'حداقل یک کالا لازم است' : '') ||
    termsError(final, terms, true, settings.bankCards);

  const payload = () => ({
    ...termsPayload(final, terms),
    fulfillment: (fromFactory ? 'factory' : 'shop') as 'factory' | 'shop',
    ...(activeBranches.includes(branch)
      ? { branchName: branch }
      : customerChanged
        ? {}
        : { branchName: proforma.branchName || '' }),
    ...(customerChanged ? { customerId } : {}),
    ...(orderDate ? { orderDate } : {}),
    items: lines.map((l) => ({
      productId: l.productId,
      quantity: l.quantity,
      unitPrice: Math.round(l.unitPrice),
      factoryUnitCost: Math.round(l.factoryUnitCost || 0),
    })),
  });

  const patchLine = (productId: string, patch: Partial<EditLine>) =>
    setLines((prev) => prev.map((l) => (l.productId === productId ? { ...l, ...patch } : l)));

  const addLine = (productId: string) => {
    setAdding('');
    if (!productId) return;
    const product = catalog.find((p) => p._id === productId);
    if (!product) return;
    if (lines.some((l) => l.productId === productId)) {
      showNotification({ title: 'در پیش‌فاکتور هست', message: `${product.name} قبلاً به این سفارش اضافه شده.`, type: 'info' });
      return;
    }
    const price =
      (proforma.saleType === 'wholesale'
        ? product.priceWholesale
        : proforma.saleType === 'supermarket'
          ? product.priceSupermarket
          : proforma.saleType === 'distributor'
            ? product.priceDistributor
            : product.priceRetail) ||
      product.sellPrice ||
      0;
    setLines((prev) => [
      ...prev,
      {
        productId,
        productName: product.name,
        unit: product.unit || '',
        quantity: 1,
        unitPrice: price,
        factoryUnitCost: product.factoryPrice || product.buyPrice || 0,
        kgPerUnit: product.weightPerUnitKg || 0,
      },
    ]);
  };

  const save = async () => {
    try {
      setBusy('save');
      const p = await proformasService.update(proforma._id, payload());
      showNotification({ title: 'ذخیره شد', message: `شرایط پیش‌فاکتور ${p.number} به‌روز شد.`, type: 'success' });
      onChanged(p);
    } catch (err) {
      showNotification({ title: 'خطا', message: apiErrorMessage(err, 'ذخیره انجام نشد'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const ship = async () => {
    try {
      setBusy('ship');
      const { invoice, proforma: p } = await proformasService.ship(proforma._id, payload());
      showNotification({
        title: 'بار ارسال شد',
        message:
          fromFactory
            ? `پیش‌فاکتور ${p.number} به فاکتور ${invoice.invoiceNumber} تبدیل شد. از موجودی آریو کم نشد.`
            : `پیش‌فاکتور ${p.number} به فاکتور ${invoice.invoiceNumber} تبدیل و از انبار کسر شد.`,
        type: 'success',
      });
      onShipped(invoice, p);
    } catch (err) {
      showNotification({ title: 'ثبت نهایی انجام نشد', message: apiErrorMessage(err, 'خطا در ارسال'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    try {
      setBusy('cancel');
      const p = await proformasService.cancel(proforma._id);
      showNotification({ title: 'لغو شد', message: `پیش‌فاکتور ${p.number} لغو شد.`, type: 'info' });
      onChanged(p);
    } catch (err) {
      showNotification({ title: 'خطا', message: apiErrorMessage(err, 'لغو انجام نشد'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const share = async () => {
    try {
      setBusy('send');
      const p = await proformasService.send(proforma._id);
      onChanged(p);
      const text = proformaSms(p, settings);
      showNotification({ title: 'برای مشتری فرستاده شد', message: 'متن پیش‌فاکتور کپی شد و پیامک گوشی باز می‌شود.', type: 'success' });
      await openSms(p.customerPhone, text);
    } catch (err) {
      showNotification({ title: 'ارسال ثبت نشد', message: apiErrorMessage(err, 'خطا در ارسال به مشتری'), type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={`پیش‌فاکتور ${proforma.number}`}
      subtitle={`${proforma.customerName} · ${SALE_TYPE_LABELS[proforma.saleType]} · سفارش ${formatJalali(proforma.orderDate)} · ثبت ${formatJalali(proforma.createdAt)} ${formatClock(proforma.createdAt)}`}
      footer={
        pending ? (
          <div className="space-y-2">
            {error && <p className="text-[11px] text-rose-600 text-center">{error}</p>}
            <button
              onClick={ship}
              disabled={!!error || !!busy}
              className="w-full py-3.5 rounded-2xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-40 flex items-center justify-center gap-2 active:scale-[0.98]"
            >
              <Truck className="w-4 h-4" />
              {busy === 'ship' ? 'در حال ثبت نهایی…' : `ارسال شد — ثبت نهایی (${formatToman(final)})`}
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={save} disabled={!!error || !!busy} className="py-2.5 rounded-2xl bg-slate-100 text-slate-700 text-xs font-bold disabled:opacity-40">
                {busy === 'save' ? '…' : 'ذخیره تغییرات'}
              </button>
              {confirmCancel ? (
                <button onClick={cancel} disabled={!!busy} className="py-2.5 rounded-2xl bg-rose-600 text-white text-xs font-bold">
                  {busy === 'cancel' ? '…' : 'بله، لغو شود'}
                </button>
              ) : (
                <button onClick={() => setConfirmCancel(true)} className="py-2.5 rounded-2xl bg-rose-50 text-rose-600 border border-rose-200 text-xs font-bold flex items-center justify-center gap-1">
                  <Ban className="w-3.5 h-3.5" /> لغو پیش‌فاکتور
                </button>
              )}
            </div>
          </div>
        ) : undefined
      }
    >
      <div className="flex items-center justify-between">
        <span
          className={`text-[11px] font-bold px-2.5 py-1 rounded-full ${
            pending ? 'bg-amber-100 text-amber-800' : proforma.status === 'shipped' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'
          }`}
        >
          {PROFORMA_STATUS_LABELS[proforma.status]}
          {proforma.status === 'shipped' && proforma.invoiceNumber ? ` · ${proforma.invoiceNumber}` : ''}
        </span>
        <button onClick={share} disabled={busy === 'send'} className="text-[11px] font-bold text-sky-600 flex items-center gap-1 disabled:opacity-50">
          <Send className="w-3.5 h-3.5" /> {busy === 'send' ? 'در حال ارسال…' : 'ارسال به مشتری'}
        </button>
      </div>

      {pending && (
        <div className="grid grid-cols-1 gap-2">
          <div className="space-y-1">
            <div className="text-[11px] font-bold text-slate-500">مشتری</div>
            <select
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                setBranch('');
              }}
              className="w-full px-3 py-2.5 rounded-2xl border border-slate-200 text-xs text-slate-800 bg-white focus:outline-none focus:border-sky-500"
            >
              {!customers.some((c) => String(c._id) === customerId) && (
                <option value={customerId}>{proforma.customerName}</option>
              )}
              {customers.map((c) => (
                <option key={c._id} value={String(c._id)}>
                  {c.name}
                  {c.phoneNumber ? ` — ${c.phoneNumber}` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <div className="text-[11px] font-bold text-slate-500">تاریخ سفارش</div>
            <JalaliDateField value={orderDate} onChange={setOrderDate} title="تاریخ سفارش" />
          </div>
        </div>
      )}

      {(pending ? activeBranches.length > 0 : !!proforma.branchName) && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500">شعبه</div>
          {pending ? (
            <div className="flex flex-wrap gap-1.5">
              {activeBranches.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setBranch(name)}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border ${branch === name ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-600 border-slate-200'}`}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-xs font-bold text-slate-800">{proforma.branchName}</div>
          )}
        </div>
      )}
      {pending && factoryOn && (
        <button
          type="button"
          onClick={() => settings.factorySalesEnabled && setFromFactory((v) => !v)}
          className={`w-full flex items-center justify-between rounded-2xl border px-3 py-2.5 ${fromFactory ? 'bg-amber-50 border-amber-200' : 'bg-white border-slate-200'}`}
        >
          <span className="text-xs font-bold text-slate-800">ارسال از کارخانه</span>
          <span className={`w-5 h-5 rounded-md border flex items-center justify-center ${fromFactory ? 'bg-amber-500 border-amber-500 text-white' : 'bg-white border-slate-300'}`}>
            {fromFactory && <Check className="w-3.5 h-3.5" />}
          </span>
        </button>
      )}
      {pending && fromFactory && (
        <p className="text-[10px] text-amber-800 leading-5 -mt-2">
          با ارسال، از موجودی آریو کم نمی‌شود. سود با قیمت کارخانه و قیمت فروشی که همین‌جا می‌نویسید حساب می‌شود.
        </p>
      )}

      <div className="rounded-2xl border border-slate-200 divide-y divide-slate-100">
        {lines.map((l) => (
          <div key={l.productId} className="px-3 py-2.5 text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-slate-800 truncate">{l.productName}</div>
                <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                  {num(l.quantity, 2)} {l.unit}
                  {l.quantity * l.kgPerUnit ? ` · ${weight(l.quantity * l.kgPerUnit)}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono font-bold text-slate-700">{formatToman(Math.round(l.quantity * l.unitPrice))}</span>
                {pending && (
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.filter((row) => row.productId !== l.productId))}
                    className="w-7 h-7 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center"
                    aria-label={`حذف ${l.productName}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            {pending ? (
              <>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] text-slate-500 shrink-0">تعداد ({l.unit})</span>
                  <button
                    type="button"
                    onClick={() => patchLine(l.productId, { quantity: Math.max(0, r3(l.quantity - 1)) })}
                    className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 font-bold active:scale-95"
                  >
                    −
                  </button>
                  <input
                    value={String(l.quantity)}
                    onChange={(e) => patchLine(l.productId, { quantity: r3(Number(e.target.value.replace(/[^0-9.]/g, ''))) })}
                    inputMode="decimal"
                    className="flex-1 h-8 text-center font-mono font-bold rounded-lg border border-slate-200 focus:border-sky-500 outline-none text-slate-800"
                  />
                  <button
                    type="button"
                    onClick={() => patchLine(l.productId, { quantity: r3(l.quantity + 1) })}
                    className="w-8 h-8 rounded-lg bg-sky-600 text-white font-bold active:scale-95"
                  >
                    +
                  </button>
                </div>
                <span className="text-[10px] text-slate-500 block">قیمت فروش هر {l.unit}</span>
                <AmountInput value={l.unitPrice} onChange={(v) => patchLine(l.productId, { unitPrice: v })} />
                {fromFactory && (
                  <>
                    <span className="text-[10px] text-slate-500 block">قیمت کارخانه هر {l.unit}</span>
                    <AmountInput value={l.factoryUnitCost} onChange={(v) => patchLine(l.productId, { factoryUnitCost: v })} />
                  </>
                )}
              </>
            ) : (
              <div className="text-[10px] text-slate-400 font-mono">{formatToman(l.unitPrice)} هر {l.unit}</div>
            )}
          </div>
        ))}
        {pending && (
          <div className="px-3 py-2.5">
            <select
              value={adding}
              onChange={(e) => addLine(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-dashed border-sky-300 text-xs text-sky-700 bg-sky-50/50 focus:outline-none"
            >
              <option value="">+ افزودن کالا به پیش‌فاکتور</option>
              {catalog.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="flex items-center justify-between px-3 py-2.5 text-xs bg-slate-50">
          <span className="text-slate-500">جمع اقلام · {weight(pending ? totalKg : proforma.totalWeightKg)}</span>
          <span className="font-mono font-bold text-slate-800">{formatToman(pending ? goods : proforma.totalAmount)}</span>
        </div>
      </div>

      {pending ? (
        <PaymentTermsForm
          terms={terms}
          onChange={(patch) => setTerms((t) => ({ ...t, ...patch }))}
          subtotal={goods}
          showShipping
          hasCustomer
        />
      ) : (
        <div className="rounded-2xl bg-slate-50 p-3 text-xs space-y-1.5">
          <div className="flex justify-between">
            <span className="text-slate-500">هزینه ارسال</span>
            <span>
              {SHIPPING_PAYER_LABELS[proforma.shippingPayer]}
              {proforma.shippingCost ? ` · ${formatToman(proforma.shippingCost)}` : ''}
            </span>
          </div>
          <div className="flex justify-between font-bold">
            <span>مبلغ نهایی</span>
            <span className="font-mono">{formatToman(proforma.finalAmount)}</span>
          </div>
          {proforma.shippedAt && (
            <div className="flex justify-between text-slate-500">
              <span>تاریخ ارسال</span>
              <span>{formatJalali(proforma.shippedAt)}</span>
            </div>
          )}
        </div>
      )}
      {!!proforma.history?.length && (
        <div className="rounded-2xl border border-slate-200 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2.5 bg-slate-50 text-xs font-bold text-slate-700"
          >
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" /> تاریخچه تغییرات ({num(proforma.history.length)})
            </span>
            <span className="text-[10px] text-slate-400">{showHistory ? 'بستن' : 'نمایش'}</span>
          </button>
          {showHistory && (
            <div className="divide-y divide-slate-100">
              {[...proforma.history].reverse().map((rev, idx) => (
                <div key={`${rev.at}-${idx}`} className="px-3 py-2 text-[11px] space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-700">{PROFORMA_ACTION_LABELS[rev.action] || rev.action}</span>
                    <span className="text-[10px] text-slate-400 font-mono">
                      {formatJalali(rev.at)} {formatClock(rev.at)}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {rev.by}
                    {rev.summary ? ` · ${rev.summary}` : ''}
                  </div>
                  {rev.changes?.map((c) => (
                    <div key={c.field} className="text-[10px] text-slate-600">
                      <span className="font-bold">{c.label}</span>:{' '}
                      <span className="text-rose-600 line-through">{String(c.from ?? '—')}</span> →{' '}
                      <span className="text-emerald-700">{String(c.to ?? '—')}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
};
