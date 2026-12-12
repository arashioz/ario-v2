import { api } from './api';
import { apiErrorMessage, type CreateInvoiceInput, type DepositAccounts, type Invoice, type InvoiceItem, type ShippingPayer, type SplitDetails } from './invoices.service';

export type ProformaStatus = 'pending' | 'shipped' | 'cancelled';
export type ProformaAction = 'update' | 'send' | 'ship' | 'cancel';

/** One field that a revision changed, as recorded by the server. */
export interface ProformaChange {
  field: string;
  label: string;
  from?: unknown;
  to?: unknown;
}

/** One recorded revision: who touched the pre-invoice, what for and what changed. */
export interface ProformaRevision {
  at: string;
  by: string;
  action: ProformaAction;
  summary: string;
  changes: ProformaChange[];
}

export interface Proforma {
  _id: string;
  number: string;
  status: ProformaStatus;
  saleType: 'retail' | 'supermarket' | 'wholesale' | 'distributor';
  fulfillment?: 'shop' | 'factory';
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  branchName?: string;
  orderDate: string;
  items: InvoiceItem[];
  totalAmount: number;
  discount: number;
  finalAmount: number;
  totalWeightKg: number;
  paymentMethod: Invoice['paymentMethod'];
  splitDetails?: SplitDetails;
  depositAccounts?: DepositAccounts;
  paidAmount: number;
  dueDays?: number;
  shippingPayer: ShippingPayer;
  shippingCost: number;
  notes?: string;
  invoiceId?: string;
  invoiceNumber?: string;
  shippedAt?: string;
  cancelledAt?: string;
  createdByName: string;
  createdAt: string;
  /** Every edit/send/ship/cancel, newest last. */
  history?: ProformaRevision[];
  lastSentAt?: string;
  sentCount?: number;
}

export interface ProformaTerms {
  shippingPayer?: ShippingPayer;
  shippingCost?: number;
  paymentMethod?: Invoice['paymentMethod'];
  splitDetails?: SplitDetails;
  depositAccounts?: DepositAccounts;
  paidAmount?: number;
  discount?: number;
  dueDays?: number;
  notes?: string;
  branchName?: string;
  /** Move the order to another customer. */
  customerId?: string;
  /** Order date (ISO or YYYY-MM-DD). */
  orderDate?: string;
  fulfillment?: 'shop' | 'factory';
  /** The whole line list: quantity 0 drops the line, a new productId adds one. */
  items?: { productId: string; unitPrice: number; factoryUnitCost?: number; quantity?: number }[];
}

export const PROFORMA_ACTION_LABELS: Record<ProformaAction, string> = {
  update: 'ویرایش',
  send: 'ارسال به مشتری',
  ship: 'ارسال بار',
  cancel: 'لغو',
};

export const PROFORMA_STATUS_LABELS: Record<ProformaStatus, string> = {
  pending: 'در انتظار ارسال',
  shipped: 'ارسال و نهایی شد',
  cancelled: 'لغو شده',
};

/** Older servers reject dueDays with forbidNonWhitelisted. Drop it and retry once. */
const withoutDueDays = <T extends { dueDays?: number }>(terms: T): Omit<T, 'dueDays'> => {
  const rest = { ...terms };
  delete rest.dueDays;
  return rest;
};

const staleDueDays = (err: unknown) => apiErrorMessage(err, '').includes('dueDays');

export const proformasService = {
  async create(input: CreateInvoiceInput): Promise<Proforma> {
    return (await api.post('/proformas', input)).data;
  },
  async list(status: ProformaStatus | 'all' = 'pending'): Promise<Proforma[]> {
    return (await api.get('/proformas', { params: { status } })).data;
  },
  async summary(): Promise<{ pendingCount: number; pendingAmount: number; pendingKg: number }> {
    return (await api.get('/proformas/summary')).data;
  },
  async update(id: string, terms: ProformaTerms): Promise<Proforma> {
    try {
      return (await api.patch(`/proformas/${id}`, terms)).data;
    } catch (err) {
      if (terms.dueDays == null || !staleDueDays(err)) throw err;
      return (await api.patch(`/proformas/${id}`, withoutDueDays(terms))).data;
    }
  },
  async ship(id: string, terms: ProformaTerms & { date?: string }): Promise<{ proforma: Proforma; invoice: Invoice }> {
    try {
      return (await api.post(`/proformas/${id}/ship`, terms)).data;
    } catch (err) {
      if (terms.dueDays == null || !staleDueDays(err)) throw err;
      return (await api.post(`/proformas/${id}/ship`, withoutDueDays(terms))).data;
    }
  },
  async cancel(id: string): Promise<Proforma> {
    return (await api.post(`/proformas/${id}/cancel`)).data;
  },
  /** Records that the sheet was sent to the customer (SMS/share is done by the caller). */
  async send(id: string): Promise<Proforma> {
    return (await api.post(`/proformas/${id}/send`)).data;
  },
};
