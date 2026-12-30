import { BRAND, DEFAULT_DOCUMENT_PREFIXES } from '../config/brand.ts'

export type ShipmentStatus =
  | 'CREATED'
  | 'RECEIVED'
  | 'PROCESSING'
  | 'READY_FOR_PACKING'
  | 'PACKED'
  | 'DISPATCHED'
  | 'ON_TRANSIT'
  | 'IN_CUSTOMS'
  | 'CUSTOMS_CLEARED'
  | 'ARRIVED'
  | 'READY_FOR_DELIVERY'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'

/** Timeline entries that are not a status change (hold flag, cancel/void). */
export type StatusEventType = 'STATUS' | 'HOLD_APPLIED' | 'HOLD_RELEASED' | 'CANCELLED' | 'RESTORED'

export type PaymentStatus = 'Unpaid' | 'Partially Paid' | 'Paid'
export type Currency = 'TZS' | 'USD' | 'AED'
export type ShipmentType = 'Air Cargo' | 'Sea Cargo'
export type PricingUnit = 'KG' | 'CBM'
/** MEASUREMENT: covered by the shipment's weight/CBM rate. PER_ITEM: quantity x price per piece (e.g. phones). */
export type ItemChargeBasis = 'MEASUREMENT' | 'PER_ITEM'
export type ShipmentItemUnit = 'PCS' | 'BOX' | 'CARTON' | 'BAG' | 'SET' | 'PALLET' | 'UNIT' | 'OTHER'
export type ExchangeRatePolicy = 'REQUIRE_TODAY' | 'LATEST_APPROVED'
export type ExchangeRateSource = 'MANUAL' | 'API' | 'OVERRIDE'
export type ItemStickerSize = '50x30' | '60x40' | '100x50' | 'roll'
export type ShippingLabelSize = '152x101' | 'roll'
export type CargoCategory =
  | 'General Cargo' | 'Electronics' | 'Household Items'
  | 'Documents' | 'Commercial Goods' | 'Fragile Items'
  | 'Vehicles' | 'Other'
export type ServiceType =
  | 'Air Cargo' | 'Sea Cargo' | 'Commercial Cargo'
  | 'Personal Cargo' | 'Parcel Delivery' | 'Door-to-Door Delivery'
export type UserRole = 'Admin' | 'Manager' | 'Staff' | 'Accountant'
export type PermissionMode = 'ROLE_DEFAULT' | 'CUSTOM'

export interface User {
  id: string
  name: string
  username: string
  email: string
  phone: string
  role: UserRole
  initials: string
  active: boolean
  mustChangePassword: boolean
  avatarPath?: string
  lastLoginAt?: string
  createdBy?: string
  createdAt: string
  updatedAt?: string
  permissionsMode: PermissionMode
  permissions: string[]
}

export interface Customer {
  id: string
  /** Server-assigned customer number, e.g. KML-CUS-0001. */
  customerCode?: string
  name: string
  company: string
  phone: string
  email: string
  address: string
  city: string
  notes?: string
  archivedAt?: string
  archivedBy?: string
  archivedReason?: string
  createdAt: string
  updatedAt: string
}

/** Proof of payment attached to a payment (file in the private payment-receipts bucket). */
export interface PaymentReceiptFile {
  storagePath: string
  fileName: string
  mimeType: string
  sizeBytes: number
  uploadedByName: string
  uploadedAt: string
}

export interface PaymentRecord {
  id: string
  receipt?: PaymentReceiptFile
  receiptNumber: string
  /** ADVANCE: money received before any invoice needed it. FROM_ADVANCE: part of
   *  an advance used on an invoice, so no new money. Missing means PAYMENT. */
  kind?: 'PAYMENT' | 'ADVANCE' | 'FROM_ADVANCE'
  /** Set on advances and on payments made in another currency than the invoice. */
  customerId?: string
  advancePaymentId?: string
  /** What was handed over, when it differs from the amount taken off the invoice. */
  receivedAmount?: number
  receivedCurrency?: Currency
  /** TZS for 1 USD, AED for 1 USD or TZS for 1 AED. */
  receivedRate?: number
  /** Null once the shipment it was recorded against has been deleted via
   *  "Delete Shipment & Keep Financial Record" — the payment itself is
   *  never deleted, only detached. Fall back to shipmentTrackingSnapshot
   *  for display in that case. */
  shipmentId?: string
  /** The shipment id this payment was originally recorded against, kept
   *  even after shipmentId is nulled out by a shipment delete. */
  shipmentIdSnapshot?: string
  /** The shipment's tracking number at the moment it was deleted — the only
   *  way to show "which shipment" for a payment whose shipment is gone. */
  shipmentTrackingSnapshot?: string
  amount: number
  currency: Currency
  method: string
  date: string
  note?: string
  createdAt: string
  createdBy: string
  status?: AccountingStatus
  receivingAccountId?: string
  exchangeRate?: number
  reportingAmount?: number
  accountingJournalEntryId?: string
  idempotencyKey?: string
}

export interface CreatePaymentInput {
  shipmentId: string
  amount: number
  currency: Currency
  method: string
  date: string
  note?: string
  idempotencyKey: string
}

/** One amount from a customer, spread over their unpaid invoices oldest first. */
export interface CreateCustomerPaymentInput {
  customerId: string
  amount: number
  currency: Currency
  method: string
  date: string
  note?: string
  idempotencyKey: string
}

export interface CustomerPaymentAllocation {
  shipmentId: string
  trackingNumber: string
  invoiceNumber?: string
  balanceBefore: number
  amount: number
  payment: PaymentRecord
}

export interface CustomerPaymentResult {
  currency: Currency
  amount: number
  outstandingBefore: number
  outstandingAfter: number
  allocations: CustomerPaymentAllocation[]
}

/** One shipment invoice on a combined invoice, as it stood when the combined invoice was issued. */
export interface CombinedInvoiceLine {
  shipmentId: string
  trackingNumber: string
  invoiceNumber?: string
  date: string
  description: string
  route: string
  shipmentType: string
  weightKg: number
  volumeCbm: number
  pieces: number
  invoiced: number
  paid: number
  balance: number
}

export type CombinedInvoiceStatus = 'ACTIVE' | 'REPLACED' | 'CANCELLED'

/** One invoice for several of a customer's unpaid shipment invoices (number allocated by the database). */
export interface CombinedInvoice {
  id: string
  invoiceNumber: string
  customerId: string
  currency: Currency
  issueDate: string
  dueDate?: string
  note?: string
  shipmentIds: string[]
  lines: CombinedInvoiceLine[]
  totalInvoiced: number
  totalPaid: number
  totalDue: number
  status: CombinedInvoiceStatus
  replacedBy?: string
  cancelledAt?: string
  cancelledBy?: string
  cancelReason?: string
  createdBy: string
  createdAt: string
}

export interface CreateCombinedInvoiceInput {
  customerId: string
  currency: Currency
  /** The shipment invoices to merge; every unpaid one in that currency when empty. */
  shipmentIds: string[]
  issueDate: string
  dueDate?: string
  note?: string
  idempotencyKey: string
}

/** One amount paid against a combined invoice, spread over its shipments oldest first. */
export interface CreateCombinedInvoicePaymentInput {
  combinedInvoiceId: string
  amount: number
  method: string
  date: string
  note?: string
  idempotencyKey: string
}

export interface PaymentRefund {
  id: string
  paymentId: string
  refundAmount: number
  currency: Currency
  refundMethod?: string
  refundDate: string
  reason: string
  processedBy?: string
  processedByName: string
  accountingJournalEntryId?: string
  createdAt: string
}

export interface StatusEvent {
  id?: string
  eventType?: StatusEventType
  status: ShipmentStatus
  previousStatus?: ShipmentStatus
  location?: string
  timestamp: string
  staff?: string
  note?: string
  internalNote?: string
  isPublic?: boolean
  customsType?: CustomsType
  customsLocation?: string
  dispatchReference?: string
  isCorrection?: boolean
  correctionReason?: string
}

export type CustomsType = 'AIRPORT' | 'SEA_PORT'

export interface DeliveryConfirmation {
  recipientName: string
  recipientPhone?: string
  deliveredAt: string
  releasedBy?: string
  notes?: string
  proofStoragePath?: string
}

export interface StatusTransitionInput {
  status: ShipmentStatus
  location?: string
  publicNote?: string
  internalNote?: string
  customsType?: CustomsType
  customsLocation?: string
  dispatchReference?: string
  correctionReason?: string
  delivery?: DeliveryConfirmation
}

export interface ShipmentItem {
  id?: string
  itemNumber: number
  itemCode?: string
  description: string
  quantity: number
  unit: ShipmentItemUnit
  sortOrder: number
  qrToken?: string
  qrCreatedAt?: string
  /** Defaults to MEASUREMENT. */
  chargeBasis?: ItemChargeBasis
  /** Price per piece as entered, in priceCurrency (PER_ITEM only). */
  unitPrice?: number
  /** Currency of unitPrice: USD, AED or TZS. Defaults to USD. */
  priceCurrency?: Currency
  /** unitPrice converted to USD with the shipment's exchange rate. */
  unitPriceUsd?: number
  /** quantity x unitPriceUsd, computed by the database. */
  lineAmountUsd?: number
}

export interface ShippingRate {
  id: string
  shippingMethod: ShipmentType
  currency: 'USD'
  pricingUnit: PricingUnit
  rate: number
  effectiveFrom: string
  effectiveTo?: string
  isActive: boolean
  createdBy?: string
  updatedBy?: string
  createdAt: string
  updatedAt: string
}

export interface ExchangeRate {
  id: string
  rateDate: string
  baseCurrency: 'USD'
  usdToTzs: number
  usdToAed: number
  source: ExchangeRateSource
  notes?: string
  createdBy?: string
  updatedBy?: string
  createdAt: string
  updatedAt: string
}

export interface Shipment {
  id: string
  trackingNumber: string
  status: ShipmentStatus
  shipmentType: ShipmentType
  cargoCategory: CargoCategory
  serviceType: ServiceType
  customerId: string
  origin: string
  destination: string
  destinationCity: string
  description: string
  items: ShipmentItem[]
  weightKg: number
  volumeCbm: number
  pcs: number
  shippingRate: string
  baseRate: number
  otherCharges: number
  discount: number
  totalAmount: number
  amountPaid: number
  currency: Currency
  customerNameSnapshot?: string
  customerPhoneSnapshot?: string
  customerEmailSnapshot?: string
  pricingUnit?: PricingUnit
  standardRateUsd?: number
  appliedRateUsd?: number
  rateOverridden: boolean
  overrideReason?: string
  overriddenBy?: string
  overrideTimestamp?: string
  baseCurrency: 'USD'
  baseAmountUsd?: number
  /** Sum of the per-piece item charges inside baseAmountUsd. */
  perItemAmountUsd?: number
  usdToTzsRateUsed?: number
  usdToAedRateUsed?: number
  selectedExchangeRate?: number
  exchangeRateDate?: string
  invoiceCurrency?: Currency
  invoiceAmount?: number
  invoiceNumber?: string
  invoiceFinalizedAt?: string
  invoiceRevision?: number
  invoiceAmendedAt?: string
  invoiceAmendmentReason?: string
  discountReason?: string
  packingListId?: string
  isOnHold?: boolean
  holdReason?: string
  heldAt?: string
  customsType?: CustomsType
  customsLocation?: string
  customsStartedAt?: string
  dispatchReference?: string
  dispatchedAt?: string
  arrivedAt?: string
  deliveredAt?: string
  accountingJournalEntryId?: string
  voidedAt?: string
  voidedBy?: string
  voidedReason?: string
  notes?: string
  statusHistory: StatusEvent[]
  createdAt: string
  updatedAt: string
  createdBy: string
}

export interface PackingList {
  id: string
  listId: string
  status: 'Draft' | 'Closed' | 'Dispatched'
  shipmentIds: string[]
  origin: string
  destination: string
  shipmentType: ShipmentType
  notes?: string
  createdAt: string
  updatedAt: string
  dispatchedAt?: string
  closedAt?: string
  closedBy?: string
  createdBy: string
}

export interface PackingBox {
  id: string
  packingListId: string
  boxNumber: number
  createdBy?: string
  createdAt: string
  updatedAt: string
}

export interface PackingAllocation {
  id: string
  packingListId: string
  boxId: string
  shipmentItemId: string
  quantity: number
  createdBy?: string
  createdAt: string
  updatedAt: string
}

export type ExpenseCategory =
  | 'Office Rent' | 'Staff Salaries' | 'Transport' | 'Customs & Duties'
  | 'Packing Materials' | 'Airport Charges' | 'Port Charges'
  | 'Banking Fees' | 'Marketing' | 'Utilities' | 'Internet / Phone'
  | 'Fuel' | 'Maintenance' | 'General Expenses' | 'Other'

export interface Expense {
  id: string
  date: string
  category: ExpenseCategory
  description: string
  amount: number
  currency: Currency
  reference?: string
  shipmentId?: string
  notes?: string
  createdAt: string
  createdBy: string
  expenseNumber?: string
  payee?: string
  paymentMethod?: string
  expenseAccountId?: string
  paymentAccountId?: string
  exchangeRate?: number
  reportingAmount?: number
  status?: AccountingStatus
  accountingJournalEntryId?: string
  receiptStoragePath?: string
}

export type CargoExtraChargeType =
  | 'export_packing'
  | 'pickup'
  | 'forklift'
  | 'warehouse'
  | 'dg_packing'
  | 'supplier_payment'
  | 'other'

export type ChargeDirection = 'billable_to_customer' | 'company_expense'

export interface CargoExtraCharge {
  id: string
  shipmentId: string
  chargeType: CargoExtraChargeType
  customLabel?: string
  direction: ChargeDirection
  amount: number
  currency: Currency
  chargeDate: string
  note?: string
  paymentMethod?: string
  status: 'ACTIVE' | 'DELETED'
  idempotencyKey?: string
  exchangeRate?: number
  reportingAmount?: number
  accountingJournalEntryId?: string
  createdBy?: string
  createdAt: string
  updatedBy?: string
  updatedAt: string
  deletedBy?: string
  deletedAt?: string
}

export interface CargoExtraChargeInput {
  shipmentId: string
  chargeType: CargoExtraChargeType
  customLabel?: string
  direction: ChargeDirection
  amount: number
  currency: Currency
  chargeDate: string
  note?: string
  paymentMethod?: string
  idempotencyKey: string
}

export type AccountingStatus = 'DRAFT' | 'POSTED' | 'VOIDED' | 'REFUNDED'
export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE'
export type NormalBalance = 'DEBIT' | 'CREDIT'

export interface AccountingAccount {
  id: string
  code: string
  name: string
  accountType: AccountType
  normalBalance: NormalBalance
  parentId?: string
  active: boolean
  systemAccount: boolean
  allowManualPosting: boolean
}

export interface JournalEntry {
  id: string
  entryNumber: string
  entryDate: string
  description: string
  referenceType: 'INVOICE' | 'PAYMENT' | 'EXPENSE' | 'OTHER_INCOME' | 'REVERSAL' | string
  referenceId: string
  currency: Currency
  exchangeRate: number
  originalAmount: number
  baseAmount: number
  status: AccountingStatus
  reversalOf?: string
  correctionReason?: string
  createdBy?: string
  postedBy?: string
  createdAt: string
  postedAt?: string
}

export interface JournalLine {
  id: string
  journalEntryId: string
  accountId: string
  description?: string
  debit: number
  credit: number
  originalDebit: number
  originalCredit: number
}

export interface OtherIncome {
  id: string
  incomeNumber: string
  incomeDate: string
  incomeAccountId: string
  receivingAccountId: string
  description: string
  amount: number
  currency: Currency
  exchangeRate: number
  reportingAmount: number
  reference?: string
  status: AccountingStatus
  accountingJournalEntryId?: string
  createdBy: string
}

export interface CompanyBranch {
  name: string
  address: string
  phone: string
  email: string
}

export interface CompanySettings {
  companyName: string
  shortName: string
  logoPath: string
  businessType: string
  defaultCurrency: Currency
  exchangeRatePolicy: ExchangeRatePolicy
  defaultItemStickerSize: ItemStickerSize
  shippingLabelSize: ShippingLabelSize
  labelWidthMm: number
  labelHeightMm: number
  labelGapMm: number
  defaultOrigin: string
  defaultDestinationCountry: string
  supportedDestinationCities: string[]
  address: string
  phone: string
  whatsapp: string
  email: string
  website: string
  dubaiAddress: string
  dubaiPhone: string
  dubaiEmail: string
  tanzaniaAddress: string
  tanzaniaPhone: string
  tanzaniaEmail: string
  taxId: string
  registrationNumber: string
  bankName: string
  bankAccount: string
  bankAccountName: string
  bankSwift: string
  iban: string
  paymentInstructions: string
  invoiceFooter: string
  receiptFooter: string
  quoteFooter: string
  packingListFooter: string
  poweredByText: string
  trackingPrefix: string
  packingListPrefix: string
  invoicePrefix: string
  receiptPrefix: string
  grnPrefix: string
  customerPrefix: string
  /** IANA zone used for the YYYYMMDD part of document numbers. */
  documentNumberTimezone: string
  /** How long a shared document link works (hours, 1–720). */
  documentShareExpiryHours: number
  paymentMethods: string[]
  branches: CompanyBranch[]
  notifyCustomerOnStatusChange: boolean
  notifyCustomerOnPayment: boolean
  primaryColor: string
  secondaryColor: string
  accentColor: string
  termsAndConditions: string
}

export const DEFAULT_PAYMENT_METHODS = ['Bank Transfer', 'Cash', 'M-Pesa', 'Tigopesa', 'Airtel Money', 'Cheque', 'Online Transfer'] as const

/** Payment methods configured in Company Settings, with the defaults as fallback. */
export function paymentMethodOptions(settings: Pick<CompanySettings, 'paymentMethods'>): string[] {
  const configured = (settings.paymentMethods ?? []).map(method => method.trim()).filter(Boolean)
  return configured.length ? configured : [...DEFAULT_PAYMENT_METHODS]
}

export const DEFAULT_SETTINGS: CompanySettings = {
  companyName: BRAND.companyName,
  shortName: BRAND.shortName,
  logoPath: '',
  businessType: 'International Cargo & Freight Forwarding',
  defaultCurrency: 'TZS',
  exchangeRatePolicy: 'REQUIRE_TODAY',
  defaultItemStickerSize: '60x40',
  shippingLabelSize: '152x101',
  labelWidthMm: 80,
  labelHeightMm: 50,
  labelGapMm: 3,
  defaultOrigin: 'Dubai, UAE',
  defaultDestinationCountry: 'Tanzania',
  supportedDestinationCities: [
    'Dar es Salaam','Zanzibar','Arusha','Dodoma','Mwanza',
    'Mbeya','Morogoro','Tanga','Kigoma','Tabora','Mtwara',
    'Iringa','Moshi','Songea','Other',
  ],
  address: '',
  phone: '',
  whatsapp: '',
  email: '',
  website: '',
  dubaiAddress: '',
  dubaiPhone: '',
  dubaiEmail: '',
  tanzaniaAddress: '',
  tanzaniaPhone: '',
  tanzaniaEmail: '',
  taxId: '',
  registrationNumber: '',
  bankName: '',
  bankAccount: '',
  bankAccountName: '',
  bankSwift: '',
  iban: '',
  paymentInstructions: '',
  invoiceFooter: '',
  receiptFooter: '',
  quoteFooter: '',
  packingListFooter: '',
  poweredByText: '',
  trackingPrefix: DEFAULT_DOCUMENT_PREFIXES.shipment,
  packingListPrefix: DEFAULT_DOCUMENT_PREFIXES.packingList,
  invoicePrefix: DEFAULT_DOCUMENT_PREFIXES.invoice,
  receiptPrefix: DEFAULT_DOCUMENT_PREFIXES.receipt,
  grnPrefix: DEFAULT_DOCUMENT_PREFIXES.grn,
  customerPrefix: DEFAULT_DOCUMENT_PREFIXES.customer,
  documentNumberTimezone: 'Asia/Dubai',
  documentShareExpiryHours: 72,
  primaryColor: BRAND.colors.primary,
  secondaryColor: BRAND.colors.secondary,
  accentColor: BRAND.colors.navy,
  paymentMethods: [...DEFAULT_PAYMENT_METHODS],
  branches: [],
  notifyCustomerOnStatusChange: false,
  notifyCustomerOnPayment: false,
  termsAndConditions: '',
}

export const TANZANIA_CITIES = [
  'Dar es Salaam','Zanzibar','Arusha','Dodoma','Mwanza',
  'Mbeya','Morogoro','Tanga','Kigoma','Tabora','Mtwara',
  'Iringa','Moshi','Songea','Other',
]

export const CURRENCY_SYMBOLS: Record<Currency, string> = {
  TZS: 'TZS', USD: '$', AED: 'AED',
}

export function formatAmount(amount: number, currency: Currency): string {
  if (currency === 'TZS') return `TZS ${amount.toLocaleString()}`
  if (currency === 'USD') return `$ ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return `AED ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function getPaymentStatus(amountPaid: number, totalAmount: number): PaymentStatus {
  if (amountPaid <= 0) return 'Unpaid'
  if (amountPaid >= totalAmount) return 'Paid'
  return 'Partially Paid'
}

/** Every status, in lifecycle order (same order as shipment_status_rank() in the database). */
export const STATUS_ORDER: ShipmentStatus[] = [
  'CREATED','RECEIVED','PROCESSING','READY_FOR_PACKING','PACKED',
  'DISPATCHED','ON_TRANSIT','IN_CUSTOMS','CUSTOMS_CLEARED','ARRIVED',
  'READY_FOR_DELIVERY','OUT_FOR_DELIVERY','DELIVERED',
]

/**
 * The seven main milestones. The other statuses are optional steps between
 * them: staff may use or skip them, but skipping a milestone (or going back)
 * is a correction for an Admin or Manager.
 */
export const STATUS_MILESTONES: ShipmentStatus[] = [
  'RECEIVED','PACKED','DISPATCHED','ON_TRANSIT',
  'IN_CUSTOMS','ARRIVED','DELIVERED',
]

export const STATUS_LABELS: Record<ShipmentStatus, string> = {
  CREATED: 'Shipment Created',
  RECEIVED: 'Received at Dubai Office',
  PROCESSING: 'Processing',
  READY_FOR_PACKING: 'Ready for Packing',
  PACKED: 'Packed for Dispatch',
  DISPATCHED: 'Dispatched from Dubai',
  ON_TRANSIT: 'On Transit to Tanzania',
  IN_CUSTOMS: 'In Customs',
  CUSTOMS_CLEARED: 'Customs Cleared',
  ARRIVED: 'Arrived at Tanzania Office',
  READY_FOR_DELIVERY: 'Ready for Delivery',
  OUT_FOR_DELIVERY: 'Out for Delivery',
  DELIVERED: 'Delivered',
}

export function statusRank(status: ShipmentStatus): number {
  return STATUS_ORDER.indexOf(status)
}

export function shipmentStatusLabel(status: ShipmentStatus): string {
  return STATUS_LABELS[status] ?? status
}

// ---------------------------------------------------------------------------
// Storage / Inventory — read-only, server-computed. See
// search_inventory()/get_inventory_item_detail() in
// supabase/migrations/20260817184710_storage_inventory.sql for the
// authoritative formulas; the frontend never recomputes these quantities.
// ---------------------------------------------------------------------------

export type InventoryPackingStatus = 'NOT_PACKED' | 'PARTIALLY_PACKED' | 'FULLY_PACKED'

export interface InventoryRow {
  shipmentItemId: string
  itemCode?: string
  description: string
  unit: string
  totalQuantity: number
  packedQuantity: number
  dispatchedQuantity: number
  returnedQuantity: number
  storageQuantity: number
  dubaiQuantity: number
  inTransitQuantity: number
  darQuantity: number
  shipmentId: string
  trackingNumber: string
  shipmentStatus: ShipmentStatus
  customerId?: string
  customerName: string
  lastUpdated?: string
}

export type InventoryLocation = 'DUBAI' | 'IN_TRANSIT' | 'DAR'

export interface InventoryLocationSummary {
  location: InventoryLocation
  shipmentCount: number
  itemCount: number
  quantity: number
}

export interface InventoryFilters {
  search?: string
  customerId?: string
  trackingNumber?: string
  packingStatus?: InventoryPackingStatus
  returnedOnly?: boolean
  location?: InventoryLocation
}

export interface InventoryBoxEntry {
  boxNumber: number
  packingListId: string
  packingListNumber: string
  packingListStatus: 'Draft' | 'Closed' | 'Dispatched'
  quantity: number
}

export interface InventoryReturnEntry {
  quantity: number
  reason?: string
  returnedBy: string
  returnedAt: string
}

export interface InventoryItemDetail {
  shipmentItemId: string
  itemCode?: string
  description: string
  unit: string
  qrToken?: string
  totalQuantity: number
  packedQuantity: number
  dispatchedQuantity: number
  returnedQuantity: number
  storageQuantity: number
  shipmentId: string
  trackingNumber: string
  shipmentStatus: ShipmentStatus
  customerId?: string
  customerName: string
  boxes: InventoryBoxEntry[]
  returns: InventoryReturnEntry[]
}

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Office Rent','Staff Salaries','Transport','Customs & Duties',
  'Packing Materials','Airport Charges','Port Charges','Banking Fees',
  'Marketing','Utilities','Internet / Phone','Fuel','Maintenance',
  'General Expenses','Other',
]

export const CARGO_EXTRA_CHARGE_LABELS: Record<CargoExtraChargeType, string> = {
  export_packing: 'Export Packing Charges',
  pickup: 'Pickup Charges',
  forklift: 'Forklift Charges',
  warehouse: 'Warehouse Charges',
  dg_packing: 'DG Packing Charges',
  supplier_payment: 'Supplier Payment',
  other: 'Other',
}

export const CARGO_EXTRA_CHARGE_TYPES = Object.keys(CARGO_EXTRA_CHARGE_LABELS) as CargoExtraChargeType[]

export const DEFAULT_CHARGE_DIRECTION: Record<CargoExtraChargeType, ChargeDirection> = {
  export_packing: 'billable_to_customer',
  pickup: 'billable_to_customer',
  forklift: 'billable_to_customer',
  warehouse: 'billable_to_customer',
  dg_packing: 'billable_to_customer',
  supplier_payment: 'company_expense',
  other: 'billable_to_customer',
}


