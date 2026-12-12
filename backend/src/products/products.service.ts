import {
  Injectable,
  NotFoundException,
  Logger,
  OnModuleInit,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { Product, ProductDocument } from './schemas/product.schema';
import { StockCount, StockCountDocument } from './schemas/stock-count.schema';
import { SettingsService } from '../settings/settings.service';
import { channelPrices, channelPricesForAll, CategoryBasePrice } from './automatic-pricing';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import {
  UpdatePriceDto,
  UpdateStockDto,
  BulkPriceUpdateDto,
  ApplyStockCountDto,
} from './dto/product-operations.dto';

const IMAGE_DIR = join(process.cwd(), 'uploads', 'products');
const IMAGE_NAME = /^[a-f0-9]{24}-[A-Za-z0-9_-]+\.(jpg|png|webp)$/;

/** Detects the image type from magic bytes; the client-sent mimetype is not trusted. */
function imageExt(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

const shownPrice = (tier: number | undefined, fallback: number) => (tier && tier > 0 ? tier : fallback);

const roundMoney = (n: number, step?: number) => {
  const s = step && step > 1 ? step : 1;
  return Math.round(n / s) * s;
};

export interface BulkPricePreview {
  name: string;
  unit: string;
  buy: number;
  stock: number;
  before: number;
  after: number;
  beforeSupermarket: number;
  afterSupermarket: number;
  beforeWholesale: number;
  afterWholesale: number;
  /** Retail profit per stock unit, before and after the change. */
  profitBefore: number;
  profitAfter: number;
  buyAfter?: number;
  skipped?: string;
}

/** Prices the shop actually sells at (tiers), not the unused base field alone. */
export function quoteBulkPrices(prod: Product, dto: BulkPriceUpdateDto) {
  const before = shownPrice(prod.priceRetail, prod.sellPrice);
  const beforeSupermarket = shownPrice(prod.priceSupermarket, before);
  const beforeWholesale = shownPrice(prod.priceWholesale, before);
  const buy = prod.buyPrice || 0;
  const stock = prod.stock || 0;
  const step = dto.roundTo ?? 1000;
  const profitBefore = before - buy;
  const base = {
    buy,
    stock,
    before,
    after: before,
    beforeSupermarket,
    afterSupermarket: beforeSupermarket,
    beforeWholesale,
    afterWholesale: beforeWholesale,
    profitBefore,
    profitAfter: profitBefore,
    buyAfter: buy,
    changed: false,
    skipped: undefined as string | undefined,
    reason: '',
  };

  if (dto.type === 'round') {
    const after = roundMoney(before, step);
    const afterSupermarket = roundMoney(beforeSupermarket, step);
    const afterWholesale = roundMoney(beforeWholesale, step);
    const buyAfter = buy > 0 ? roundMoney(buy, step) : 0;
    const changed =
      after !== before || afterSupermarket !== beforeSupermarket || afterWholesale !== beforeWholesale || buyAfter !== buy;
    return {
      ...base,
      after,
      afterSupermarket,
      afterWholesale,
      buyAfter,
      profitAfter: after - (buyAfter || buy),
      changed,
      reason: `گرد کردن قیمت‌ها به ${step.toLocaleString('fa-IR')} تومان`,
    };
  }

  if (dto.type === 'base') {
    if (buy <= 0) return { ...base, skipped: 'قیمت خرید ندارد' };
    const buyAfter = Math.max(0, roundMoney(buy * (1 + dto.value / 100), step));
    const scale = buyAfter / buy;
    const after = Math.max(roundMoney(before * scale, step), buyAfter);
    const afterSupermarket = Math.max(roundMoney(beforeSupermarket * scale, step), buyAfter);
    const afterWholesale = Math.max(roundMoney(beforeWholesale * scale, step), buyAfter);
    const changed =
      buyAfter !== buy || after !== before || afterSupermarket !== beforeSupermarket || afterWholesale !== beforeWholesale;
    return {
      ...base,
      after,
      afterSupermarket,
      afterWholesale,
      buyAfter,
      profitAfter: after - buyAfter,
      changed,
      reason: `قیمت پایه ${dto.value}٪`,
    };
  }

  if (dto.type === 'profit') {
    if (buy <= 0) return { ...base, skipped: 'قیمت خرید ندارد' };
    const after = Math.max(roundMoney(buy * (1 + dto.value / 100), step), buy);
    const superRatio = before > 0 ? beforeSupermarket / before : 1;
    const wholeRatio = before > 0 ? beforeWholesale / before : 1;
    const afterSupermarket = Math.max(roundMoney(after * superRatio, step), buy);
    const afterWholesale = Math.max(roundMoney(after * wholeRatio, step), buy);
    const changed = after !== before || afterSupermarket !== beforeSupermarket || afterWholesale !== beforeWholesale;
    return {
      ...base,
      after,
      afterSupermarket,
      afterWholesale,
      profitAfter: after - buy,
      changed,
      skipped: undefined,
      reason: `سود ${dto.value}٪ روی قیمت خرید`,
    };
  }

  const apply = (n: number) => {
    const raw = dto.type === 'percentage' ? n * (1 + dto.value / 100) : n + dto.value;
    return Math.max(0, roundMoney(raw, step));
  };
  const after = apply(before);
  const afterSupermarket = apply(beforeSupermarket);
  const afterWholesale = apply(beforeWholesale);
  const changed = after !== before || afterSupermarket !== beforeSupermarket || afterWholesale !== beforeWholesale;
  return {
    ...base,
    after,
    afterSupermarket,
    afterWholesale,
    profitAfter: after - buy,
    changed,
    skipped: undefined,
    reason: `تغییر گروهی قیمت (${dto.value}${dto.type === 'percentage' ? '%' : ' تومان'})`,
  };
}

const kgPerUnit = (p: Pick<Product, 'weightPerUnitKg' | 'hasDualUnit' | 'secondaryUnit' | 'unitRatio' | 'unit'>) =>
  p.weightPerUnitKg ||
  (p.hasDualUnit && p.secondaryUnit === 'کیلوگرم' ? p.unitRatio || 0 : 0) ||
  (p.unit === 'کیلوگرم' ? 1 : 0);

export type CatalogTier = 'retail' | 'supermarket' | 'wholesale';

@Injectable()
export class ProductsService implements OnModuleInit {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    @InjectModel(Product.name)
    private productModel: Model<ProductDocument>,
    @InjectModel(StockCount.name)
    private stockCountModel: Model<StockCountDocument>,
    private settings: SettingsService,
  ) {}

  async onModuleInit() {
    await this.seedInitialProducts();
    await this.ensureSkus().catch(() => undefined);
    await this.ensureBarcodes().catch(() => undefined);
  }

  private async nextSku(): Promise<string> {
    const last = await this.productModel.findOne({ sku: /^AR-\d+$/ }).sort({ sku: -1 }).select('sku').lean().exec();
    const n = last?.sku ? Number(String(last.sku).slice(3)) + 1 : (await this.productModel.countDocuments()) + 1;
    return `AR-${String(Number.isFinite(n) && n > 0 ? n : 1).padStart(5, '0')}`;
  }

  private async ensureSkus() {
    const missing = await this.productModel.find({ $or: [{ sku: { $exists: false } }, { sku: '' }, { sku: null }] }).select('_id').exec();
    for (const product of missing) {
      await this.productModel.updateOne({ _id: product._id }, { $set: { sku: await this.nextSku() } }).exec();
    }
  }

  /** EAN-13 with Iran prefix 626. Existing codes are left alone. */
  private ean13Check(d12: string) {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
    return String((10 - (sum % 10)) % 10);
  }

  private async nextBarcode(used: Set<string>): Promise<string> {
    let n = used.size + 1;
    for (;;) {
      const body = `626${String(n).padStart(9, '0')}`;
      const code = body + this.ean13Check(body);
      if (!used.has(code)) {
        used.add(code);
        return code;
      }
      n += 1;
    }
  }

  private async ensureBarcodes() {
    const products = await this.productModel.find().select('_id barcode').exec();
    const used = new Set(
      products.map((p) => String(p.barcode || '').trim()).filter((code) => /^\d{8,14}$/.test(code)),
    );
    for (const product of products) {
      const current = String(product.barcode || '').trim();
      if (/^\d{8,14}$/.test(current)) continue;
      await this.productModel.updateOne({ _id: product._id }, { $set: { barcode: await this.nextBarcode(used) } }).exec();
    }
  }

  private async seedInitialProducts() {
    try {
      const count = await this.productModel.countDocuments();
      if (count === 0) {
        this.logger.log('Seeding initial products for Ario store...');

        const sampleProducts = [
          {
            name: 'برنج طارم هاشمی درجه یک (کیسه ۱۰ کیلویی)',
            barcode: '6260123456781',
            category: 'خواربار و برنج',
            unit: 'کیسه',
            buyPrice: 950000,
            sellPrice: 1180000,
            stock: 24,
            minStockAlert: 5,
            description: 'برنج معطر گیلان محصول امسال',
          },
          {
            name: 'روغن آفتابگردان ۱.۵ لیتری لادن',
            barcode: '6260123456782',
            category: 'روغن و چربی‌ها',
            unit: 'بطری',
            buyPrice: 98000,
            sellPrice: 125000,
            stock: 3, // Low stock on purpose for testing alerts!
            minStockAlert: 10,
            description: 'تصفیه شده با ویتامین D',
          },
          {
            name: 'رب گوجه فرنگی ۸۰۰ گرمی روژین',
            barcode: '6260123456783',
            category: 'کنسرو و رب',
            unit: 'قوطی',
            buyPrice: 52000,
            sellPrice: 68000,
            stock: 45,
            minStockAlert: 8,
            description: 'قوطی کلیددار درجه یک',
          },
          {
            name: 'چای سیاه شکسته ممتاز سیلان ۵۰۰ گرمی',
            barcode: '6260123456784',
            category: 'نوشیدنی و چای',
            unit: 'بسته',
            buyPrice: 210000,
            sellPrice: 265000,
            stock: 18,
            minStockAlert: 6,
            description: 'طعم و عطر طبیعی بدون اسانس',
          },
          {
            name: 'ماکارونی ۷۰۰ گرمی زر ماکارون ۱.۲',
            barcode: '6260123456785',
            category: 'خواربار و برنج',
            unit: 'بسته',
            buyPrice: 24000,
            sellPrice: 31000,
            stock: 4, // Low stock on purpose!
            minStockAlert: 12,
            description: 'غنی شده با فیبر و ویتامین',
          },
          {
            name: 'پنیر سفید قالبی ۴۰۰ گرمی پگاه',
            barcode: '6260123456786',
            category: 'لبنیات',
            unit: 'قوطی',
            buyPrice: 42000,
            sellPrice: 53000,
            stock: 22,
            minStockAlert: 6,
            description: 'پاستوریزه و هموژنیزه',
          },
          {
            name: 'مایع ظرفشویی ۴ لیتری پریل لیمویی',
            barcode: '6260123456787',
            category: 'شوینده و بهداشتی',
            unit: 'گالن',
            buyPrice: 145000,
            sellPrice: 189000,
            stock: 15,
            minStockAlert: 4,
            description: 'قدرت چربی‌زدایی بالا',
          },
        ];

        for (const item of sampleProducts) {
          await this.productModel.create({
            ...item,
            isActive: true,
            priceHistory: [
              {
                oldPrice: Math.round(item.sellPrice * 0.9),
                newPrice: item.sellPrice,
                reason: 'قیمت پایه اولیه سیستم',
                changedByName: 'سیستم آریو',
                date: new Date(),
              },
            ],
          });
        }

        this.logger.log('Initial sample products seeded successfully.');
      }

      const dualUnitCount = await this.productModel.countDocuments({ hasDualUnit: true });
      if (dualUnitCount === 0) {
        this.logger.log('Seeding sample dual-unit nylon products...');
        await this.productModel.create({
          name: 'نایلون عریض درجه یک (طرح ۵)',
          barcode: '626099990001',
          category: 'نایلون و پلاستیک',
          unit: 'بسته',
          hasDualUnit: true,
          secondaryUnit: 'کیلوگرم',
          unitRatio: 3,
          weightPerUnitKg: 3,
          buyPrice: 75000,
          sellPrice: 99000,
          stock: 450,
          minStockAlert: 50,
          description: 'نایلون شفاف ضخیم عرض ۵ - هر بسته دقیقا ۳ کیلوگرم',
          isActive: true,
          priceHistory: [
            {
              oldPrice: 90000,
              newPrice: 99000,
              reason: 'قیمت پایه اولیه سیستم',
              changedByName: 'سیستم آریو',
              date: new Date(),
            },
          ],
        });

        await this.productModel.create({
          name: 'کیسه نایلون دسته‌دار موزی (سایز بزرگ)',
          barcode: '626099990002',
          category: 'نایلون و پلاستیک',
          unit: 'بسته',
          hasDualUnit: true,
          secondaryUnit: 'کیلوگرم',
          unitRatio: 2.5,
          weightPerUnitKg: 2.5,
          buyPrice: 65000,
          sellPrice: 85000,
          stock: 200,
          minStockAlert: 20,
          description: 'هر بسته معادل ۲.۵ کیلوگرم خالص',
          isActive: true,
          priceHistory: [
            {
              oldPrice: 80000,
              newPrice: 85000,
              reason: 'قیمت پایه اولیه سیستم',
              changedByName: 'سیستم آریو',
              date: new Date(),
            },
          ],
        });
      }
    } catch (err) {
      this.logger.error('Failed to seed products', err);
    }
  }

  async create(createProductDto: CreateProductDto, recordedByName?: string): Promise<ProductDocument> {
    const calculatedWeight =
      createProductDto.weightPerUnitKg ||
      (createProductDto.hasDualUnit && createProductDto.secondaryUnit === 'کیلوگرم'
        ? createProductDto.unitRatio
        : createProductDto.unit === 'کیلوگرم'
        ? 1
        : 0);

    const product = new this.productModel({
      ...createProductDto,
      weightPerUnitKg: calculatedWeight,
      category: createProductDto.category || 'عمومی',
      unit: createProductDto.unit || 'عدد',
      buyPrice: createProductDto.buyPrice || 0,
      stock: 0,
      openingStock: 0,
      minStockAlert: createProductDto.minStockAlert ?? 5,
      isActive: true,
      priceHistory: [
        {
          oldPrice: createProductDto.sellPrice,
          newPrice: createProductDto.sellPrice,
          reason: 'تعریف اولیه محصول',
          changedByName: recordedByName || 'کاربر سیستم',
          date: new Date(),
        },
      ],
    });

    if (!product.sku) product.sku = await this.nextSku();
    if (!String(product.barcode || '').trim()) {
      const used = new Set(
        (await this.productModel.find({ barcode: { $exists: true, $nin: [null, ''] } }).select('barcode').lean().exec())
          .map((p) => String(p.barcode).trim())
          .filter(Boolean),
      );
      product.barcode = await this.nextBarcode(used);
    }
    if (product.autoPricing) {
      const settings = await this.settings.get();
      const tiers = channelPrices(product, settings.categoryBasePrices?.find((r) => r.category === product.category));
      product.sellPrice = product.priceRetail = tiers.retail;
      product.priceSupermarket = tiers.supermarket;
      product.priceWholesale = tiers.wholesale;
      product.priceDistributor = tiers.distributor;
      product.priceHistory[0].oldPrice = product.priceHistory[0].newPrice = tiers.retail;
    }
    return product.save();
  }

  /** Checkout needs current prices and stock, not each product's complete price history. */
  async findForSale() {
    return this.productModel.find({ isActive: true })
      .select('-priceHistory -description -__v')
      .sort({ updatedAt: -1 }).lean().exec();
  }

  async findAll(query?: {
    search?: string;
    category?: string;
    lowStockOnly?: boolean;
  }): Promise<ProductDocument[]> {
    const filterObj: any = { isActive: true };

    if (query?.category && query.category !== 'all') {
      filterObj.category = query.category;
    }

    if (query?.search && query.search.trim()) {
      const s = query.search.trim();
      filterObj.$or = [
        { name: { $regex: s, $options: 'i' } },
        { barcode: { $regex: s, $options: 'i' } },
        { category: { $regex: s, $options: 'i' } },
        { subcategory: { $regex: s, $options: 'i' } },
      ];
    }

    if (query?.lowStockOnly) {
      filterObj.$expr = { $lte: ['$stock', '$minStockAlert'] };
    }

    return this.productModel.find(filterObj).sort({ updatedAt: -1 }).exec();
  }

  /** Rename a category on every product, or a subcategory inside one category. */
  async renameGroup(opts: { level: 'category' | 'subcategory'; from: string; to: string; parent?: string }) {
    const from = opts.from.trim();
    const to = opts.to.trim();
    if (!from || !to) throw new BadRequestException('نام دسته خالی است');
    if (from === to) return { modified: 0, from, to };

    if (opts.level === 'subcategory') {
      const parent = (opts.parent || '').trim();
      if (!parent) throw new BadRequestException('سردسته مشخص نیست');
      const filter =
        from === 'اصلی'
          ? { isActive: true, category: parent, $or: [{ subcategory: '' }, { subcategory: 'اصلی' }, { subcategory: { $exists: false } }] }
          : { isActive: true, category: parent, subcategory: from };
      const res = await this.productModel.updateMany(filter, { $set: { subcategory: to === 'اصلی' ? '' : to } }).exec();
      return { modified: res.modifiedCount, from, to };
    }

    const res = await this.productModel.updateMany({ isActive: true, category: from }, { $set: { category: to } }).exec();
    const settings = await this.settings.get();
    if ((settings.categoryOrder || []).includes(from)) {
      settings.categoryOrder = settings.categoryOrder.map((c) => (c === from ? to : c));
      await settings.save();
    }
    return { modified: res.modifiedCount, from, to };
  }

  async findOne(id: string): Promise<ProductDocument> {
    const product = await this.productModel.findById(id).exec();
    if (!product || !product.isActive) {
      throw new NotFoundException('کالای مورد نظر یافت نشد');
    }
    return product;
  }

  async setFactoryPrice(id: string, price: number | null) {
    if (price !== null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 1e12))
      throw new BadRequestException('قیمت کارخانه نامعتبر است');
    await this.findOne(id);
    return this.productModel.findByIdAndUpdate(id, { $set: { factoryPrice: price === null ? null : Math.round(price) } }, { new: true }).exec();
  }

  async update(id: string, updateDto: UpdateProductDto): Promise<ProductDocument> {
    const set: any = { ...updateDto };
    delete set.stock;
    delete set.stockAdjust;
    delete set.openingStock;
    const existing = await this.findOne(id);
    const priceChanged = ['sellPrice', 'priceRetail', 'priceSupermarket', 'priceWholesale', 'priceDistributor'].some((k) => set[k] !== undefined && set[k] !== existing[k]);
    if (priceChanged) set.priceSetAt = new Date();
    const product = await this.productModel
      .findByIdAndUpdate(id, { $set: set, ...(priceChanged ? { $unset: { priceCostBasisPerKg: 1 } } : {}) }, { new: true })
      .exec();

    if (!product) {
      throw new NotFoundException('کالا یافت نشد');
    }
    return product;
  }

  /** Writes the three sale prices used by the catalog and the sale screen. */
  async applyChannelPrices(
    items: { productId: string; retail: number; supermarket: number; wholesale: number; agencyBasePrice?: number; agencyGap?: number; commissionAmount?: number; commissionUnit?: string; packageFee?: number; basePerKg?: number }[],
    actor: string,
  ) {
    const clean = (items || []).filter((it) => it && Types.ObjectId.isValid(String(it.productId || '')));
    if (!clean.length) throw new BadRequestException('کالایی برای قیمت‌گذاری نیست');
    const money = (n: unknown) => {
      const v = Math.round(Number(n) || 0);
      if (!Number.isFinite(v) || v < 0 || v > 1e12) throw new BadRequestException('قیمت نامعتبر است');
      return v;
    };
    const products = await this.productModel.find({ _id: { $in: clean.map((it) => it.productId) } });
    const byId = new Map(products.map((p) => [String(p._id), p]));
    const ops = clean.flatMap((it) => {
      const product = byId.get(String(it.productId));
      if (!product) return [];
      const retail = money(it.retail);
      const supermarket = money(it.supermarket) || retail;
      const wholesale = money(it.wholesale) || retail;
      const agencyBasePrice = money(it.agencyBasePrice);
      const agencyGap = money(it.agencyGap);
      const basePerKg = money(it.basePerKg);
      if (!(retail > 0) && !(agencyBasePrice > 0)) throw new BadRequestException(`قیمت تکی یا قیمت پایه «${product.name}» را وارد کنید`);
      return [{ updateOne: { filter: { _id: product._id }, update: {
        $set: {
          ...(retail > 0 ? { sellPrice: retail, priceRetail: retail, priceSupermarket: supermarket, priceWholesale: wholesale, priceDistributor: wholesale } : {}),
          agencyBasePrice,
          agencyGap,
          commissionAmount: money(it.commissionAmount),
          commissionUnit: 'kg',
          packageFee: money(it.packageFee),
          priceCostBasisPerKg: basePerKg,
          priceSetAt: new Date(),
          autoPricing: false,
        },
        $push: { priceHistory: { $each: [{ oldPrice: product.sellPrice, newPrice: retail, reason: 'تعیین قیمت فروش', changedByName: actor, date: new Date() }], $position: 0, $slice: 40 } },
      } } }];
    });
    if (ops.length) await this.productModel.bulkWrite(ops);
    return { modified: ops.length };
  }

  async saveCategoryPrice(rule: CategoryBasePrice, actor: string) {
    const category = String(rule.category || '').trim();
    const pct = (n: unknown) => Math.min(1000, Math.max(0, Math.round(Number(n) || 0)));
    if (!category || !Number.isFinite(rule.amount) || rule.amount < 0 || rule.amount > 1e12 || !['kg', 'unit'].includes(rule.unit))
      throw new BadRequestException('دسته‌بندی، مبلغ یا واحد قیمت پایه نامعتبر است');
    const next: CategoryBasePrice = {
      category,
      amount: rule.amount,
      unit: rule.unit,
      retailPercent: pct(rule.retailPercent),
      supermarketPercent: pct(rule.supermarketPercent),
      wholesalePercent: pct(rule.wholesalePercent),
      distributorPercent: pct(rule.distributorPercent),
    };
    const products = await this.productModel.find({ category, isActive: true });
    const changes: { product: ProductDocument; tiers: ReturnType<typeof channelPrices> }[] = [];
    const skipped: string[] = [];
    for (const product of products) {
      try {
        const source = typeof product.toObject === 'function' ? product.toObject() : product;
        const priced = next.unit === 'kg' ? { ...source, basePrice: next.amount } : source;
        changes.push({ product, tiers: channelPricesForAll(priced, next) });
      } catch {
        skipped.push(product.name);
      }
    }
    const settings = await this.settings.get();
    settings.categoryBasePrices = [...(settings.categoryBasePrices || []).filter((r) => r.category !== category), next];
    settings.markModified('categoryBasePrices');
    await settings.save();
    if (changes.length) await this.productModel.bulkWrite(changes.map(({ product, tiers }) => ({ updateOne: {
      filter: { _id: product._id, category },
      update: {
        $set: {
          sellPrice: tiers.retail,
          priceRetail: tiers.retail,
          priceSupermarket: tiers.supermarket,
          priceWholesale: tiers.wholesale,
          priceDistributor: tiers.distributor,
          priceSetAt: new Date(),
          autoPricing: true,
          ...(next.unit === 'kg' ? { basePrice: next.amount } : {}),
        },
        $unset: { priceCostBasisPerKg: 1 },
        $push: { priceHistory: { $each: [{ oldPrice: product.sellPrice, newPrice: tiers.retail, reason: 'تغییر قیمت پایه و درصد دسته', changedByName: actor, date: new Date() }], $position: 0, $slice: 40 } },
      },
    } })));
    return { modified: changes.length, skipped };
  }

  async updatePrice(
    id: string,
    dto: UpdatePriceDto,
    recordedByName: string,
  ): Promise<ProductDocument> {
    const product = await this.findOne(id);

    const oldPrice = product.sellPrice;
    product.sellPrice = dto.newSellPrice;
    // The POS prices from the tiers; the retail tier is the base sell price.
    product.priceRetail = dto.newSellPrice;
    if (dto.priceSupermarket !== undefined) product.priceSupermarket = dto.priceSupermarket;
    if (dto.priceWholesale !== undefined) product.priceWholesale = dto.priceWholesale;
    if (dto.priceWholesale !== undefined) product.priceDistributor = dto.priceWholesale;
    product.priceSetAt = new Date();
    product.priceCostBasisPerKg = dto.costBasisPerKg && dto.costBasisPerKg > 0 ? dto.costBasisPerKg : undefined;

    if (dto.newBuyPrice !== undefined && dto.newBuyPrice >= 0) {
      product.buyPrice = dto.newBuyPrice;
    }

    product.priceHistory.unshift({
      oldPrice,
      newPrice: dto.newSellPrice,
      reason: dto.reason || 'تغییر قیمت پایه کالا',
      changedByName: recordedByName,
      date: new Date(),
    });

    return product.save();
  }

  async saveImage(id: string, file?: { buffer: Buffer }): Promise<ProductDocument> {
    const product = await this.findOne(id);
    if (!file?.buffer?.length) throw new BadRequestException('تصویری دریافت نشد');
    const ext = imageExt(file.buffer);
    if (!ext) throw new BadRequestException('فقط تصویر JPG، PNG یا WEBP قابل قبول است');
    if (!existsSync(IMAGE_DIR)) mkdirSync(IMAGE_DIR, { recursive: true });
    const name = `${product._id}-${randomBytes(6).toString('base64url')}.${ext}`;
    writeFileSync(join(IMAGE_DIR, name), file.buffer);
    this.deleteImageFile(product.image);
    product.image = name;
    return product.save();
  }

  async removeImage(id: string): Promise<ProductDocument> {
    const product = await this.findOne(id);
    this.deleteImageFile(product.image);
    product.image = '';
    return product.save();
  }

  imagePath(name: string) {
    const path = IMAGE_NAME.test(name) ? join(IMAGE_DIR, name) : '';
    if (!path || !existsSync(path)) throw new NotFoundException('تصویر یافت نشد');
    return path;
  }

  private deleteImageFile(name?: string) {
    if (!name || !IMAGE_NAME.test(name)) return;
    try {
      unlinkSync(join(IMAGE_DIR, name));
    } catch {
      /* already gone */
    }
  }

  /** Public price list: no cost prices, exact stock or descriptions (migrated ones embed stock weight). */
  async catalog(tier: CatalogTier = 'retail') {
    const [settings, products] = await Promise.all([
      this.settings.get(),
      this.productModel
        .find({ isActive: true })
        .select('name category subcategory unit hasDualUnit secondaryUnit unitRatio weightPerUnitKg sellPrice priceRetail priceSupermarket priceWholesale stock image updatedAt')
        .sort({ category: 1, subcategory: 1, name: 1 })
        .lean(),
    ]);
    const tierField = tier === 'wholesale' ? 'priceWholesale' : tier === 'supermarket' ? 'priceSupermarket' : 'priceRetail';
    return {
      shopName: settings.shopName,
      shopPhone: settings.shopPhone,
      shopAddress: settings.shopAddress,
      categoryOrder: settings.categoryOrder ?? [],
      tier,
      generatedAt: new Date(),
      products: products.map((p) => {
        const kg = kgPerUnit(p);
        const price = (p as any)[tierField] > 0 ? (p as any)[tierField] : p.sellPrice;
        return {
          _id: p._id,
          name: p.name,
          category: p.category,
          subcategory: p.subcategory || '',
          unit: p.unit,
          weightPerUnitKg: kg,
          price,
          pricePerKg: kg ? Math.round(price / kg) : 0,
          inStock: p.stock > 0,
          image: p.image || '',
          updatedAt: (p as any).updatedAt,
        };
      }),
    };
  }

  /** Sets counted quantities and remembers the difference so a later invoice rebuild does not wipe the count. */
  async applyStockCount(dto: ApplyStockCountDto, recordedByName: string) {
    if (!dto.lines?.length) throw new BadRequestException('کالایی برای ثبت شمارش نیست');
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const lines: { productId: string; name: string; unit: string; systemQty: number; countedQty: number; delta: number }[] = [];
    for (const row of dto.lines) {
      const product = await this.productModel.findById(row.productId).exec();
      if (!product || !product.isActive) continue;
      const countedQty = r3(Number(row.countedQty) || 0);
      const systemQty = r3(product.stock || 0);
      const delta = r3(countedQty - systemQty);
      if (Math.abs(delta) < 0.0005) continue;
      // A rebuild recomputes stock as ledgerBaseline + stockAdjust, so the adjustment has to be
      // derived from the ledger baseline. Piling today's delta on top of an adjustment that had
      // already drifted away from the ledger made the next rebuild throw the count away.
      const ledgerBaseline = r3(systemQty - (product.stockAdjust || 0));
      product.stockAdjust = r3(countedQty - ledgerBaseline);
      product.stock = countedQty;
      await product.save();
      lines.push({ productId: String(product._id), name: product.name, unit: product.unit || '', systemQty, countedQty, delta });
    }
    if (!lines.length) throw new BadRequestException('شمارش با موجودی سیستم یکی است و چیزی برای اصلاح نماند');
    const saved = await this.stockCountModel.create({ lines, createdByName: recordedByName || 'مدیر سیستم' });
    return { id: String(saved._id), changed: lines.length, lines };
  }

  /** Past physical counts, newest first — the discrepancy record of the warehouse. */
  async listStockCounts(limit = 30) {
    const take = Math.min(200, Math.max(1, Math.round(Number(limit) || 30)));
    const docs = await this.stockCountModel.find().sort({ createdAt: -1 }).limit(take).lean();
    return docs.map((doc: any) => {
      const lines = doc.lines || [];
      const shrink = lines.filter((l: any) => l.delta < 0).reduce((s: number, l: any) => s + Math.abs(l.delta), 0);
      const grow = lines.filter((l: any) => l.delta > 0).reduce((s: number, l: any) => s + l.delta, 0);
      return {
        id: String(doc._id),
        createdAt: doc.createdAt,
        createdByName: doc.createdByName || '',
        changed: lines.length,
        shrink: Math.round(shrink * 1000) / 1000,
        grow: Math.round(grow * 1000) / 1000,
        lines,
      };
    });
  }

  async updateStock(_id: string, _dto: UpdateStockDto): Promise<ProductDocument> {
    throw new BadRequestException(
      'موجودی فقط با فاکتور خرید یا فروش، یا با انبارگردانی عوض می‌شود. اصلاح دستی مجاز نیست.',
    );
  }

  async bulkUpdatePrices(
    dto: BulkPriceUpdateDto,
    recordedByName: string,
  ): Promise<
    | { modifiedCount: number; message: string }
    | { preview: true; items: BulkPricePreview[] }
  > {
    const filterObj: any = { isActive: true };
    if (dto.category && dto.category !== 'all') {
      filterObj.category = dto.category;
    }

    const products = await this.productModel.find(filterObj).exec();
    const items: BulkPricePreview[] = [];
    let modifiedCount = 0;

    for (const prod of products) {
      const next = quoteBulkPrices(prod, dto);
      items.push({
        name: prod.name,
        unit: prod.unit,
        buy: next.buy,
        stock: next.stock,
        before: next.before,
        after: next.after,
        beforeSupermarket: next.beforeSupermarket,
        afterSupermarket: next.afterSupermarket,
        beforeWholesale: next.beforeWholesale,
        afterWholesale: next.afterWholesale,
        profitBefore: next.profitBefore,
        profitAfter: next.profitAfter,
        buyAfter: next.buyAfter,
        skipped: next.skipped,
      });
      if (dto.preview || next.skipped || !next.changed) continue;

      await this.productModel.updateOne(
        { _id: prod._id },
        {
          $set: {
            sellPrice: next.after,
            priceRetail: next.after,
            priceSupermarket: next.afterSupermarket,
            priceWholesale: next.afterWholesale,
            priceSetAt: new Date(),
            ...(next.buyAfter != null && next.buyAfter !== next.buy ? { buyPrice: next.buyAfter } : {}),
          },
          $unset: { priceCostBasisPerKg: 1 },
          $push: {
            priceHistory: {
              $each: [
                {
                  oldPrice: next.before,
                  newPrice: next.after,
                  reason: dto.reason || next.reason,
                  changedByName: recordedByName,
                  date: new Date(),
                },
              ],
              $position: 0,
              $slice: 40,
            },
          },
        },
      );
      modifiedCount++;
    }

    if (dto.preview) return { preview: true, items };

    return {
      modifiedCount,
      message: `قیمت ${modifiedCount} محصول به‌روزرسانی شد.`,
    };
  }

  async getStats(): Promise<{
    totalProducts: number;
    lowStockCount: number;
    totalStockUnits: number;
    inventoryBuyValue: number;
    inventorySellValue: number;
    totalWeightKg: number;
    totalTonnage: number;
    categories: string[];
  }> {
    const products = await this.productModel.find({ isActive: true }).exec();

    let lowStockCount = 0;
    let totalStockUnits = 0;
    let inventoryBuyValue = 0;
    let inventorySellValue = 0;
    let totalWeightKg = 0;
    const categoriesSet = new Set<string>();

    for (const p of products) {
      if (p.category) {
        categoriesSet.add(p.category);
      }
      totalStockUnits += p.stock || 0;
      inventoryBuyValue += (p.buyPrice || 0) * (p.stock || 0);
      inventorySellValue += (p.sellPrice || 0) * (p.stock || 0);

      let unitWeight = p.weightPerUnitKg || 0;
      if (!unitWeight && p.hasDualUnit && p.secondaryUnit === 'کیلوگرم') {
        unitWeight = p.unitRatio || 1;
      } else if (!unitWeight && p.unit === 'کیلوگرم') {
        unitWeight = 1;
      }
      totalWeightKg += (p.stock || 0) * unitWeight;

      if ((p.stock || 0) <= (p.minStockAlert ?? 5)) {
        lowStockCount++;
      }
    }

    return {
      totalProducts: products.length,
      lowStockCount,
      totalStockUnits,
      inventoryBuyValue,
      inventorySellValue,
      totalWeightKg: Math.round(totalWeightKg * 10) / 10,
      totalTonnage: Math.round((totalWeightKg / 1000) * 100) / 100,
      categories: Array.from(categoriesSet),
    };
  }

  async remove(id: string): Promise<{ message: string }> {
    const product = await this.productModel
      .findByIdAndUpdate(id, { isActive: false }, { new: true })
      .exec();

    if (!product) {
      throw new NotFoundException('کالا یافت نشد');
    }
    return { message: 'محصول با موفقیت حذف گردید' };
  }
}
