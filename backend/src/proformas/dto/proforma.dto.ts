import { IsArray, IsEnum, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { DepositAccountsDto, SplitDetailsDto } from '../../invoices/dto/create-invoice.dto';

/** One line of a pending proforma: price, and (when the whole list is sent) its quantity. */
export class ProformaItemPriceDto {
  @IsString()
  productId: string;

  @IsNumber()
  @Min(0)
  unitPrice: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  factoryUnitCost?: number;

  /** Counted in the product's stock unit. Omitted = keep the stored quantity; 0 = drop the line. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  quantity?: number;
}

/** Delivery / payment details that can change until the order ships. */
export class ProformaTermsDto {
  @IsOptional()
  @IsEnum(['none', 'customer', 'me'])
  shippingPayer?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  shippingCost?: number;

  @IsOptional()
  @IsEnum(['pos', 'cash', 'transfer', 'cheque', 'credit', 'split'])
  paymentMethod?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => SplitDetailsDto)
  splitDetails?: SplitDetailsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => DepositAccountsDto)
  depositAccounts?: DepositAccountsDto;

  @IsOptional()
  @IsNumber()
  @Min(0)
  paidAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  discount?: number;

  /** Days until the credit balance is due. Sent with every proforma save and with ship. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  dueDays?: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  branchName?: string;

  /** Move the order to another customer; name, phone and branches follow it. */
  @IsOptional()
  @IsString()
  customerId?: string;

  /** Order date (ISO or YYYY-MM-DD) — backdating a pre-invoice is allowed. */
  @IsOptional()
  @IsString()
  orderDate?: string;

  @IsOptional()
  @IsEnum(['shop', 'factory'])
  fulfillment?: 'shop' | 'factory';

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProformaItemPriceDto)
  items?: ProformaItemPriceDto[];
}

export class ShipProformaDto extends ProformaTermsDto {
  /** Invoice date; defaults to the moment it ships. */
  @IsOptional()
  @IsString()
  date?: string;
}
