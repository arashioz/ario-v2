import { parseDecimal } from './format';
import { sellFromBase } from './packPrice';
import type { PriceBoardProduct } from '../services/invoices.service';

export type RoundDir = 'near' | 'up' | 'down';

export type PriceDraft = {
  retail: number;
  supermarket: number;
  wholesale: number;
  agencyGap: number;
  agencyBase: number;
  feePerKg: number;
  feePerPack: number;
  kiloBase: number;
};

export type TierLock = Partial<Record<'retail' | 'supermarket' | 'wholesale', boolean>>;

export type PricingGlobals = {
  basePlain: string;
  marginPlain: string;
  globalProfitPct: string;
  retailPct: string;
  superPct: string;
  wholePct: string;
  roundStep: number;
  roundDir: RoundDir;
  gapPlain: string;
};

export const rowOf = (p: PriceBoardProduct): PriceDraft => ({
  retail: p.retail,
  supermarket: p.supermarket,
  wholesale: p.wholesale,
  agencyGap: p.agencyGap || 0,
  agencyBase: p.agencyBasePrice || 0,
  feePerKg: p.commissionUnit === 'kg' ? p.commissionAmount || 0 : 0,
  feePerPack: (p.packageFee || 0) + (p.commissionUnit === 'unit' ? p.commissionAmount || 0 : 0),
  kiloBase: p.basePerKg || 0,
});

export const buyBaseOf = (p: PriceBoardProduct) => p.lastPurchase?.price || p.buyPrice || 0;

export const kgOf = (p: PriceBoardProduct) => p.weightPerUnitKg || (p.unit === 'کیلوگرم' ? 1 : 0);

export const roundMoney = (n: number, step: number, dir: RoundDir) => {
  if (!(n > 0)) return 0;
  if (!(step > 1)) return Math.round(n);
  const q = n / step;
  const k = dir === 'up' ? Math.ceil(q - 1e-9) : dir === 'down' ? Math.floor(q + 1e-9) : Math.round(q);
  return Math.max(0, k * step);
};

/** Specific tier % wins; otherwise global profit %; otherwise null = keep current price. */
export const effectivePct = (specific: string, globalProfit: string): number | null => {
  if (specific.trim() !== '') {
    const n = parseDecimal(specific);
    return Number.isFinite(n) ? n : null;
  }
  if (globalProfit.trim() !== '') {
    const n = parseDecimal(globalProfit);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

export const basePerKgOf = (p: PriceBoardProduct, row: PriceDraft, globals: PricingGlobals) => {
  const kg = kgOf(p);
  const buy = buyBaseOf(p);
  const buyPerKg = kg > 0 && buy > 0 ? buy / kg : buy;
  const globalBase = Number(globals.basePlain);
  if (globalBase > 0) return globalBase;
  if (row.kiloBase > 0) return row.kiloBase;
  return buyPerKg;
};

export const quoteTierPrice = (
  p: PriceBoardProduct,
  row: PriceDraft,
  pct: number | null,
  globals: PricingGlobals,
  current: number,
): number => {
  if (pct === null) return current;
  const kg = kgOf(p);
  const basePerKg = basePerKgOf(p, row, globals);
  if (!(basePerKg > 0)) return current;
  const margin = Math.max(0, Math.round(parseDecimal(globals.marginPlain) || 0));
  return roundMoney(
    sellFromBase({
      basePerKg,
      feePerKg: row.feePerKg,
      feePerPack: row.feePerPack,
      percent: pct,
      kg,
      marginPerPack: margin,
    }).pack,
    globals.roundStep,
    globals.roundDir,
  );
};

export const recomputeTiers = (
  p: PriceBoardProduct,
  row: PriceDraft,
  globals: PricingGlobals,
  lock: TierLock = {},
): PriceDraft => {
  const rPct = effectivePct(globals.retailPct, globals.globalProfitPct);
  const sPct = effectivePct(globals.superPct, globals.globalProfitPct);
  const wPct = effectivePct(globals.wholePct, globals.globalProfitPct);
  return {
    ...row,
    retail: lock.retail ? row.retail : quoteTierPrice(p, row, rPct, globals, row.retail),
    supermarket: lock.supermarket ? row.supermarket : quoteTierPrice(p, row, sPct, globals, row.supermarket),
    wholesale: lock.wholesale ? row.wholesale : quoteTierPrice(p, row, wPct, globals, row.wholesale),
  };
};

export const recomputeAgency = (p: PriceBoardProduct, row: PriceDraft, globals: PricingGlobals): PriceDraft => {
  const buy = buyBaseOf(p);
  const gap = Math.max(0, Math.round(Number(globals.gapPlain) || 0));
  if (!(buy > 0) || !(gap > 0)) return row;
  const agencyBase = roundMoney(buy + gap, globals.roundStep, globals.roundDir);
  return {
    ...row,
    agencyGap: Math.max(0, agencyBase - buy),
    agencyBase,
  };
};

export const riseOf = (price: number, base: number) => {
  if (!(base > 0) || !(price > 0)) return '';
  const pct = Math.round(((price - base) / base) * 1000) / 10;
  return `${pct > 0 ? '+' : ''}${pct.toLocaleString('fa-IR', { maximumFractionDigits: 1 })}٪`;
};