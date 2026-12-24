import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import type { Screen } from '../App'
import { findApplicableExchangeRate } from '../lib/exchangeRateService'
import { calculateBaseAmount, calculateCbm, invoiceAmountWithItems, itemLineInCurrency, perItemAmountUsd, shipmentBaseAmountUsd, withUsdPrices, multiplyDecimal } from '../lib/pricing'
import { filledInvoiceCharges, chargeInInvoiceCurrency, invoiceChargesError, invoiceChargesToSave, invoiceChargesTotal, type InvoiceChargeLine } from '../lib/invoiceCharges'
import { useAppStore } from '../store/useAppStore'
import { canUser, useAuthStore } from '../store/useAuthStore'
import { useRatesStore } from '../store/useRatesStore'
import InvoiceChargeLines from '../components/InvoiceChargeLines'
import PageHeader from '../components/PageHeader'
import ConfirmDialog from '../components/ConfirmDialog'
import { useShipmentDraftStore } from '../store/useShipmentDraftStore'
import { businessToday } from '../lib/businessDate'
import {
  SHIPMENT_STEPS,
  draftCustomerLabel,
  emptyDraftForm,
  emptyDraftItem,
  hasDraftContent,
  parseDraftForm,
  type ShipmentDraftForm,
} from '../lib/shipmentDraft'
import {
  CARGO_EXTRA_CHARGE_LABELS,
  TANZANIA_CITIES,
  formatAmount,
  type Currency,
  type Shipment,
  type ShipmentItem,
  type ShipmentItemUnit,
  type ShipmentType,
} from '../types'

const STEPS = SHIPMENT_STEPS
const ITEM_UNITS: ShipmentItemUnit[] = ['PCS', 'BOX', 'CARTON', 'BAG', 'SET', 'PALLET', 'UNIT', 'OTHER']

interface Props {
  onNavigate: (screen: Screen, id?: string) => void
  /** The draft this entry is saved under. A new id means a new, empty form. */
  draftId: string
}

const emptyItem = emptyDraftItem

// Drafts are loaded once after sign-in; wait for them so reopening the app on
// this screen resumes the saved entry instead of showing an empty form.
export default function CreateShipment({ onNavigate, draftId }: Props) {
  const draftsLoaded = useShipmentDraftStore(state => state.loaded)
  if (!draftsLoaded) {
    return <PageShell title="Create Shipment" subtitle="Loading your saved progress…"><div className="mx-auto max-w-5xl rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading…</div></PageShell>
  }
  return <CreateShipmentForm key={draftId} onNavigate={onNavigate} draftId={draftId} />
}

function CreateShipmentForm({ onNavigate, draftId }: Props) {
  const { customers, settings, addCustomer, addShipment, getExtraChargesForShipment } = useAppStore()
  const { getShippingRate, exchangeRates } = useRatesStore()
  const currentUser = useAuthStore(state => state.currentUser)
  const saveDraftLocal = useShipmentDraftStore(state => state.saveLocal)
  const syncDrafts = useShipmentDraftStore(state => state.sync)
  const removeDraft = useShipmentDraftStore(state => state.remove)
  const syncState = useShipmentDraftStore(state => state.syncState)
  const today = new Date().toISOString().slice(0, 10)

  // Resume a saved draft (from this device or the server) if one exists.
  const [resumed] = useState(() => useShipmentDraftStore.getState().drafts.find(draft => draft.id === draftId))
  const [initial] = useState<ShipmentDraftForm>(() => resumed ? parseDraftForm(resumed.form, crypto.randomUUID()) : emptyDraftForm(crypto.randomUUID()))

  const [step, setStep] = useState(initial.step)
  const [customerId, setCustomerId] = useState(initial.customerId)
  const [customerSearch, setCustomerSearch] = useState(initial.customerSearch)
  const [newCustomer, setNewCustomer] = useState(initial.newCustomer)
  const [shippingMethod, setShippingMethod] = useState<ShipmentType>(initial.shippingMethod)
  const [destinationCity, setDestinationCity] = useState(initial.destinationCity)
  const [items, setItems] = useState<ShipmentItem[]>(initial.items)
  const [weightKg, setWeightKg] = useState(initial.weightKg)
  const [totalCbm, setTotalCbm] = useState(initial.totalCbm)
  const [dimensions, setDimensions] = useState(initial.dimensions)
  const [showCbmCalculator, setShowCbmCalculator] = useState(false)
  const [overrideEnabled, setOverrideEnabled] = useState(initial.overrideEnabled)
  const [overrideRate, setOverrideRate] = useState(initial.overrideRate)
  const [overrideReason, setOverrideReason] = useState(initial.overrideReason)
  const [invoiceCurrency, setInvoiceCurrency] = useState<Currency>(initial.invoiceCurrency)
  const [notes, setNotes] = useState(initial.notes)
  const [charges, setCharges] = useState<InvoiceChargeLine[]>(initial.charges ?? [])
  // Empty = today. Cargo received earlier can be entered with its real date.
  const [shipmentDate, setShipmentDate] = useState(initial.shipmentDate ?? '')
  const businessDay = businessToday()
  const effectiveShipmentDate = shipmentDate || businessDay
  const [saving, setSaving] = useState(false)
  const [createdShipment, setCreatedShipment] = useState<Shipment | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [draftSavedAt, setDraftSavedAt] = useState<string | undefined>(resumed?.updatedAt)
  // One request ID per shipment being entered. It survives failed attempts, so
  // a retry (or a second click) can never create a second shipment; the server
  // returns the one already created. It is stored with the draft, so resuming
  // later keeps the same protection. A new ID is issued only for a new shipment.
  const requestIdRef = useRef(initial.requestId)
  const submittingRef = useRef(false)
  // Set once the shipment is created (or the draft discarded): stop autosaving.
  const finishedRef = useRef(false)
  const draftCreatedAtRef = useRef(resumed?.createdAt ?? new Date().toISOString())

  const selectedCustomer = customers.find(customer => customer.id === customerId)

  const draftForm = useMemo<ShipmentDraftForm>(() => ({
    version: 1, requestId: requestIdRef.current, step, customerId, customerSearch, newCustomer, shippingMethod,
    destinationCity, items, weightKg, totalCbm, dimensions, overrideEnabled, overrideRate, overrideReason,
    invoiceCurrency, notes, ...(shipmentDate ? { shipmentDate } : {}), ...(charges.length ? { charges } : {}),
  }), [step, customerId, customerSearch, newCustomer, shippingMethod, destinationCity, items, weightKg, totalCbm,
    dimensions, overrideEnabled, overrideRate, overrideReason, invoiceCurrency, notes, shipmentDate, charges])

  // Autosave: every change is kept on this device at once and uploaded to the
  // server shortly after typing pauses, so the entry can be resumed anywhere.
  useEffect(() => {
    if (finishedRef.current || !hasDraftContent(draftForm)) return
    const updatedAt = new Date().toISOString()
    saveDraftLocal({
      id: draftId,
      step: draftForm.step,
      customerLabel: draftCustomerLabel(draftForm, selectedCustomer?.name),
      shippingMethod: draftForm.shippingMethod,
      form: draftForm,
      createdAt: draftCreatedAtRef.current,
      updatedAt,
    })
    setDraftSavedAt(updatedAt)
    const timer = window.setTimeout(() => { void syncDrafts() }, 1200)
    return () => window.clearTimeout(timer)
  }, [draftForm])

  // Upload straight away when the person leaves: another screen, another app
  // or tab (page hidden), or closing the page.
  useEffect(() => {
    const flush = () => { void syncDrafts() }
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  async function discardDraft() {
    finishedRef.current = true
    setConfirmDiscard(false)
    try {
      await removeDraft(draftId)
      toast.success('Draft discarded.')
    } catch {
      toast.error('The draft was removed here but could not be deleted on the server. It may reappear later.')
    }
    onNavigate('shipments')
  }
  const matchingCustomers = customers.filter(customer => {
    if (customer.archivedAt) return false
    const query = customerSearch.trim().toLowerCase()
    return query && [customer.name, customer.company, customer.phone, customer.email]
      .some(value => value.toLowerCase().includes(query))
  }).slice(0, 6)
  const configuredRate = getShippingRate(shippingMethod, today)
  const canOverride = canUser(currentUser, 'shipment.rate_override')
  const pricingUnit = shippingMethod === 'Air Cargo' ? 'KG' : 'CBM'
  // Items charged per piece (e.g. phones) are priced quantity x price per piece,
  // in USD, AED or TZS; the weight/CBM rate covers the rest. When every item is
  // per piece there is no weight/CBM charge at all.
  const applicableFx = findApplicableExchangeRate(exchangeRates, today, settings.exchangeRatePolicy)
  const usdToTzs = applicableFx?.rate.usdToTzs
  const usdToAed = applicableFx?.rate.usdToAed
  const pricedItems = withUsdPrices(items, { usdToTzs, usdToAed })
  const perItemItems = pricedItems.filter(item => item.chargeBasis === 'PER_ITEM')
  const hasPerItem = perItemItems.length > 0
  const allPerItem = items.length > 0 && perItemItems.length === items.length
  const missingItemRate = perItemItems.find(item => Number(item.unitPrice) > 0 && item.unitPriceUsd === undefined)
  const measurement = allPerItem ? '0' : shippingMethod === 'Air Cargo' ? weightKg : totalCbm
  const rateOverridden = overrideEnabled && !allPerItem
  const appliedRate = rateOverridden ? overrideRate : configuredRate ? String(configuredRate.rate) : ''
  const freightUsd = Number(measurement) > 0 && Number(appliedRate) > 0 ? calculateBaseAmount(measurement, appliedRate) : '0.00'
  const perItemUsd = perItemAmountUsd(pricedItems)
  const baseAmountUsd = shipmentBaseAmountUsd(measurement, appliedRate || 0, pricedItems)
  const amountIn = (currency: Currency): string | undefined => {
    const fx = currency === 'USD' ? 1 : currency === 'TZS' ? usdToTzs : usdToAed
    if (!fx || missingItemRate) return undefined
    return invoiceAmountWithItems(freightUsd, pricedItems, currency, String(fx))
  }
  const tzsAmount = amountIn('TZS')
  const aedAmount = amountIn('AED')
  const invoiceAmount = amountIn(invoiceCurrency)
  const canAddCharges = canUser(currentUser, 'extra_charges')
  const chargeRates = { usdToTzs, usdToAed }
  const chargeLines = canAddCharges ? filledInvoiceCharges(charges) : []
  const totalDue = invoiceAmount ? Number(invoiceAmount) + invoiceChargesTotal(chargeLines, invoiceCurrency, chargeRates) : undefined
  const totalQuantity = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)

  function validateStep(index: number): string | null {
    if (index === 0 && !selectedCustomer && !newCustomer.name.trim()) return 'Customer Name is required.'
    if (index === 1 && !destinationCity) return 'Destination City is required.'
    if (index === 2) {
      if (items.length === 0) return 'Add at least one cargo item.'
      if (items.some(item => !item.description.trim() || Number(item.quantity) <= 0)) return 'Every cargo item needs a description and quantity greater than zero.'
      if (perItemItems.some(item => !(Number(item.unitPrice) > 0))) return 'Enter a price per piece greater than zero for every item charged per piece.'
      if (missingItemRate) return `An exchange rate for ${missingItemRate.priceCurrency} is not available. Update Exchange Rates or enter the price in USD.`
    }
    if (index === 3 && !allPerItem && (!measurement || Number(measurement) <= 0)) {
      return shippingMethod === 'Air Cargo' ? 'Total Weight must be greater than zero.' : 'Total CBM must be greater than zero.'
    }
    if (index === 4) {
      if (!configuredRate) return `${shippingMethod} rate has not been configured. Please contact an administrator.`
      if (rateOverridden && (!canOverride || Number(overrideRate) <= 0 || !overrideReason.trim())) return 'An authorized override requires a positive rate and a reason.'
    }
    if (index === 6 && shipmentDate && (!/^\d{4}-\d{2}-\d{2}$/.test(shipmentDate) || shipmentDate > businessDay || shipmentDate < '2000-01-01')) {
      return 'Shipment date cannot be in the future.'
    }
    if (index === 5 && invoiceCurrency !== 'USD' && !invoiceAmount) {
      return `An exchange rate for ${invoiceCurrency} is not available. Please update Exchange Rates before generating this invoice.`
    }
    if (index === 5) return invoiceChargesError(chargeLines, invoiceCurrency, chargeRates)
    return null
  }

  function next() {
    const error = validateStep(step)
    if (error) { toast.error(error); return }
    setStep(current => Math.min(current + 1, STEPS.length - 1))
  }

  function updateItem(index: number, patch: Partial<ShipmentItem>) {
    setItems(current => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item))
  }

  function addItem() {
    setItems(current => [...current, emptyItem(current.length + 1)])
  }

  function deleteItem(index: number) {
    setItems(current => current.filter((_, itemIndex) => itemIndex !== index).map((item, itemIndex) => ({
      ...item, itemNumber: itemIndex + 1, sortOrder: itemIndex,
    })))
  }

  function useCalculatedCbm() {
    const cbm = calculateCbm(dimensions.length, dimensions.width, dimensions.height, dimensions.packages)
    if (Number(cbm) <= 0) { toast.error('Enter positive dimensions and package count.'); return }
    setTotalCbm(cbm)
  }

  async function resolveCustomerId(): Promise<string> {
    if (selectedCustomer) return selectedCustomer.id
    const normalizedName = newCustomer.name.trim().toLowerCase()
    const duplicate = customers.find(customer =>
      customer.name.trim().toLowerCase() === normalizedName ||
      (newCustomer.phone.trim() && customer.phone.trim() === newCustomer.phone.trim()) ||
      (newCustomer.email.trim() && customer.email.trim().toLowerCase() === newCustomer.email.trim().toLowerCase())
    )
    if (duplicate) return duplicate.id
    const customer = await addCustomer({
      name: newCustomer.name.trim(),
      company: newCustomer.name.trim(),
      phone: newCustomer.phone.trim(),
      email: newCustomer.email.trim(),
      address: '',
      city: destinationCity,
      notes: 'Created during shipment entry.',
    })
    return customer.id
  }

  async function createShipment() {
    for (let index = 0; index <= 6; index += 1) {
      const error = validateStep(index)
      if (error) { toast.error(error); setStep(index); return }
    }
    if (!configuredRate || !invoiceAmount || !currentUser) return
    if (submittingRef.current) return
    submittingRef.current = true
    setSaving(true)
    try {
      const resolvedCustomerId = await resolveCustomerId()
      const customer = useAppStore.getState().customers.find(entry => entry.id === resolvedCustomerId)
      const selectedRate = invoiceCurrency === 'TZS' ? usdToTzs : invoiceCurrency === 'AED' ? usdToAed : 1
      const shipment = await addShipment({
        status: 'RECEIVED',
        shipmentType: shippingMethod,
        cargoCategory: 'General Cargo',
        serviceType: shippingMethod,
        customerId: resolvedCustomerId,
        origin: settings.defaultOrigin,
        destination: settings.defaultDestinationCountry,
        destinationCity,
        description: items.map(item => item.description.trim()).join(', '),
        items: pricedItems.map(item => item.chargeBasis === 'PER_ITEM'
          ? { ...item, unitPrice: Number(item.unitPrice), priceCurrency: item.priceCurrency ?? 'USD', unitPriceUsd: Number(item.unitPriceUsd) }
          : { ...item, chargeBasis: 'MEASUREMENT' as const, unitPrice: undefined, priceCurrency: undefined, unitPriceUsd: undefined }),
        // Sea Cargo is charged by CBM; its weight is kept for records only.
        weightKg: shippingMethod === 'Air Cargo' ? Number(measurement) : Math.max(0, Number(weightKg) || 0),
        volumeCbm: shippingMethod === 'Sea Cargo' ? Number(measurement) : 0,
        pcs: Math.round(totalQuantity),
        shippingRate: allPerItem ? 'Per piece' : hasPerItem ? `USD ${appliedRate} / ${pricingUnit} + per piece` : `USD ${appliedRate} / ${pricingUnit}`,
        baseRate: Number(invoiceAmount),
        otherCharges: 0,
        discount: 0,
        totalAmount: Number(invoiceAmount),
        amountPaid: 0,
        currency: invoiceCurrency,
        customerNameSnapshot: customer?.name || newCustomer.name.trim(),
        customerPhoneSnapshot: customer?.phone || newCustomer.phone.trim(),
        customerEmailSnapshot: customer?.email || newCustomer.email.trim(),
        pricingUnit,
        standardRateUsd: configuredRate.rate,
        appliedRateUsd: Number(appliedRate),
        rateOverridden,
        overrideReason: rateOverridden ? overrideReason.trim() : undefined,
        overriddenBy: rateOverridden ? currentUser.id : undefined,
        overrideTimestamp: rateOverridden ? new Date().toISOString() : undefined,
        baseCurrency: 'USD',
        baseAmountUsd: Number(baseAmountUsd),
        perItemAmountUsd: Number(perItemUsd),
        usdToTzsRateUsed: usdToTzs,
        usdToAedRateUsed: usdToAed,
        selectedExchangeRate: selectedRate,
        exchangeRateDate: applicableFx?.rate.rateDate,
        invoiceCurrency,
        invoiceAmount: Number(invoiceAmount),
        invoiceFinalizedAt: new Date().toISOString(),
        notes,
        createdBy: currentUser.email,
        shipmentDate: shipmentDate && shipmentDate !== businessDay ? shipmentDate : undefined,
      }, requestIdRef.current, invoiceChargesToSave(chargeLines, invoiceCurrency, chargeRates, effectiveShipmentDate))
      finishedRef.current = true
      removeDraft(draftId).catch(error => console.warn('[drafts] could not remove completed draft:', error))
      setCreatedShipment(shipment)
      setStep(7)
      toast.success(`Shipment ${shipment.trackingNumber} created — invoice ${shipment.invoiceNumber ?? 'pending'}.`, { id: 'create-shipment' })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The shipment could not be created. Your details are kept — please try again.', { id: 'create-shipment', duration: 7000 })
    } finally {
      submittingRef.current = false
      setSaving(false)
    }
  }

  function resetForAnotherShipment() {
    // A new draft id gives a fresh, empty form with a new request ID.
    onNavigate('create-shipment')
  }

  if (createdShipment) {
    const createdCharges = getExtraChargesForShipment(createdShipment.id)
    return (
      <PageShell title="Shipment Created Successfully" subtitle={createdShipment.trackingNumber}>
        <div className="mx-auto max-w-2xl rounded-2xl border border-emerald-200 bg-white p-4 sm:p-6">
          <div className="size-12 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-2xl mb-4">✓</div>
          <SummaryRow label="Shipment Number" value={createdShipment.trackingNumber} />
          <SummaryRow label="Invoice Number" value={createdShipment.invoiceNumber || '—'} />
          <SummaryRow label="Customer" value={createdShipment.customerNameSnapshot || '—'} />
          <SummaryRow label="Shipping" value={createdShipment.shipmentType} />
          <SummaryRow label="Cargo" value={`${createdShipment.items.length} item types / ${totalQuantity} units`} />
          {!allPerItem && <SummaryRow label={createdShipment.pricingUnit === 'KG' ? 'Weight' : 'Volume'} value={`${measurement} ${createdShipment.pricingUnit}`} />}
          {!allPerItem && <SummaryRow label="Shipping Rate" value={`USD ${createdShipment.appliedRateUsd} / ${createdShipment.pricingUnit}`} />}
          {hasPerItem && <SummaryRow label="Charged per piece" value={perItemSummary(perItemItems)} />}
          {createdCharges.map(charge => <SummaryRow key={charge.id} label={charge.customLabel || CARGO_EXTRA_CHARGE_LABELS[charge.chargeType]} value={formatAmount(charge.amount, charge.currency)} />)}
          <SummaryRow label="Invoice" value={formatAmount((createdShipment.invoiceAmount || 0) + createdCharges.reduce((sum, charge) => sum + charge.amount, 0), createdShipment.invoiceCurrency || 'USD')} />
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <button onClick={() => onNavigate('shipment-detail', createdShipment.id)} className="primary-button min-h-11">View Shipment / Invoice</button>
            <button onClick={resetForAnotherShipment} className="secondary-button min-h-11">Create Another Shipment</button>
          </div>
        </div>
      </PageShell>
    )
  }

  return (
    <PageShell title="Create Shipment" subtitle="Shipment and invoice numbers are assigned automatically when saved.">
      <div className="max-w-5xl mx-auto">
        <div className="mb-4 flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between">
          <span data-testid="draft-status">
            {resumed && <strong className="font-semibold text-navy-800">Continuing your saved draft. </strong>}
            {!draftSavedAt || !hasDraftContent(draftForm)
              ? 'Your progress is saved automatically as a draft. You can leave and continue later.'
              : syncState === 'offline'
                ? `Draft saved on this device at ${formatTime(draftSavedAt)}. It will upload when you are back online.`
                : syncState === 'saving'
                  ? 'Saving draft…'
                  : `Draft saved at ${formatTime(draftSavedAt)}. It will not get a shipment number until you create it.`}
          </span>
          {draftSavedAt && hasDraftContent(draftForm) && (
            <button type="button" onClick={() => setConfirmDiscard(true)} className="min-h-9 self-start rounded-lg border border-slate-200 bg-white px-3 font-semibold text-red-600 hover:bg-red-50 sm:self-auto">Discard draft</button>
          )}
        </div>
        <ConfirmDialog
          open={confirmDiscard}
          title="Discard this draft?"
          message="Everything entered for this unfinished shipment will be deleted. This cannot be undone."
          confirmLabel="Discard draft"
          onConfirm={() => { void discardDraft() }}
          onCancel={() => setConfirmDiscard(false)}
        />
        <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-8">
          {STEPS.map((label, index) => (
            <button key={label} onClick={() => index < step && setStep(index)} className={`rounded-lg px-2 py-2 text-[11px] text-center border ${index === step ? 'bg-navy-900 text-white border-navy-900' : index < step ? 'bg-navy-50 text-navy-700 border-navy-200' : 'bg-white text-slate-400 border-slate-200'}`}>
              <span className="font-bold block">{index + 1}</span>{label}
            </button>
          ))}
        </div>

        <div className="min-h-[390px] rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 md:p-7">
          {step === 0 && (
            <Step title="Customer" hint="Search an existing customer or enter a new customer name.">
              <label className="form-label">Search customers</label>
              <input value={customerSearch} onChange={event => { setCustomerSearch(event.target.value); setCustomerId('') }} className="form-input" placeholder="Name, phone or email" />
              {matchingCustomers.length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden mt-2">
                  {matchingCustomers.map(customer => (
                    <button key={customer.id} onClick={() => { setCustomerId(customer.id); setCustomerSearch(customer.name) }} className="block w-full text-left px-4 py-3 hover:bg-slate-50 border-b last:border-0">
                      <span className="block font-semibold text-sm text-slate-800">{customer.name}</span>
                      <span className="text-xs text-slate-500">{customer.phone || 'No phone'} · {customer.email || 'No email'}</span>
                    </button>
                  ))}
                </div>
              )}
              {!selectedCustomer && (
                <div className="grid md:grid-cols-3 gap-3 mt-5 pt-5 border-t">
                  <Field label="Customer Name *"><input value={newCustomer.name} onChange={event => setNewCustomer(current => ({ ...current, name: event.target.value }))} className="form-input" /></Field>
                  <Field label="Phone Number"><input type="tel" value={newCustomer.phone} onChange={event => setNewCustomer(current => ({ ...current, phone: event.target.value }))} className="form-input" /></Field>
                  <Field label="Email Address"><input type="email" value={newCustomer.email} onChange={event => setNewCustomer(current => ({ ...current, email: event.target.value }))} className="form-input" /></Field>
                </div>
              )}
              {selectedCustomer && <div className="mt-4 rounded-xl bg-navy-50 border border-navy-100 p-4 text-sm"><strong>{selectedCustomer.name}</strong><div className="text-navy-700">{selectedCustomer.phone} · {selectedCustomer.email}</div></div>}
            </Step>
          )}

          {step === 1 && (
            <Step title="Shipping Method" hint="Choose how this cargo will be charged.">
              <div className="grid md:grid-cols-2 gap-4">
                {(['Air Cargo', 'Sea Cargo'] as ShipmentType[]).map(method => (
                  <button key={method} onClick={() => { setShippingMethod(method); setOverrideEnabled(false) }} className={`text-left rounded-2xl border-2 p-6 ${shippingMethod === method ? 'border-navy-500 bg-navy-50' : 'border-slate-200 hover:border-slate-300'}`}>
                    <span className="text-3xl">{method === 'Air Cargo' ? '✈' : '▰'}</span>
                    <strong className="block text-lg mt-3">{method.toUpperCase()}</strong>
                    <span className="text-sm text-slate-500">Charged by {method === 'Air Cargo' ? 'KG' : 'CBM'}. Items such as phones can be charged per piece.</span>
                  </button>
                ))}
              </div>
              <Field label="Destination City *"><select value={destinationCity} onChange={event => setDestinationCity(event.target.value)} className="form-input mt-5">{TANZANIA_CITIES.map(city => <option key={city}>{city}</option>)}</select></Field>
            </Step>
          )}

          {step === 2 && (
            <Step title="Cargo Items" hint="Quantity is cargo count, not shipment weight.">
              <div className="space-y-3">
                {items.map((item, index) => (
                  <div key={item.itemNumber} className="grid grid-cols-2 items-end gap-3 rounded-xl border border-slate-200 p-3 md:grid-cols-12">
                    <span className="col-span-2 text-xs font-bold text-slate-400 md:col-span-1">ITEM {index + 1}</span>
                    <Field className="col-span-2 md:col-span-4" label="Description *"><input value={item.description} onChange={event => updateItem(index, { description: event.target.value })} className="form-input" /></Field>
                    <Field className="col-span-1 md:col-span-2" label="Quantity *"><input inputMode="decimal" type="number" min="0.001" step="0.001" value={item.quantity} onChange={event => updateItem(index, { quantity: Number(event.target.value) })} className="form-input" /></Field>
                    <Field className="col-span-1 md:col-span-2" label="Unit"><select value={item.unit} onChange={event => updateItem(index, { unit: event.target.value as ShipmentItemUnit })} className="form-input">{ITEM_UNITS.map(unit => <option key={unit}>{unit}</option>)}</select></Field>
                    <Field className="col-span-2 md:col-span-2" label="Charged"><select aria-label={`How item ${index + 1} is charged`} value={item.chargeBasis === 'PER_ITEM' ? 'PER_ITEM' : 'MEASUREMENT'} onChange={event => updateItem(index, event.target.value === 'PER_ITEM' ? { chargeBasis: 'PER_ITEM', unitPrice: item.unitPrice, priceCurrency: item.priceCurrency ?? 'USD' } : { chargeBasis: 'MEASUREMENT', unitPrice: undefined, priceCurrency: undefined, unitPriceUsd: undefined })} className="form-input"><option value="MEASUREMENT">By {pricingUnit}</option><option value="PER_ITEM">Per piece</option></select></Field>
                    <button disabled={items.length === 1} onClick={() => deleteItem(index)} className="col-span-2 min-h-11 rounded-lg border border-red-100 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:text-slate-300 md:col-span-1" aria-label={`Remove item ${index + 1}`}>Remove</button>
                    {item.chargeBasis === 'PER_ITEM' && (
                      <div className="col-span-2 grid grid-cols-2 items-end gap-3 rounded-lg bg-navy-50 p-3 md:col-span-12 md:grid-cols-12">
                        <Field className="col-span-1 md:col-span-3" label="Price per piece *"><input inputMode="decimal" type="number" min="0.01" step="0.01" value={item.unitPrice ?? ''} onChange={event => updateItem(index, { unitPrice: event.target.value === '' ? undefined : Number(event.target.value) })} className="form-input" placeholder="25" /></Field>
                        <Field className="col-span-1 md:col-span-2" label="Currency"><select aria-label={`Price currency for item ${index + 1}`} value={item.priceCurrency ?? 'USD'} onChange={event => updateItem(index, { priceCurrency: event.target.value as Currency })} className="form-input">{PRICE_CURRENCIES.map(code => <option key={code} value={code}>{CURRENCY_NAMES[code]}</option>)}</select></Field>
                        <div className="col-span-2 pb-3 text-sm text-navy-800 md:col-span-7">{perItemLine(pricedItems[index])}</div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <button onClick={addItem} className="secondary-button mt-4">+ Add Another Item</button>
              <div className="mt-5 bg-slate-50 rounded-xl p-4 text-sm"><strong>Item Types:</strong> {items.length}<span className="mx-3 text-slate-300">|</span><strong>Total Quantity:</strong> {totalQuantity}{hasPerItem && <><span className="mx-3 text-slate-300">|</span><strong>Charged per piece:</strong> {perItemSummary(perItemItems)}</>}</div>
            </Step>
          )}

          {step === 3 && (
            <Step title={shippingMethod === 'Air Cargo' ? 'Total Weight' : 'Total CBM'} hint={hasPerItem ? `Enter only the ${pricingUnit === 'KG' ? 'weight' : 'volume'} of cargo charged by ${pricingUnit}. Items charged per piece are not included.` : `Pricing unit: ${pricingUnit}`}>
              {allPerItem ? (
                <div className="rounded-xl border border-navy-100 bg-navy-50 p-4 text-sm text-navy-800">Every item is charged per piece, so there is no {pricingUnit} charge for this shipment.</div>
              ) : shippingMethod === 'Air Cargo' ? (
                <Field label="Total Weight (KG) *"><input type="number" min="0.0001" step="0.0001" value={weightKg} onChange={event => setWeightKg(event.target.value)} className="form-input text-lg" placeholder="20.75" /></Field>
              ) : (
                <>
                  <Field label="Total CBM *"><input type="number" min="0.0001" step="0.0001" value={totalCbm} onChange={event => setTotalCbm(event.target.value)} className="form-input text-lg" placeholder="3.5" /></Field>
                  <Field label="Total Weight (KG) — optional, not charged"><input type="number" min="0" step="0.01" value={weightKg} onChange={event => setWeightKg(event.target.value)} className="form-input" placeholder="250" /></Field>
                  <button onClick={() => setShowCbmCalculator(value => !value)} className="text-sm text-navy-600 font-semibold mt-3">Calculate CBM from dimensions</button>
                  {showCbmCalculator && (
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-4 p-4 rounded-xl bg-slate-50">
                      {(['length','width','height','packages'] as const).map(key => <Field key={key} label={key === 'packages' ? 'Packages' : `${key[0].toUpperCase()}${key.slice(1)} (CM)`}><input type="number" min="0" value={dimensions[key]} onChange={event => setDimensions(current => ({ ...current, [key]: event.target.value }))} className="form-input" /></Field>)}
                      <button onClick={useCalculatedCbm} className="primary-button self-end">Use CBM</button>
                    </div>
                  )}
                </>
              )}
            </Step>
          )}

          {step === 4 && (
            <Step title="Shipping Price" hint="Company rates are maintained in USD only.">
              {!configuredRate ? (
                <div className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-800">
                  <strong>{shippingMethod} rate has not been configured.</strong>
                  <p className="text-sm mt-1">Please contact an administrator.</p>
                  {canUser(currentUser, 'shipping_rates.manage') && <button onClick={() => onNavigate('settings')} className="secondary-button mt-3">Update Shipping Rates</button>}
                </div>
              ) : (
                <>
                  <div className="grid md:grid-cols-3 gap-4">
                    <Metric label={shippingMethod === 'Air Cargo' ? 'Weight' : 'Volume'} value={allPerItem ? 'Not charged' : `${measurement || '0'} ${pricingUnit}`} />
                    <Metric label={`Company Rate / ${pricingUnit}`} value={`USD ${configuredRate.rate}`} />
                    <Metric label="Base Shipping Price" value={`USD ${baseAmountUsd}`} highlight />
                  </div>
                  {!allPerItem && <div className="mt-5 text-center text-lg font-semibold">{measurement || '0'} × USD {appliedRate || '0'} / {pricingUnit} = USD {freightUsd}</div>}
                  {hasPerItem && (
                    <div className="mt-4 rounded-xl border border-slate-200 p-4 text-sm" data-testid="per-item-breakdown">
                      <div className="mb-2 text-xs font-bold uppercase tracking-wide text-navy-600">Charged per piece</div>
                      {perItemItems.map(item => <SummaryRow key={item.itemNumber} label={item.description || `Item ${item.itemNumber}`} value={perItemLine(item)} />)}
                      <SummaryRow label="Total" value={`USD ${baseAmountUsd}`} />
                    </div>
                  )}
                  {canOverride && !allPerItem && (
                    <div className="mt-6 pt-5 border-t">
                      <label className="flex gap-2 items-center text-sm font-semibold"><input type="checkbox" checked={overrideEnabled} onChange={event => setOverrideEnabled(event.target.checked)} /> Override Rate</label>
                      {overrideEnabled && <div className="grid md:grid-cols-2 gap-3 mt-3"><Field label={`New Rate (USD / ${pricingUnit}) *`}><input type="number" value={overrideRate} onChange={event => setOverrideRate(event.target.value)} className="form-input" /></Field><Field label="Override Reason *"><input value={overrideReason} onChange={event => setOverrideReason(event.target.value)} className="form-input" /></Field></div>}
                    </div>
                  )}
                </>
              )}
            </Step>
          )}

          {step === 5 && (
            <Step title="Invoice Currency" hint="Which currency will the customer pay in?">
              {applicableFx?.isCarryForward && <div className="mb-4 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-800">Using approved exchange rate from {applicableFx.rate.rateDate}. This date will be saved on the invoice.</div>}
              {!applicableFx && <div className="mb-4 rounded-xl bg-red-50 border border-red-200 p-3 text-sm text-red-800">Today's exchange rates have not been configured. USD invoices may continue; TZS/AED invoices are blocked.</div>}
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {(['USD','TZS','AED'] as Currency[]).map(currency => <button key={currency} onClick={() => setInvoiceCurrency(currency)} className={`min-h-11 rounded-xl border-2 p-3 font-bold sm:p-5 ${invoiceCurrency === currency ? 'border-navy-500 bg-navy-50 text-navy-800' : 'border-slate-200'}`}>{currency}</button>)}
              </div>
              <div className="grid md:grid-cols-3 gap-4 mt-6">
                <Metric label="USD" value={formatAmount(Number(baseAmountUsd), 'USD')} />
                <Metric label="TZS" value={tzsAmount ? formatAmount(Number(tzsAmount), 'TZS') : 'Not available'} />
                <Metric label="AED" value={aedAmount ? formatAmount(Number(aedAmount), 'AED') : 'Not available'} />
              </div>
              {canAddCharges && (
                <div className="border-t border-slate-200 pt-5">
                  <h3 className="text-sm font-bold text-slate-800">Other charges on this invoice</h3>
                  <p className="mb-3 text-sm text-slate-500">Optional. Each charge is printed on the customer's invoice and added to the total due.</p>
                  <InvoiceChargeLines lines={charges} onChange={setCharges} invoiceCurrency={invoiceCurrency} rates={chargeRates} disabled={saving} />
                </div>
              )}
              <div className="mt-5 flex flex-col gap-2 rounded-xl bg-navy-900 p-5 text-white sm:flex-row sm:justify-between"><span>Total Due</span><strong className="break-words text-xl" data-testid="wizard-total-due">{totalDue !== undefined ? formatAmount(totalDue, invoiceCurrency) : 'Rate required'}</strong></div>
            </Step>
          )}

          {step === 6 && (
            <Step title="Review Shipment" hint="Confirm the customer, cargo, price and invoice before creating.">
              <div className="grid md:grid-cols-2 gap-4">
                <ReviewCard title="Customer"><SummaryRow label="Name" value={selectedCustomer?.name || newCustomer.name} /><SummaryRow label="Phone" value={selectedCustomer?.phone || newCustomer.phone || '—'} /><SummaryRow label="Email" value={selectedCustomer?.email || newCustomer.email || '—'} /></ReviewCard>
                <ReviewCard title="Shipping"><SummaryRow label="Method" value={shippingMethod} /><SummaryRow label="Destination" value={`${destinationCity}, Tanzania`} /><SummaryRow label="Shipment Date" value={effectiveShipmentDate === businessDay ? `${effectiveShipmentDate} (today)` : effectiveShipmentDate} />{!allPerItem && <SummaryRow label={pricingUnit} value={`${measurement} ${pricingUnit}`} />}</ReviewCard>
                <ReviewCard title="Cargo Items">{items.map(item => <SummaryRow key={item.itemNumber} label={`${item.itemNumber}. ${item.description}`} value={item.chargeBasis === 'PER_ITEM' ? perItemLine(pricedItems[items.indexOf(item)]) : `${item.quantity} ${item.unit}`} />)}</ReviewCard>
                <ReviewCard title="Pricing & Invoice">{!allPerItem && <SummaryRow label="Applied Rate" value={`USD ${appliedRate} / ${pricingUnit}`} />}{hasPerItem && <SummaryRow label="Charged per piece" value={perItemSummary(perItemItems)} />}<SummaryRow label="Base Value" value={`USD ${baseAmountUsd}`} /><SummaryRow label="Invoice Currency" value={invoiceCurrency} />{chargeLines.map(line => <SummaryRow key={line.id} label={line.chargeType === 'other' ? line.label.trim() : CARGO_EXTRA_CHARGE_LABELS[line.chargeType]} value={formatAmount(chargeInInvoiceCurrency(line, invoiceCurrency, chargeRates) ?? 0, invoiceCurrency)} />)}<SummaryRow label="Invoice Total" value={totalDue !== undefined ? formatAmount(totalDue, invoiceCurrency) : '—'} /><SummaryRow label="FX Rate Date" value={applicableFx?.rate.rateDate || 'Not required for USD'} /></ReviewCard>
              </div>
              <Field label="Shipment Date (date cargo was received)">
                <input type="date" max={businessDay} value={effectiveShipmentDate} onChange={event => setShipmentDate(event.target.value === businessDay ? '' : event.target.value)} className="form-input max-w-xs" data-testid="shipment-date" />
                <span className="mt-1 block text-xs text-slate-500">Leave as today for new cargo. Choose an earlier date to enter cargo received before today. Shipment and invoice numbers are still assigned today.</span>
              </Field>
              <Field label="Internal Notes"><textarea value={notes} onChange={event => setNotes(event.target.value)} rows={3} className="form-input resize-none" /></Field>
            </Step>
          )}

          {step === 7 && !createdShipment && (
            <Step title="Create Shipment / Invoice" hint="The exact cargo and exchange rates below will be saved permanently.">
              <div className="max-w-xl mx-auto text-center py-8">
                <div className="text-4xl mb-4">✓</div>
                <h3 className="text-xl font-bold text-slate-800">Ready to create shipment</h3>
                <p className="text-sm text-slate-500 mt-2">Invoice: {totalDue !== undefined ? formatAmount(totalDue, invoiceCurrency) : '—'}</p>
                <p className="text-xs text-slate-400 mt-1">Shipment and invoice numbers are assigned when saved.</p>
                <button onClick={createShipment} disabled={saving} aria-busy={saving} className="primary-button mt-6 px-8 py-3 inline-flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-70">
                  {saving && <svg className="size-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>}
                  {saving ? 'Creating…' : 'Create Shipment & Invoice'}
                </button>
              </div>
            </Step>
          )}
        </div>

        <div className="sticky bottom-0 z-10 -mx-3 mt-4 flex items-center border-t border-slate-200 bg-white/95 px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0 sm:py-0">
          <button disabled={saving} onClick={() => step === 0 ? onNavigate('dashboard') : setStep(current => current - 1)} className="secondary-button min-h-11 disabled:opacity-60">{step === 0 ? 'Cancel' : 'Back'}</button>
          {step < 7 && <button onClick={next} className="primary-button ml-auto min-h-11">Continue</button>}
        </div>
      </div>
    </PageShell>
  )
}

const PRICE_CURRENCIES: Currency[] = ['USD', 'AED', 'TZS']
const CURRENCY_NAMES: Record<Currency, string> = { USD: 'USD', AED: 'AED (Dirham)', TZS: 'TZS' }

/** "5 × TZS 50,000 = TZS 250,000 (USD 96.15)" for one item charged per piece. */
function perItemLine(item: ShipmentItem): string {
  const currency = item.priceCurrency ?? 'USD'
  const price = Number(item.unitPrice) || 0
  const local = Number(itemLineInCurrency(item, currency, 1))
  const text = `${item.quantity || 0} × ${formatAmount(price, currency)} = ${formatAmount(local, currency)}`
  if (currency === 'USD') return text
  return item.unitPriceUsd === undefined ? `${text} (exchange rate needed)` : `${text} (USD ${multiplyDecimal(item.quantity, item.unitPriceUsd, 2)})`
}

/** Per-piece totals grouped by the currency they were entered in. */
function perItemSummary(items: ShipmentItem[]): string {
  const totals = new Map<Currency, number>()
  for (const item of items) {
    const currency = item.priceCurrency ?? 'USD'
    totals.set(currency, (totals.get(currency) ?? 0) + Number(itemLineInCurrency(item, currency, 1)))
  }
  return [...totals].map(([currency, amount]) => formatAmount(amount, currency)).join(' + ')
}

function formatTime(value: string): string {
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function PageShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return <div className="app-page"><PageHeader title={title} description={<span className="break-all">{subtitle}</span>} />{children}</div>
}

function Step({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return <section><h2 className="text-lg font-bold text-slate-800">{title}</h2><p className="text-sm text-slate-500 mb-6">{hint}</p><div className="space-y-4">{children}</div></section>
}

function Field({ label, className = '', children }: { label: string; className?: string; children: React.ReactNode }) {
  return <label className={`block ${className}`}><span className="form-label">{label}</span>{children}</label>
}

function Metric({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return <div className={`rounded-xl border p-4 ${highlight ? 'border-navy-300 bg-navy-50' : 'border-slate-200 bg-slate-50'}`}><div className="text-xs text-slate-500">{label}</div><div className="font-bold text-slate-800 mt-1">{value}</div></div>
}

function ReviewCard({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="rounded-xl border border-slate-200 p-4"><h3 className="text-xs font-bold uppercase tracking-wide text-navy-600 mb-3">{title}</h3>{children}</div>
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-4 py-1.5 text-sm border-b border-slate-100 last:border-0"><span className="text-slate-500">{label}</span><span className="font-medium text-slate-800 text-right">{value}</span></div>
}
