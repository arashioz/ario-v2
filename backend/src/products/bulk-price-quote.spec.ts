import { quoteBulkPrices } from './products.service';
import type { Product } from './schemas/product.schema';
import type { BulkPriceUpdateDto } from './dto/product-operations.dto';

const prod = (over: Partial<Product> = {}): Product =>
  ({
    name: 'نمونه',
    unit: 'بسته',
    buyPrice: 100_000,
    sellPrice: 150_000,
    priceRetail: 150_000,
    priceSupermarket: 145_000,
    priceWholesale: 140_000,
    stock: 10,
    ...over,
  }) as Product;

describe('bulk price quotes', () => {
  it('adds percentage to retail tiers', () => {
    const dto: BulkPriceUpdateDto = { type: 'percentage', value: 10, roundTo: 1000 };
    const next = quoteBulkPrices(prod(), dto);
    expect(next.after).toBe(165_000);
    expect(next.changed).toBe(true);
  });

  it('skips base change when buy price is zero', () => {
    const dto: BulkPriceUpdateDto = { type: 'base', value: 10, roundTo: 1000 };
    const next = quoteBulkPrices(prod({ buyPrice: 0 }), dto);
    expect(next.skipped).toBe('قیمت خرید ندارد');
  });
});