import type {
  CargoExtraCharge, CombinedInvoice, CompanySettings, Customer, Expense, PackingAllocation, PackingBox, PackingList,
  PaymentReceiptFile, PaymentRecord, PaymentRefund, Shipment, StatusEvent,
} from '../types'
import { DEFAULT_SETTINGS } from '../types'

// ---------------------------------------------------------------------------
// Row <-> app-model mapping. Supabase/Postgres columns are snake_case; the
// app's types (and every screen) use camelCase, so this is the only layer
// that needs to know about the difference. The public page of a shared document
// uses it too, so nothing here may import the store or Supabase.
// ---------------------------------------------------------------------------

export function mapCustomer(r: any): Customer {
  return {
    id: r.id, customerCode: r.customer_code ?? undefined, name: r.name, company: r.company, phone: r.phone, email: r.email,
    address: r.address, city: r.city, notes: r.notes ?? undefined,
    archivedAt: r.archived_at ?? undefined, archivedBy: r.archived_by ?? undefined, archivedReason: r.archived_reason ?? undefined,
    createdAt: r.created_at, updatedAt: r.updated_at,
  }
}

export function mapShipment(r: any): Shipment {
  const normalizedHistory: StatusEvent[] = [...(r.shipment_status_history ?? [])]
    .sort((a: any, b: any) => String(a.changed_at).localeCompare(String(b.changed_at)) || String(a.id).localeCompare(String(b.id)))
    .map((event: any) => mapStatusEvent(event))
  return mapShipmentRow(r, normalizedHistory)
}

export function mapStatusEvent(event: any): StatusEvent {
  return {
    id: event.id ?? undefined,
    eventType: event.event_type ?? 'STATUS',
    status: event.new_status,
    previousStatus: event.previous_status ?? undefined,
    location: event.location ?? undefined,
    timestamp: event.changed_at,
    staff: event.changed_by_name ?? undefined,
    note: event.public_note ?? undefined,
    internalNote: event.internal_note ?? undefined,
    isPublic: Boolean(event.public_note),
    customsType: event.customs_type ?? undefined,
    customsLocation: event.customs_location ?? undefined,
    dispatchReference: event.dispatch_reference ?? undefined,
    isCorrection: Boolean(event.is_correction),
    correctionReason: event.correction_reason ?? undefined,
  }
}

export function mapShipmentRow(r: any, normalizedHistory: StatusEvent[]): Shipment {
  return {
    id: r.id, trackingNumber: r.tracking_number, status: r.status,
    shipmentType: r.shipment_type, cargoCategory: r.cargo_category, serviceType: r.service_type,
    customerId: r.customer_id ?? '', origin: r.origin, destination: r.destination,
    destinationCity: r.destination_city, description: r.description,
    items: (r.shipment_items ?? []).sort((a: any, b: any) => a.sort_order - b.sort_order).map((item: any) => ({
      id: item.id,
      itemNumber: item.item_number,
      itemCode: item.item_code ?? undefined,
      description: item.description,
      quantity: Number(item.quantity),
      unit: item.unit,
      sortOrder: item.sort_order,
      qrToken: item.qr_token ?? undefined,
      qrCreatedAt: item.qr_created_at ?? undefined,
      chargeBasis: item.charge_basis === 'PER_ITEM' ? 'PER_ITEM' : 'MEASUREMENT',
      unitPriceUsd: item.unit_price_usd == null ? undefined : Number(item.unit_price_usd),
      unitPrice: item.unit_price == null ? (item.unit_price_usd == null ? undefined : Number(item.unit_price_usd)) : Number(item.unit_price),
      priceCurrency: item.price_currency ?? 'USD',
      lineAmountUsd: item.line_amount_usd == null ? undefined : Number(item.line_amount_usd),
    })),
    weightKg: Number(r.weight_kg), volumeCbm: Number(r.volume_cbm), pcs: r.pcs,
    shippingRate: r.shipping_rate, baseRate: Number(r.base_rate), otherCharges: Number(r.other_charges),
    discount: Number(r.discount), totalAmount: Number(r.total_amount), amountPaid: Number(r.amount_paid),
    currency: r.currency,
    customerNameSnapshot: r.customer_name_snapshot ?? undefined,
    customerPhoneSnapshot: r.customer_phone_snapshot ?? undefined,
    customerEmailSnapshot: r.customer_email_snapshot ?? undefined,
    pricingUnit: r.pricing_unit ?? undefined,
    standardRateUsd: r.standard_rate_usd == null ? undefined : Number(r.standard_rate_usd),
    appliedRateUsd: r.applied_rate_usd == null ? undefined : Number(r.applied_rate_usd),
    rateOverridden: Boolean(r.rate_overridden),
    overrideReason: r.override_reason ?? undefined,
    overriddenBy: r.overridden_by ?? undefined,
    overrideTimestamp: r.override_timestamp ?? undefined,
    baseCurrency: 'USD',
    baseAmountUsd: r.base_amount_usd == null ? undefined : Number(r.base_amount_usd),
    perItemAmountUsd: Number(r.per_item_amount_usd ?? 0),
    usdToTzsRateUsed: r.usd_to_tzs_rate_used == null ? undefined : Number(r.usd_to_tzs_rate_used),
    usdToAedRateUsed: r.usd_to_aed_rate_used == null ? undefined : Number(r.usd_to_aed_rate_used),
    selectedExchangeRate: r.selected_exchange_rate == null ? undefined : Number(r.selected_exchange_rate),
    exchangeRateDate: r.exchange_rate_date ?? undefined,
    invoiceCurrency: r.invoice_currency ?? undefined,
    invoiceAmount: r.invoice_amount == null ? undefined : Number(r.invoice_amount),
    invoiceNumber: r.invoice_number ?? undefined,
    invoiceFinalizedAt: r.invoice_finalized_at ?? undefined,
    invoiceRevision: r.invoice_revision ?? 1,
    invoiceAmendedAt: r.invoice_amended_at ?? undefined,
    invoiceAmendmentReason: r.invoice_amendment_reason ?? undefined,
    discountReason: r.discount_reason ?? undefined,
    packingListId: r.packing_list_id ?? undefined,
    isOnHold: Boolean(r.is_on_hold),
    holdReason: r.hold_reason ?? undefined,
    heldAt: r.held_at ?? undefined,
    customsType: r.customs_type ?? undefined,
    customsLocation: r.customs_location ?? undefined,
    customsStartedAt: r.customs_started_at ?? undefined,
    dispatchReference: r.dispatch_reference ?? undefined,
    dispatchedAt: r.dispatched_at ?? undefined,
    arrivedAt: r.arrived_at ?? undefined,
    deliveredAt: r.delivered_at ?? undefined,
    accountingJournalEntryId: r.accounting_journal_entry_id ?? undefined,
    voidedAt: r.voided_at ?? undefined,
    voidedBy: r.voided_by ?? undefined,
    voidedReason: r.voided_reason ?? undefined,
    notes: r.notes ?? undefined,
    statusHistory: normalizedHistory.length > 0 ? normalizedHistory : (r.status_history ?? []) as StatusEvent[],
    createdAt: r.created_at, updatedAt: r.updated_at, createdBy: r.created_by,
  }
}

export function mapPackingList(r: any): PackingList {
  return {
    id: r.id, listId: r.list_id, status: r.status, shipmentIds: r.shipment_ids ?? [],
    origin: r.origin, destination: r.destination, shipmentType: r.shipment_type,
    notes: r.notes ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at,
    dispatchedAt: r.dispatched_at ?? undefined,
    closedAt: r.closed_at ?? undefined, closedBy: r.closed_by ?? undefined,
    createdBy: r.created_by,
  }
}

export function mapPackingBox(r: any): PackingBox {
  return {
    id: r.id, packingListId: r.packing_list_id, boxNumber: r.box_number,
    createdBy: r.created_by ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at,
  }
}

export function mapPackingAllocation(r: any): PackingAllocation {
  return {
    id: r.id, packingListId: r.packing_list_id, boxId: r.box_id,
    shipmentItemId: r.shipment_item_id, quantity: Number(r.quantity),
    createdBy: r.created_by ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at,
  }
}

export function mapPaymentReceipt(value: any): PaymentReceiptFile | undefined {
  const row = Array.isArray(value) ? value[0] : value
  if (!row?.storage_path) return undefined
  return {
    storagePath: row.storage_path, fileName: row.file_name, mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes), uploadedByName: row.uploaded_by_name, uploadedAt: row.uploaded_at,
  }
}

export function mapPayment(r: any): PaymentRecord {
  return {
    receipt: mapPaymentReceipt(r.payment_attachments),
    id: r.id, receiptNumber: r.receipt_number, shipmentId: r.shipment_id ?? undefined,
    kind: r.kind ?? 'PAYMENT', customerId: r.customer_id ?? undefined, advancePaymentId: r.advance_payment_id ?? undefined,
    receivedAmount: r.received_amount == null ? undefined : Number(r.received_amount), receivedCurrency: r.received_currency ?? undefined,
    receivedRate: r.received_rate == null ? undefined : Number(r.received_rate),
    shipmentIdSnapshot: r.shipment_id_snapshot ?? undefined,
    shipmentTrackingSnapshot: r.shipment_tracking_snapshot ?? undefined,
    amount: Number(r.amount), currency: r.currency, method: r.method, date: r.date,
    note: r.note ?? undefined, createdAt: r.created_at, createdBy: r.created_by,
    status: r.status ?? undefined,
    receivingAccountId: r.receiving_account_id ?? undefined,
    exchangeRate: r.exchange_rate == null ? undefined : Number(r.exchange_rate),
    reportingAmount: r.reporting_amount == null ? undefined : Number(r.reporting_amount),
    accountingJournalEntryId: r.accounting_journal_entry_id ?? undefined,
    idempotencyKey: r.idempotency_key ?? undefined,
  }
}

export function mapCargoExtraCharge(r: any): CargoExtraCharge {
  return {
    id: r.id,
    shipmentId: r.shipment_id,
    chargeType: r.charge_type,
    customLabel: r.custom_label ?? undefined,
    direction: r.charge_direction,
    amount: Number(r.amount),
    currency: r.currency,
    chargeDate: r.charge_date,
    note: r.note ?? undefined,
    paymentMethod: r.payment_method ?? undefined,
    status: r.status,
    idempotencyKey: r.idempotency_key ?? undefined,
    exchangeRate: r.exchange_rate == null ? undefined : Number(r.exchange_rate),
    reportingAmount: r.reporting_amount == null ? undefined : Number(r.reporting_amount),
    accountingJournalEntryId: r.accounting_journal_entry_id ?? undefined,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedBy: r.updated_by ?? undefined,
    updatedAt: r.updated_at,
    deletedBy: r.deleted_by ?? undefined,
    deletedAt: r.deleted_at ?? undefined,
  }
}

export function mapPaymentRefund(r: any): PaymentRefund {
  return {
    id: r.id, paymentId: r.payment_id, refundAmount: Number(r.refund_amount), currency: r.currency,
    refundMethod: r.refund_method ?? undefined, refundDate: r.refund_date, reason: r.reason,
    processedBy: r.processed_by ?? undefined, processedByName: r.processed_by_name,
    accountingJournalEntryId: r.accounting_journal_entry_id ?? undefined, createdAt: r.created_at,
  }
}

export function mapExpense(r: any): Expense {
  return {
    id: r.id, date: r.date, category: r.category, description: r.description,
    amount: Number(r.amount), currency: r.currency, reference: r.reference ?? undefined,
    shipmentId: r.shipment_id ?? undefined, notes: r.notes ?? undefined,
    createdAt: r.created_at, createdBy: r.created_by,
    expenseNumber: r.expense_number ?? undefined,
    payee: r.payee ?? undefined,
    paymentMethod: r.payment_method ?? undefined,
    expenseAccountId: r.expense_account_id ?? undefined,
    paymentAccountId: r.payment_account_id ?? undefined,
    exchangeRate: r.exchange_rate == null ? undefined : Number(r.exchange_rate),
    reportingAmount: r.reporting_amount == null ? undefined : Number(r.reporting_amount),
    status: r.status ?? undefined,
    accountingJournalEntryId: r.accounting_journal_entry_id ?? undefined,
    receiptStoragePath: r.receipt_storage_path ?? undefined,
  }
}

export function mapSettings(r: any): CompanySettings {
  return {
    companyName: r.company_name, shortName: r.short_name ?? '', logoPath: r.logo_path ?? '',
    businessType: r.business_type, defaultCurrency: r.default_currency,
    exchangeRatePolicy: r.exchange_rate_policy ?? 'REQUIRE_TODAY',
    defaultItemStickerSize: r.default_item_sticker_size ?? '60x40',
    shippingLabelSize: r.shipping_label_size ?? '152x101',
    labelWidthMm: Number(r.label_width_mm ?? 80),
    labelHeightMm: Number(r.label_height_mm ?? 50),
    labelGapMm: Number(r.label_gap_mm ?? 3),
    defaultOrigin: r.default_origin, defaultDestinationCountry: r.default_destination_country,
    supportedDestinationCities: r.supported_destination_cities ?? [],
    address: r.address, phone: r.phone, whatsapp: r.whatsapp ?? '', email: r.email, website: r.website,
    dubaiAddress: r.dubai_address ?? '', dubaiPhone: r.dubai_phone ?? '', dubaiEmail: r.dubai_email ?? '',
    tanzaniaAddress: r.tanzania_address ?? '', tanzaniaPhone: r.tanzania_phone ?? '', tanzaniaEmail: r.tanzania_email ?? '',
    taxId: r.tax_id, registrationNumber: r.registration_number ?? '',
    bankName: r.bank_name, bankAccount: r.bank_account, bankAccountName: r.bank_account_name ?? '', bankSwift: r.bank_swift,
    iban: r.iban ?? '', paymentInstructions: r.payment_instructions ?? '',
    invoiceFooter: r.invoice_footer ?? '', receiptFooter: r.receipt_footer ?? '',
    quoteFooter: r.quote_footer ?? '', packingListFooter: r.packing_list_footer ?? '',
    poweredByText: r.powered_by_text ?? '',
    trackingPrefix: r.tracking_prefix || DEFAULT_SETTINGS.trackingPrefix,
    packingListPrefix: r.packing_list_prefix || DEFAULT_SETTINGS.packingListPrefix,
    invoicePrefix: r.invoice_prefix || DEFAULT_SETTINGS.invoicePrefix,
    receiptPrefix: r.receipt_prefix || DEFAULT_SETTINGS.receiptPrefix,
    grnPrefix: r.grn_prefix || DEFAULT_SETTINGS.grnPrefix,
    customerPrefix: r.customer_prefix || DEFAULT_SETTINGS.customerPrefix,
    documentNumberTimezone: r.document_number_timezone || DEFAULT_SETTINGS.documentNumberTimezone,
    documentShareExpiryHours: Number(r.document_share_expiry_hours ?? DEFAULT_SETTINGS.documentShareExpiryHours),
    paymentMethods: Array.isArray(r.payment_methods) ? r.payment_methods : DEFAULT_SETTINGS.paymentMethods,
    branches: Array.isArray(r.branches) ? r.branches : [],
    notifyCustomerOnStatusChange: r.notify_customer_on_status_change ?? false,
    notifyCustomerOnPayment: r.notify_customer_on_payment ?? false,
    primaryColor: r.primary_color || DEFAULT_SETTINGS.primaryColor, secondaryColor: r.secondary_color || DEFAULT_SETTINGS.secondaryColor, accentColor: r.accent_color || DEFAULT_SETTINGS.accentColor,
    termsAndConditions: r.terms_and_conditions,
  }
}

export function mapCombinedInvoice(r: any): CombinedInvoice {
  const lines: any[] = Array.isArray(r.lines) ? r.lines : []
  return {
    id: r.id, invoiceNumber: r.invoice_number, customerId: r.customer_id, currency: r.currency,
    issueDate: String(r.issue_date).slice(0, 10), dueDate: r.due_date ? String(r.due_date).slice(0, 10) : undefined,
    note: r.note ?? undefined, shipmentIds: r.shipment_ids ?? [],
    lines: lines.map(line => ({
      shipmentId: line.shipmentId, trackingNumber: line.trackingNumber, invoiceNumber: line.invoiceNumber ?? undefined,
      date: String(line.date ?? ''), description: line.description ?? '', route: line.route ?? '', shipmentType: line.shipmentType ?? '',
      weightKg: Number(line.weightKg ?? 0), volumeCbm: Number(line.volumeCbm ?? 0), pieces: Number(line.pieces ?? 0),
      invoiced: Number(line.invoiced ?? 0), paid: Number(line.paid ?? 0), balance: Number(line.balance ?? 0),
    })),
    totalInvoiced: Number(r.total_invoiced), totalPaid: Number(r.total_paid), totalDue: Number(r.total_due),
    status: r.status, replacedBy: r.replaced_by ?? undefined,
    cancelledAt: r.cancelled_at ?? undefined, cancelledBy: r.cancelled_by ?? undefined, cancelReason: r.cancel_reason ?? undefined,
    createdBy: r.created_by, createdAt: String(r.created_at),
  }
}
