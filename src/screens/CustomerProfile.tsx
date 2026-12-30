import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useAppStore } from '../store/useAppStore'
import { useAuthStore } from '../store/useAuthStore'
import { hasPermission } from '../lib/permissions'
import { customerAccountSummary, isCountedPayment, isCustomerPayment, openAdvances } from '../lib/customerAccount'
import { ledgerEntriesByCustomer } from '../lib/customerLedger'
import { generateCustomerStatementPDF, type StatementShipmentRow } from '../lib/pdf'
import { advanceReceiptDocument, combinedInvoiceDocument, grnDocument, invoiceDocument, labelDocument, packingListDocument, paymentReceiptDocument, statementDocument } from '../lib/shareableDocuments'
import type { ShareableDocument } from '../lib/documentShare'
import { buildDocuments, canShareFiles, downloadBlob, mergePdfs, shareFiles } from '../lib/documentBundle'
import { bundleFileName } from '../lib/documentShareText'
import { businessToday } from '../lib/businessDate'
import { statementWhatsappMessage, whatsappLink } from '../lib/whatsapp'
import { CARGO_EXTRA_CHARGE_LABELS, formatAmount } from '../types'
import type { CombinedInvoice, Currency, Customer, PaymentRecord } from '../types'
import { PaymentBadge, StatusBadge } from '../components/StatusBadge'
import PDFViewer from '../components/PDFViewer'
import ShareDocumentDialog, { ShareIcon } from '../components/ShareDocumentDialog'
import BulkShareDialog from '../components/BulkShareDialog'
import CustomerPaymentModal from '../components/CustomerPaymentModal'
import CustomerLedger from '../components/CustomerLedger'
import CombinedInvoiceModal from '../components/CombinedInvoiceModal'
import ConfirmDialog from '../components/ConfirmDialog'
import Modal from '../components/Modal'
import type { Screen } from '../App'

interface Props { customerId: string; onNavigate: (s: Screen, id?: string) => void }

type Tab = 'shipments' | 'ledger' | 'combined' | 'payments' | 'documents' | 'charges'
type DocKind = 'statement' | 'combined-invoice' | 'invoice' | 'grn' | 'receipt' | 'label' | 'packing-list'

interface DocRow {
  key: string
  kind: DocKind
  number: string
  detail: string
  date: string
  amount?: string
  shipmentId?: string
  paymentId?: string
  packingListId?: string
  combinedInvoiceId?: string
}

const DOC_LABELS: Record<DocKind, string> = { statement: 'Statement', 'combined-invoice': 'Combined Invoice', invoice: 'Invoice', grn: 'GRN', receipt: 'Receipt', label: 'Shipping Label', 'packing-list': 'Packing List' }
const DOC_FILTERS: Array<{ kind: DocKind | 'all'; label: string }> = [
  { kind: 'all', label: 'All' }, { kind: 'combined-invoice', label: 'Combined' }, { kind: 'invoice', label: 'Invoices' }, { kind: 'receipt', label: 'Receipts' }, { kind: 'grn', label: 'GRNs' },
  { kind: 'label', label: 'Labels' }, { kind: 'statement', label: 'Statement' }, { kind: 'packing-list', label: 'Packing Lists' },
]
/** Packing lists show other customers' cargo, so they are never sent to a customer. */
const sendable = (kind: DocKind) => kind !== 'packing-list'
const MAX_BULK = 40
const DOC_COLORS: Record<DocKind, string> = {
  statement: 'bg-slate-200 text-slate-700',
  'combined-invoice': 'bg-rose-100 text-rose-700',
  grn: 'bg-sky-100 text-sky-700',
  invoice: 'bg-navy-100 text-navy-700',
  receipt: 'bg-emerald-100 text-emerald-700',
  label: 'bg-amber-100 text-amber-700',
  'packing-list': 'bg-violet-100 text-violet-700',
}
const CURRENCY_ORDER: Currency[] = ['USD', 'TZS', 'AED']

export default function CustomerProfile({ customerId, onNavigate }: Props) {
  const customer = useAppStore(state => state.customers.find(candidate => candidate.id === customerId))
  if (!customer) {
    return (
      <div className="app-page flex items-center justify-center">
        <div className="premium-card max-w-sm p-6 text-center">
          <h1 className="font-semibold text-slate-800">Customer not found</h1>
          <p className="mt-1 text-sm text-slate-500">It may have been deleted.</p>
          <button onClick={() => onNavigate('customers')} className="primary-button mt-4">Back to Customers</button>
        </div>
      </div>
    )
  }
  return <CustomerProfileContent key={customer.id} customer={customer} onNavigate={onNavigate} />
}

function CustomerProfileContent({ customer, onNavigate }: { customer: Customer; onNavigate: Props['onNavigate'] }) {
  const { shipments, payments, extraCharges, packingLists, packingBoxes, packingAllocations, customers, settings, getPaymentsForShipment, getExtraChargesForShipment, combinedInvoices: allCombinedInvoices, loadCombinedInvoices, cancelCombinedInvoice, applyAdvance } = useAppStore()
  const currentUser = useAuthStore(s => s.currentUser)
  const can = (code: Parameters<typeof hasPermission>[1]) => hasPermission(currentUser?.role, code, currentUser?.permissionsMode, currentUser?.permissions)
  const canSeePayments = can('payments.view')
  const canRecordPayments = can('payments.create')
  const [payOpen, setPayOpen] = useState(false)
  const [combineOpen, setCombineOpen] = useState(false)
  const [payInvoice, setPayInvoice] = useState<CombinedInvoice | null>(null)
  const [cancelInvoice, setCancelInvoice] = useState<CombinedInvoice | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    if (!canSeePayments) return
    loadCombinedInvoices(customer.id).catch(error => console.error('[CustomerProfile] combined invoices could not be loaded:', error))
  }, [customer.id, canSeePayments, loadCombinedInvoices])

  const tabsRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<Tab>('shipments')
  const [loadingDoc, setLoadingDoc] = useState<string | null>(null)
  const [viewer, setViewer] = useState<{ url: string; title: string; download: () => void } | null>(null)
  const [docFilter, setDocFilter] = useState<DocKind | 'all'>('all')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState<string | null>(null)
  const [bulkShare, setBulkShare] = useState<ShareableDocument[] | null>(null)
  const [shareOne, setShareOne] = useState<ShareableDocument | null>(null)
  const [readyFiles, setReadyFiles] = useState<{ documents: ShareableDocument[]; blobs: Blob[] } | null>(null)
  const phoneCanShareFiles = useMemo(() => canShareFiles(), [])

  const summary = useMemo(() => customerAccountSummary(customer.id, shipments, payments, extraCharges), [customer.id, shipments, payments, extraCharges])
  const shipmentIds = useMemo(() => new Set(summary.rows.map(row => row.shipment.id)), [summary.rows])
  const shipmentById = useMemo(() => new Map(summary.rows.map(row => [row.shipment.id, row.shipment])), [summary.rows])

  const combinedInvoices = useMemo(() => allCombinedInvoices
    .filter(invoice => invoice.customerId === customer.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [allCombinedInvoices, customer.id])
  /** What is still owed today on each combined invoice (its shipments' current balances). */
  const combinedOwed = useMemo(() => new Map(combinedInvoices.map(invoice => {
    const onInvoice = new Set(invoice.shipmentIds)
    const owedNow = summary.rows
      .filter(row => onInvoice.has(row.shipment.id) && !row.voided && row.financial.balance > 0.005)
      .reduce((sum, row) => sum + row.financial.balance, 0)
    return [invoice.id, Math.round(owedNow * 100) / 100]
  })), [combinedInvoices, summary.rows])

  const customerPayments = useMemo(() => payments
    .filter(payment => isCustomerPayment(payment, shipmentIds, customer.id))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)), [payments, shipmentIds, customer.id])
  const advances = useMemo(() => openAdvances(customer.id, payments), [customer.id, payments])
  const [advanceUse, setAdvanceUse] = useState<{ advance: PaymentRecord; amount: number; requestId: string } | null>(null)
  const [usingAdvance, setUsingAdvance] = useState(false)

  const ledgerEntries = useMemo(() => ledgerEntriesByCustomer(summary.rows.map(row => row.shipment), payments, extraCharges).get(customer.id) ?? [], [summary.rows, payments, extraCharges, customer.id])

  const customerCharges = useMemo(() => extraCharges
    .filter(charge => shipmentIds.has(charge.shipmentId) && charge.status === 'ACTIVE' && charge.direction === 'billable_to_customer')
    .sort((a, b) => b.chargeDate.localeCompare(a.chargeDate)), [extraCharges, shipmentIds])

  const customerPackingLists = useMemo(() => packingLists.filter(list => list.shipmentIds.some(id => shipmentIds.has(id))), [packingLists, shipmentIds])

  const documents = useMemo((): DocRow[] => {
    const rows: DocRow[] = []
    for (const { shipment, financial, currency, voided } of summary.rows) {
      rows.push({ key: `inv-${shipment.id}`, kind: 'invoice', number: shipment.invoiceNumber || shipment.trackingNumber, detail: `${shipment.trackingNumber}${voided ? ' · VOIDED' : ''}`, date: shipment.createdAt, amount: formatAmount(financial.totalDue, currency), shipmentId: shipment.id })
      rows.push({ key: `grn-${shipment.id}`, kind: 'grn', number: shipment.trackingNumber, detail: `Goods Received Note · ${shipment.description}`, date: shipment.createdAt, shipmentId: shipment.id })
      rows.push({ key: `lbl-${shipment.id}`, kind: 'label', number: `LBL-${shipment.trackingNumber}`, detail: shipment.description, date: shipment.createdAt, shipmentId: shipment.id })
    }
    if (canSeePayments) {
      for (const payment of customerPayments) {
        if (!payment.shipmentId && payment.kind !== 'ADVANCE') continue
        rows.push({ key: `rct-${payment.id}`, kind: 'receipt', number: payment.receiptNumber, detail: `${payment.shipmentId ? shipmentById.get(payment.shipmentId)?.trackingNumber ?? '' : 'Advance'} · ${payment.method}`, date: payment.date, amount: formatAmount(payment.amount, payment.currency), shipmentId: payment.shipmentId, paymentId: payment.id })
      }
    }
    if (canSeePayments) {
      for (const invoice of combinedInvoices) {
        const state = invoice.status === 'ACTIVE' ? `${invoice.lines.length} shipments` : invoice.status
        rows.push({ key: `cinv-${invoice.id}`, kind: 'combined-invoice', number: invoice.invoiceNumber, detail: `Combined invoice · ${state}`, date: invoice.createdAt, amount: formatAmount(invoice.totalDue, invoice.currency), combinedInvoiceId: invoice.id })
      }
    }
    for (const list of customerPackingLists) {
      const own = list.shipmentIds.filter(id => shipmentIds.has(id)).length
      rows.push({ key: `pl-${list.id}`, kind: 'packing-list', number: list.listId, detail: `${list.status} · ${own} of ${list.shipmentIds.length} shipments are this customer's`, date: list.createdAt, packingListId: list.id })
    }
    rows.sort((a, b) => b.date.localeCompare(a.date))
    // The account statement is always today's, so it sits at the top.
    if (canSeePayments && summary.rows.length) rows.unshift({ key: `stm-${customer.id}`, kind: 'statement', number: customer.customerCode || customer.name, detail: 'Account statement as of today: invoiced, paid and owed', date: businessToday() })
    return rows
  }, [summary.rows, customerPayments, customerPackingLists, combinedInvoices, shipmentById, shipmentIds, canSeePayments, customer.id, customer.customerCode, customer.name])

  const visibleDocuments = useMemo(() => docFilter === 'all' ? documents : documents.filter(doc => doc.kind === docFilter), [documents, docFilter])
  const docCounts = useMemo(() => documents.reduce<Record<string, number>>((counts, doc) => ({ ...counts, [doc.kind]: (counts[doc.kind] ?? 0) + 1 }), { all: documents.length }), [documents])
  const selectedDocs = useMemo(() => documents.filter(doc => selected.has(doc.key)), [documents, selected])
  const allVisibleSelected = visibleDocuments.length > 0 && visibleDocuments.every(doc => selected.has(doc.key))

  const displayName = customer.company || customer.name
  const statementRows = useMemo((): StatementShipmentRow[] => summary.rows.map(row => ({
    shipment: row.shipment, currency: row.currency, voided: row.voided,
    totalDue: row.financial.totalDue, paid: row.shipment.amountPaid, balance: row.financial.balance,
  })), [summary.rows])

  async function openStatement() {
    setLoadingDoc('statement')
    try {
      const today = businessToday()
      const url = await generateCustomerStatementPDF(customer, statementRows, customerPayments, settings, today, 'view')
      setViewer({ url, title: `Statement · ${displayName}`, download: () => { generateCustomerStatementPDF(customer, statementRows, customerPayments, settings, today, 'download') } })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The statement could not be created.')
    } finally {
      setLoadingDoc(null)
    }
  }

  /** The consolidated statement is made on the Ledger tab, where the period is chosen. */
  function openLedger() {
    setTab('ledger')
    tabsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const owed = Object.fromEntries((Object.entries(summary.byCurrency) as Array<[Currency, { outstanding: number }]>).map(([currency, totals]) => [currency, totals.outstanding]))
  const balanceWhatsapp = whatsappLink(customer.phone, statementWhatsappMessage({
    companyName: settings.companyName,
    customerName: customer.name || displayName,
    owed,
    unpaidShipments: summary.rows.filter(row => !row.voided && row.financial.balance > 0.005).map(row => row.shipment.trackingNumber),
  }))

  function shareableFor(doc: DocRow): ShareableDocument | null {
    const shipment = doc.shipmentId ? shipmentById.get(doc.shipmentId) : undefined
    if (doc.kind === 'statement') return statementDocument(customer, statementRows, customerPayments, settings, doc.date)
    if (doc.kind === 'combined-invoice') {
      const invoice = combinedInvoices.find(candidate => candidate.id === doc.combinedInvoiceId)
      return invoice ? combinedInvoiceDocument(invoice, customer, settings, shipments) : null
    }
    if (doc.kind === 'invoice' && shipment) return invoiceDocument(shipment, customer, getPaymentsForShipment(shipment.id), settings, getExtraChargesForShipment(shipment.id))
    if (doc.kind === 'grn' && shipment) return grnDocument(shipment, customer, getPaymentsForShipment(shipment.id), settings, getExtraChargesForShipment(shipment.id))
    if (doc.kind === 'label' && shipment) return labelDocument(shipment, customer, settings)
    if (doc.kind === 'receipt' && !shipment && doc.paymentId) {
      const payment = payments.find(candidate => candidate.id === doc.paymentId)
      return payment ? advanceReceiptDocument(payment, customer, settings) : null
    }
    if (doc.kind === 'receipt' && shipment && doc.paymentId) {
      const payment = payments.find(candidate => candidate.id === doc.paymentId)
      return payment ? paymentReceiptDocument(payment, shipment, customer, settings, getPaymentsForShipment(shipment.id), getExtraChargesForShipment(shipment.id)) : null
    }
    if (doc.kind === 'packing-list' && doc.packingListId) {
      const list = packingLists.find(candidate => candidate.id === doc.packingListId)
      if (!list) return null
      return packingListDocument(list, shipments.filter(candidate => list.shipmentIds.includes(candidate.id)), packingBoxes.filter(box => box.packingListId === list.id), packingAllocations, customers, settings)
    }
    return null
  }

  function showPdf(blob: Blob, title: string, fileName: string) {
    const url = URL.createObjectURL(blob)
    setViewer({ url, title, download: () => downloadBlob(blob, fileName) })
  }

  function closeViewer() {
    if (viewer?.url.startsWith('blob:')) URL.revokeObjectURL(viewer.url)
    setViewer(null)
  }

  async function openDoc(doc: DocRow, freshInvoice?: CombinedInvoice) {
    const shareable = freshInvoice ? combinedInvoiceDocument(freshInvoice, customer, settings, shipments) : shareableFor(doc)
    if (!shareable) { toast.error('This document is no longer available.'); return }
    setLoadingDoc(doc.key)
    try {
      showPdf(await shareable.build(), shareable.title, shareable.fileName)
    } catch {
      toast.error('Failed to generate document')
    } finally {
      setLoadingDoc(null)
    }
  }

  async function downloadDoc(doc: DocRow) {
    const shareable = shareableFor(doc)
    if (!shareable) { toast.error('This document is no longer available.'); return }
    setLoadingDoc(`dl-${doc.key}`)
    try {
      downloadBlob(await shareable.build(), shareable.fileName)
    } catch {
      toast.error('Failed to generate document')
    } finally {
      setLoadingDoc(null)
    }
  }

  function combinedDocRow(invoice: CombinedInvoice): DocRow {
    return { key: `cinv-${invoice.id}`, kind: 'combined-invoice', number: invoice.invoiceNumber, detail: '', date: invoice.createdAt, combinedInvoiceId: invoice.id }
  }

  async function confirmUseAdvance() {
    if (!advanceUse || usingAdvance) return
    setUsingAdvance(true)
    try {
      await applyAdvance(advanceUse)
      toast.success('Advance used on unpaid invoices.')
      setAdvanceUse(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The advance could not be used.')
    } finally {
      setUsingAdvance(false)
    }
  }

  async function confirmCancelInvoice() {
    if (!cancelInvoice || cancelling) return
    if (!cancelReason.trim()) { toast.error('Give a reason for cancelling.'); return }
    setCancelling(true)
    try {
      await cancelCombinedInvoice(cancelInvoice.id, cancelReason.trim())
      toast.success(`${cancelInvoice.invoiceNumber} cancelled. The shipment invoices are unchanged.`)
      setCancelInvoice(null)
      setCancelReason('')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The combined invoice could not be cancelled.')
    } finally {
      setCancelling(false)
    }
  }

  function toggleSelected(key: string) {
    setReadyFiles(null)
    setSelected(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleAllVisible() {
    setReadyFiles(null)
    setSelected(current => {
      const next = new Set(current)
      if (allVisibleSelected) visibleDocuments.forEach(doc => next.delete(doc.key))
      else visibleDocuments.forEach(doc => next.add(doc.key))
      return next
    })
  }

  function selectedShareables(): ShareableDocument[] | null {
    if (selectedDocs.length > MAX_BULK) { toast.error(`Select up to ${MAX_BULK} documents at a time.`); return null }
    const list = selectedDocs.map(shareableFor).filter((doc): doc is ShareableDocument => doc !== null)
    if (!list.length) { toast.error('Select at least one document.'); return null }
    return list
  }

  /** Builds the selected PDFs and joins them into one, in the order shown. */
  async function buildSelectedBundle(): Promise<{ blob: Blob; fileName: string; count: number } | null> {
    const list = selectedShareables()
    if (!list) return null
    const blobs = await buildDocuments(list, (done, total) => setBulkBusy(`Preparing ${Math.min(done + 1, total)} of ${total}…`))
    setBulkBusy('Joining into one PDF…')
    const blob = list.length === 1 ? blobs[0] : await mergePdfs(blobs)
    return { blob, fileName: list.length === 1 ? list[0].fileName : bundleFileName(customer.customerCode || displayName, list.length, businessToday()), count: list.length }
  }

  async function viewSelected() {
    try {
      const bundle = await buildSelectedBundle()
      if (bundle) showPdf(bundle.blob, `${displayName} · ${bundle.count} document${bundle.count === 1 ? '' : 's'}`, bundle.fileName)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The documents could not be prepared.')
    } finally {
      setBulkBusy(null)
    }
  }

  async function downloadSelected() {
    try {
      const bundle = await buildSelectedBundle()
      if (bundle) { downloadBlob(bundle.blob, bundle.fileName); toast.success(`${bundle.count} document${bundle.count === 1 ? '' : 's'} downloaded as one PDF.`) }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The documents could not be prepared.')
    } finally {
      setBulkBusy(null)
    }
  }

  function sendableSelection(): ShareableDocument[] | null {
    const skipped = selectedDocs.filter(doc => !sendable(doc.kind)).length
    const list = selectedShareables()
    if (!list) return null
    const toSend = list.filter(doc => doc.type !== 'PACKING_LIST')
    if (skipped) toast(`${skipped} packing list${skipped === 1 ? ' was' : 's were'} left out: packing lists show other customers' cargo.`, { duration: 6000 })
    if (!toSend.length) { toast.error('Select an invoice, receipt, GRN, label or statement to send.'); return null }
    return toSend
  }

  function sendSelected() {
    const list = sendableSelection()
    if (list) setBulkShare(list)
  }

  /**
   * Phones/PCs with a share sheet: attach the PDFs themselves (e.g. to WhatsApp).
   * The share sheet only opens straight from a click, so the PDFs are prepared
   * first and a second button ("Send N PDF files now") opens it.
   */
  async function prepareSelectedFiles() {
    const list = sendableSelection()
    if (!list) return
    try {
      const blobs = await buildDocuments(list, (done, total) => setBulkBusy(`Preparing ${Math.min(done + 1, total)} of ${total}…`))
      setReadyFiles({ documents: list, blobs })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The documents could not be prepared.')
    } finally {
      setBulkBusy(null)
    }
  }

  async function sendReadyFiles() {
    if (!readyFiles) return
    try {
      const shared = await shareFiles(readyFiles.documents, readyFiles.blobs, `${settings.companyName}: ${readyFiles.documents.map(doc => doc.title).join(', ')}`)
      if (shared) { toast.success('Documents handed to the app you chose.'); setReadyFiles(null) }
    } catch (error) {
      toast.error(error instanceof Error ? `This device could not share the files: ${error.message}` : 'This device could not share the files.')
    }
  }


  const currencies = CURRENCY_ORDER.filter(currency => summary.byCurrency[currency])
  const totalOutstanding = currencies.filter(currency => (summary.byCurrency[currency]?.outstanding ?? 0) > 0)
  const lastActivity = [summary.lastShipmentAt?.slice(0, 10), summary.lastPaymentAt].filter(Boolean).sort().at(-1)

  const tabs: Array<{ key: Tab; label: string; count: number; show: boolean }> = [
    { key: 'shipments', label: 'Shipments', count: summary.shipmentCount, show: true },
    { key: 'ledger', label: 'Ledger', count: ledgerEntries.length, show: canSeePayments },
    { key: 'combined', label: 'Combined Invoices', count: combinedInvoices.length, show: canSeePayments },
    { key: 'payments', label: 'Payments', count: customerPayments.length, show: canSeePayments },
    { key: 'documents', label: 'Documents', count: documents.length, show: true },
    { key: 'charges', label: 'Extra Charges', count: customerCharges.length, show: true },
  ]

  return (
    <div className="app-page">
      <button onClick={() => onNavigate('customers')} className="mb-4 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-800">
        <BackIcon /> Customers
      </button>

      {/* Identity */}
      <section className="premium-card mb-5 p-5">
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl text-lg font-extrabold text-white" style={{ backgroundColor: 'var(--kml-primary)' }}>
            {initialsOf(displayName)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900">{displayName}</h1>
              {customer.customerCode && <span className="rounded-md bg-navy-50 px-2 py-0.5 font-mono text-xs font-bold text-navy-700">{customer.customerCode}</span>}
              {customer.archivedAt && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-600" title={customer.archivedReason}>ARCHIVED</span>}
            </div>
            {customer.company && customer.name && customer.company !== customer.name && <p className="mt-0.5 text-sm text-slate-600">Contact: {customer.name}</p>}
            <div className="mt-3 grid gap-x-6 gap-y-1.5 text-sm text-slate-600 sm:grid-cols-2 lg:grid-cols-3">
              {customer.phone && <a href={`tel:${customer.phone}`} className="font-mono text-navy-700 hover:underline">{customer.phone}</a>}
              {customer.email && <a href={`mailto:${customer.email}`} className="truncate text-navy-700 hover:underline">{customer.email}</a>}
              {(customer.city?.trim() || customer.address?.trim()) && <span>{[customer.address, customer.city].map(part => part?.trim()).filter(Boolean).join(', ')}</span>}
              <span className="text-slate-400">Customer since {customer.createdAt.slice(0, 10)}</span>
              {lastActivity && <span className="text-slate-400">Last activity {lastActivity}</span>}
            </div>
            {canSeePayments && (
              <div className="mt-3 flex flex-wrap gap-2">
                {canRecordPayments && totalOutstanding.length > 0 && <button type="button" onClick={() => setPayOpen(true)} className="inline-flex min-h-10 items-center rounded-lg bg-cargo-500 px-3 text-xs font-semibold text-white hover:opacity-90" data-testid="pay-customer-balance">Pay full balance</button>}
                {canRecordPayments && summary.unpaidShipmentCount > 0 && <button type="button" onClick={() => setCombineOpen(true)} className="inline-flex min-h-10 items-center rounded-lg px-3 text-xs font-semibold text-white hover:opacity-90" style={{ backgroundColor: 'var(--kml-navy)' }} data-testid="combine-invoices">Combine invoices</button>}
                <button type="button" onClick={openStatement} disabled={loadingDoc === 'statement'} className="secondary-button min-h-10 text-xs">{loadingDoc === 'statement' ? 'Preparing…' : 'Statement (PDF)'}</button>
                <button type="button" onClick={openLedger} className="secondary-button min-h-10 text-xs">Consolidated statement</button>
                {balanceWhatsapp && <a href={balanceWhatsapp} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center rounded-lg border border-emerald-200 px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-50">Send balance on WhatsApp</a>}
              </div>
            )}
            {customer.notes && <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{customer.notes}</p>}
          </div>
        </div>
      </section>

      {canSeePayments && advances.length > 0 && (
        <section className="premium-card mb-5 p-4" data-testid="customer-advances">
          <h2 className="text-sm font-bold text-slate-900">Advance payments</h2>
          <ul className="mt-2 divide-y divide-slate-100">
            {advances.map(({ advance, left }) => {
              const usable = Math.min(left, summary.byCurrency[advance.currency]?.outstanding ?? 0)
              return (
                <li key={advance.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                  <span><strong className="text-emerald-700">{formatAmount(left, advance.currency)}</strong> <span className="font-mono text-xs text-slate-500">{advance.receiptNumber} · {advance.date}</span></span>
                  {canRecordPayments && usable > 0 && <button type="button" onClick={() => setAdvanceUse({ advance, amount: usable, requestId: crypto.randomUUID() })} className="secondary-button min-h-10 text-xs">Use advance</button>}
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <ConfirmDialog open={advanceUse !== null} title="Use advance" danger={false} busy={usingAdvance} confirmLabel="Use advance"
        message={advanceUse ? `${formatAmount(advanceUse.amount, advanceUse.advance.currency)} will pay the oldest unpaid invoices.` : ''}
        onConfirm={() => void confirmUseAdvance()} onCancel={() => setAdvanceUse(null)} />

      {/* Money and cargo at a glance */}
      <section className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Amount owed" tone={totalOutstanding.length ? 'danger' : 'good'}>
          {totalOutstanding.length
            ? totalOutstanding.map(currency => <div key={currency}>{formatAmount(summary.byCurrency[currency]!.outstanding, currency)}</div>)
            : <div>Nothing owed</div>}
          <Sub>{summary.unpaidShipmentCount} unpaid shipment{summary.unpaidShipmentCount === 1 ? '' : 's'}</Sub>
        </StatCard>
        <StatCard label="Total invoiced">
          {currencies.length ? currencies.map(currency => <div key={currency}>{formatAmount(summary.byCurrency[currency]!.invoiced, currency)}</div>) : <div>—</div>}
          <Sub>Includes billable extra charges</Sub>
        </StatCard>
        <StatCard label="Total paid" tone="good">
          {currencies.length ? currencies.map(currency => <div key={currency}>{formatAmount(summary.byCurrency[currency]!.paid, currency)}</div>) : <div>—</div>}
          {currencies.some(currency => (summary.byCurrency[currency]?.credit ?? 0) > 0) && (
            <Sub>Credit: {currencies.filter(currency => (summary.byCurrency[currency]?.credit ?? 0) > 0).map(currency => formatAmount(summary.byCurrency[currency]!.credit, currency)).join(' · ')}</Sub>
          )}
          {summary.lastPaymentAt && <Sub>Last payment {summary.lastPaymentAt}</Sub>}
        </StatCard>
        <StatCard label="Shipments">
          <div>{summary.shipmentCount - summary.voidedCount}</div>
          <Sub>{summary.activeCount} in progress · {summary.deliveredCount} delivered{summary.voidedCount ? ` · ${summary.voidedCount} voided` : ''}</Sub>
          <Sub>{summary.totalWeightKg.toLocaleString()} kg · {summary.totalVolumeCbm.toLocaleString()} cbm · {summary.totalPieces.toLocaleString()} pcs</Sub>
        </StatCard>
      </section>

      {/* Tabs */}
      <div ref={tabsRef} className="mb-3 flex gap-1 overflow-x-auto">
        {tabs.filter(t => t.show).map(t => (
          <button key={t.key} onClick={() => setTab(t.key)} className={`flex min-h-11 items-center gap-2 whitespace-nowrap rounded-xl px-3.5 text-sm font-semibold transition-colors ${tab === t.key ? 'text-white' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'}`} style={tab === t.key ? { backgroundColor: 'var(--kml-navy)' } : undefined}>
            {t.label}
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${tab === t.key ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'}`}>{t.count}</span>
          </button>
        ))}
      </div>

      <section className="data-surface">
        {tab === 'shipments' && (
          <ul className="divide-y divide-slate-100">
            {!summary.rows.length && <Empty>No shipments for this customer yet.</Empty>}
            {summary.rows.map(({ shipment, financial, currency, voided }) => (
              <li key={shipment.id}>
                <button onClick={() => onNavigate('shipment-detail', shipment.id)} className={`grid w-full gap-2 px-4 py-3.5 text-left hover:bg-slate-50 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-5 ${voided ? 'opacity-60' : ''}`}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-navy-700">{shipment.trackingNumber}</span>
                      <StatusBadge status={shipment.status} />
                      {voided && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">VOIDED</span>}
                      {shipment.isOnHold && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">ON HOLD</span>}
                    </div>
                    <div className="mt-1 truncate text-sm text-slate-700">{shipment.description}</div>
                    <div className="mt-0.5 text-xs text-slate-400">{shipment.createdAt.slice(0, 10)} · {shipment.shipmentType} · {shipment.origin} → {shipment.destinationCity} · {shipment.weightKg} kg · {shipment.volumeCbm} cbm · {shipment.pcs} pcs</div>
                  </div>
                  <div className="text-left text-xs sm:text-right">
                    <div className="text-slate-400">Invoice</div>
                    <div className="font-semibold tabular text-slate-800">{formatAmount(financial.totalDue, currency)}</div>
                  </div>
                  <div className="flex items-center gap-3 text-xs sm:block sm:text-right">
                    <div className={`font-semibold tabular ${financial.balance > 0.005 ? 'text-red-600' : 'text-emerald-600'}`}>{financial.balance > 0.005 ? `Owes ${formatAmount(financial.balance, currency)}` : 'Paid'}</div>
                    <div className="sm:mt-1"><PaymentBadge status={financial.paymentStatus} /></div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}

        {tab === 'combined' && canSeePayments && (
          <ul className="divide-y divide-slate-100" data-testid="combined-invoices">
            {!combinedInvoices.length && (
              <Empty>
                No combined invoices yet.
                {canRecordPayments && summary.unpaidShipmentCount > 0 && <span className="mt-1 block">Use “Combine invoices” to give the customer one invoice for everything they owe.</span>}
              </Empty>
            )}
            {combinedInvoices.map(invoice => {
              const owedNow = combinedOwed.get(invoice.id) ?? 0
              const active = invoice.status === 'ACTIVE'
              const row = combinedDocRow(invoice)
              return (
                <li key={invoice.id} className={`flex flex-wrap items-center gap-3 px-4 py-3.5 ${active ? '' : 'opacity-60'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-navy-700">{invoice.invoiceNumber}</span>
                      {!active && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-600" title={invoice.cancelReason}>{invoice.status}</span>}
                      {active && owedNow <= 0.005 && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">PAID</span>}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">{invoice.lines.map(line => line.trackingNumber).join(', ')}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      {invoice.issueDate}{invoice.dueDate ? ` · due ${invoice.dueDate}` : ''} · {invoice.lines.length} shipment{invoice.lines.length === 1 ? '' : 's'} · by {invoice.createdBy}
                      {invoice.status === 'CANCELLED' && invoice.cancelReason ? ` · ${invoice.cancelReason}` : ''}
                    </div>
                  </div>
                  <div className="text-right text-xs">
                    <div className="font-semibold tabular text-slate-800">{formatAmount(invoice.totalDue, invoice.currency)}</div>
                    {active && <div className={`tabular ${owedNow > 0.005 ? 'text-red-600' : 'text-emerald-600'}`}>{owedNow > 0.005 ? `Still owed ${formatAmount(owedNow, invoice.currency)}` : 'Fully paid'}</div>}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1">
                    <button onClick={() => openDoc(row)} disabled={loadingDoc === row.key} className="secondary-button min-h-11 px-3 text-xs">{loadingDoc === row.key ? 'Opening…' : 'View'}</button>
                    <button onClick={() => downloadDoc(row)} disabled={loadingDoc === `dl-${row.key}`} className="secondary-button min-h-11 px-2.5 text-xs" title="Download PDF" aria-label={`Download ${invoice.invoiceNumber}`}><DownloadIcon /></button>
                    <button onClick={() => { const shareable = shareableFor(row); if (shareable) setShareOne(shareable) }} className="secondary-button min-h-11 px-2.5 text-xs" title="Share by WhatsApp or email" aria-label={`Share ${invoice.invoiceNumber}`}><ShareIcon /></button>
                    {active && canRecordPayments && owedNow > 0.005 && <button onClick={() => setPayInvoice(invoice)} className="min-h-11 rounded-lg bg-cargo-500 px-3 text-xs font-semibold text-white hover:opacity-90">Pay</button>}
                    {active && canRecordPayments && <button onClick={() => { setCancelReason(''); setCancelInvoice(invoice) }} className="min-h-11 rounded-lg px-2.5 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-red-600">Cancel</button>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {tab === 'payments' && canSeePayments && (
          <ul className="divide-y divide-slate-100">
            {!customerPayments.length && <Empty>No payments recorded yet.</Empty>}
            {customerPayments.map(payment => (
              <PaymentRow key={payment.id} payment={payment} tracking={payment.shipmentId ? shipmentById.get(payment.shipmentId)?.trackingNumber : payment.shipmentTrackingSnapshot}
                onOpenShipment={payment.shipmentId ? () => onNavigate('shipment-detail', payment.shipmentId) : undefined}
                onOpenReceipt={payment.shipmentId || payment.kind === 'ADVANCE' ? () => openDoc({ key: `rct-${payment.id}`, kind: 'receipt', number: payment.receiptNumber, detail: '', date: payment.date, shipmentId: payment.shipmentId, paymentId: payment.id }) : undefined}
                loading={loadingDoc === `rct-${payment.id}`} />
            ))}
          </ul>
        )}

        {tab === 'documents' && (
          <div>
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
              <label className="mr-1 inline-flex min-h-10 cursor-pointer items-center gap-2 text-xs font-semibold text-slate-600">
                <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} disabled={!visibleDocuments.length} className="size-4 accent-[var(--kml-primary)]" aria-label="Select all shown documents" />
                Select all
              </label>
              <div className="flex flex-wrap gap-1">
                {DOC_FILTERS.filter(filter => filter.kind === 'all' || docCounts[filter.kind]).map(filter => (
                  <button key={filter.kind} type="button" onClick={() => setDocFilter(filter.kind)}
                    className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${docFilter === filter.kind ? 'text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                    style={docFilter === filter.kind ? { backgroundColor: 'var(--kml-navy)' } : undefined}>
                    {filter.label} <span className="opacity-70">{docCounts[filter.kind] ?? 0}</span>
                  </button>
                ))}
              </div>
            </div>

            {selected.size > 0 && (
              <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-navy-100 bg-navy-50 px-4 py-2.5" data-testid="bulk-document-bar">
                <span className="mr-auto text-sm font-semibold text-navy-800">{selected.size} selected</span>
                {bulkBusy && <span className="text-xs text-slate-500" role="status">{bulkBusy}</span>}
                <button type="button" onClick={() => void viewSelected()} disabled={!!bulkBusy} className="secondary-button min-h-10 px-3 text-xs disabled:opacity-50">View together</button>
                <button type="button" onClick={() => void downloadSelected()} disabled={!!bulkBusy} className="secondary-button min-h-10 px-3 text-xs disabled:opacity-50">Download (1 PDF)</button>
                <button type="button" onClick={sendSelected} disabled={!!bulkBusy} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"><ShareIcon /> WhatsApp / Email</button>
                {phoneCanShareFiles && (readyFiles
                  ? <button type="button" onClick={() => void sendReadyFiles()} className="inline-flex min-h-10 items-center rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800">Send {readyFiles.documents.length} PDF file{readyFiles.documents.length === 1 ? '' : 's'} now</button>
                  : <button type="button" onClick={() => void prepareSelectedFiles()} disabled={!!bulkBusy} className="inline-flex min-h-10 items-center rounded-lg border border-emerald-300 px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">Send PDF files</button>)}
                <button type="button" onClick={() => { setSelected(new Set()); setReadyFiles(null) }} disabled={!!bulkBusy} className="min-h-10 rounded-lg px-2 text-xs font-semibold text-slate-500 hover:text-slate-800">Clear</button>
              </div>
            )}

            <ul className="divide-y divide-slate-100">
              {!visibleDocuments.length && <Empty>No documents yet.</Empty>}
              {visibleDocuments.map(doc => (
                <li key={doc.key} className={`flex items-center gap-3 px-4 py-3 ${selected.has(doc.key) ? 'bg-navy-50/50' : ''}`}>
                  <input type="checkbox" checked={selected.has(doc.key)} onChange={() => toggleSelected(doc.key)} className="size-4 shrink-0 accent-[var(--kml-primary)]" aria-label={`Select ${DOC_LABELS[doc.kind]} ${doc.number}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-800">{doc.number}</span>
                      <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${DOC_COLORS[doc.kind]}`}>{DOC_LABELS[doc.kind]}</span>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">{doc.detail}</div>
                    <div className="mt-0.5 flex gap-3 text-[11px] text-slate-400"><span>{doc.date.slice(0, 10)}</span>{doc.amount && <span className="font-semibold tabular text-slate-700">{doc.amount}</span>}</div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button onClick={() => openDoc(doc)} disabled={loadingDoc === doc.key} className="secondary-button min-h-11 px-3 text-xs">{loadingDoc === doc.key ? 'Opening…' : 'View'}</button>
                    <button onClick={() => downloadDoc(doc)} disabled={loadingDoc === `dl-${doc.key}`} className="secondary-button min-h-11 px-2.5 text-xs" title="Download PDF" aria-label={`Download ${DOC_LABELS[doc.kind]} ${doc.number}`}><DownloadIcon /></button>
                    {sendable(doc.kind) && <button onClick={() => { const shareable = shareableFor(doc); if (shareable) setShareOne(shareable) }} className="secondary-button min-h-11 px-2.5 text-xs" title="Share by WhatsApp or email" aria-label={`Share ${DOC_LABELS[doc.kind]} ${doc.number}`}><ShareIcon /></button>}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'ledger' && canSeePayments && (
          <CustomerLedger customer={customer} entries={ledgerEntries} rows={summary.rows} settings={settings} canExport={can('reports.export')} onShowPdf={showPdf} onShare={setShareOne} />
        )}

        {tab === 'charges' && (
          <ul className="divide-y divide-slate-100">
            {!customerCharges.length && <Empty>No billable extra charges.</Empty>}
            {customerCharges.map(charge => (
              <li key={charge.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-800">{charge.customLabel || CARGO_EXTRA_CHARGE_LABELS[charge.chargeType]}</div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    {charge.chargeDate}
                    {' · '}
                    <button onClick={() => onNavigate('shipment-detail', charge.shipmentId)} className="font-mono text-navy-700 hover:underline">{shipmentById.get(charge.shipmentId)?.trackingNumber}</button>
                    {charge.note ? ` · ${charge.note}` : ''}
                  </div>
                </div>
                <div className="font-semibold tabular text-slate-800">{formatAmount(charge.amount, charge.currency)}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canRecordPayments && <CustomerPaymentModal open={payOpen} onClose={() => setPayOpen(false)} customer={customer} rows={summary.rows} onShowPdf={showPdf} />}
      {canRecordPayments && payInvoice && <CustomerPaymentModal key={payInvoice.id} open onClose={() => setPayInvoice(null)} customer={customer} rows={summary.rows} onShowPdf={showPdf} combinedInvoice={payInvoice} />}
      {canRecordPayments && <CombinedInvoiceModal open={combineOpen} onClose={() => setCombineOpen(false)} customer={customer} rows={summary.rows}
        onCreated={invoice => { setTab('combined'); void openDoc(combinedDocRow(invoice), invoice) }} />}
      {cancelInvoice && (
        <Modal open onClose={() => { if (!cancelling) setCancelInvoice(null) }} title={`Cancel ${cancelInvoice.invoiceNumber}`} width="max-w-md">
          <div className="space-y-3">
            <p className="text-sm text-slate-600">The combined invoice is marked cancelled. The shipment invoices and any payments stay exactly as they are.</p>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Reason</label>
              <input value={cancelReason} onChange={event => setCancelReason(event.target.value)} className="form-input" placeholder="e.g. Customer asked for separate invoices" aria-label="Reason for cancelling" />
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <button type="button" onClick={() => setCancelInvoice(null)} disabled={cancelling} className="secondary-button min-h-11 flex-1">Keep it</button>
              <button type="button" onClick={() => void confirmCancelInvoice()} disabled={cancelling || !cancelReason.trim()} className="min-h-11 flex-1 rounded-lg bg-red-600 text-sm font-semibold text-white disabled:opacity-50">{cancelling ? 'Cancelling…' : 'Cancel invoice'}</button>
            </div>
          </div>
        </Modal>
      )}
      {viewer && <PDFViewer url={viewer.url} title={viewer.title} onClose={closeViewer} onDownload={viewer.download} />}
      {shareOne && <ShareDocumentDialog open documents={[shareOne]} onClose={() => setShareOne(null)} />}
      {bulkShare && <BulkShareDialog open documents={bulkShare} customerName={customer.name || displayName} phone={customer.phone} email={customer.email} onClose={() => setBulkShare(null)} />}
    </div>
  )
}

function PaymentRow({ payment, tracking, onOpenShipment, onOpenReceipt, loading }: { payment: PaymentRecord; tracking?: string; onOpenShipment?: () => void; onOpenReceipt?: () => void; loading: boolean }) {
  const counted = isCountedPayment(payment)
  return (
    <li className={`flex flex-wrap items-center gap-3 px-4 py-3 ${counted ? '' : 'opacity-60'}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-semibold text-navy-700">{payment.receiptNumber}</span>
          {!counted && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">{payment.status}</span>}
        </div>
        <div className="mt-0.5 text-xs text-slate-400">
          {payment.date} · {payment.method} · {onOpenShipment
            ? <button onClick={onOpenShipment} className="font-mono text-navy-700 hover:underline">{tracking}</button>
            : <span className="font-mono" title={payment.kind === 'ADVANCE' ? undefined : 'Shipment deleted — financial record retained'}>{payment.kind === 'ADVANCE' ? 'Advance payment' : tracking || '—'}</span>}
        </div>
        {payment.note && <div className="mt-0.5 text-xs text-slate-500">{payment.note}</div>}
      </div>
      <div className="font-bold tabular text-emerald-700">{formatAmount(payment.amount, payment.currency)}{payment.receivedCurrency && payment.receivedCurrency !== payment.currency && <div className="text-right text-[11px] font-normal text-slate-400">{formatAmount(payment.receivedAmount ?? 0, payment.receivedCurrency)}</div>}</div>
      {onOpenReceipt && <button onClick={onOpenReceipt} disabled={loading} className="secondary-button min-h-11 px-3 text-xs">{loading ? 'Opening…' : 'Receipt'}</button>}
    </li>
  )
}

function StatCard({ label, tone, children }: { label: string; tone?: 'danger' | 'good'; children: React.ReactNode }) {
  const color = tone === 'danger' ? 'text-red-600' : tone === 'good' ? 'text-emerald-700' : 'text-slate-900'
  return (
    <div className="premium-card p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`mt-2 text-lg font-bold tabular ${color}`}>{children}</div>
    </div>
  )
}

function Sub({ children }: { children: React.ReactNode }) {
  return <div className="mt-1 text-xs font-normal text-slate-500">{children}</div>
}

function Empty({ children }: { children: React.ReactNode }) {
  return <li className="px-4 py-12 text-center text-sm text-slate-400">{children}</li>
}

function initialsOf(name: string) {
  return name.split(/\s+/).filter(Boolean).map(part => part[0]).join('').slice(0, 2).toUpperCase() || '?'
}

function DownloadIcon() {
  return <svg className="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
}

function BackIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
}
