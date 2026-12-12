import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, Truck } from 'lucide-react';
import { proformasService } from '../../services/proformas.service';
import { formatToman, num, weight } from '../../lib/format';

/** Home widget: loads that are packed and waiting to leave the warehouse. */
export const ReadyToShipCard: React.FC<{ refreshKey?: unknown }> = ({ refreshKey }) => {
  const navigate = useNavigate();
  const [s, setS] = useState<{ pendingCount: number; pendingAmount: number; pendingKg: number } | null>(null);

  useEffect(() => {
    proformasService
      .summary()
      .then(setS)
      .catch(() => undefined);
  }, [refreshKey]);

  const count = s?.pendingCount || 0;
  return (
    <button
      type="button"
      onClick={() => navigate('/proformas')}
      className="w-full bg-white rounded-[24px] p-4 shadow-[0_1px_0_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.04)] text-right active:scale-[0.99] transition"
    >
      <div className="flex items-center justify-between">
        <span className="text-xs text-slate-400">بار آماده ارسال</span>
        <span className="w-7 h-7 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
          <Truck className="w-4 h-4" />
        </span>
      </div>
      <div className="flex items-end justify-between gap-2 mt-1">
        <div className="min-w-0">
          <div className={`text-sm font-semibold ${count ? 'text-amber-800' : 'text-slate-500'}`}>
            {s ? `${num(count)} پیش‌فاکتور` : '...'}
          </div>
          <span className="text-[10px] text-slate-400 block mt-1 font-mono">
            {s && count ? `${formatToman(s.pendingAmount)} · ${weight(s.pendingKg)}` : 'باری منتظر ارسال نیست'}
          </span>
        </div>
        <span className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-bold text-sky-700">
          لیست
          <ChevronLeft className="w-3.5 h-3.5" />
        </span>
      </div>
    </button>
  );
};
