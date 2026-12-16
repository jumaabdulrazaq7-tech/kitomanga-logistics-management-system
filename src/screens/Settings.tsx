import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import type { Screen } from '../App'
import { useAppStore } from '../store/useAppStore'
import { canUser, useAuthStore } from '../store/useAuthStore'
import { useRatesStore } from '../store/useRatesStore'
import type { CompanyBranch, CompanySettings, ExchangeRateSource, ItemStickerSize, ShipmentType, ShippingLabelSize } from '../types'
import { DEFAULT_SETTINGS, paymentMethodOptions } from '../types'
import { hasPermission } from '../lib/permissions'
import { normalizeDocumentPrefix, previewDatedNumber, previewRunningNumber } from '../lib/autoNumber'
import { companyLogoUrl } from '../lib/companyBranding'
import PageHeader from '../components/PageHeader'
import { canPrintDirect, feedPaper, getDirectPrinter, getLabelAlignment, listPrinters, printTestLabel, realignFeedMm, setDirectPrinter, setLabelAlignment, type LabelAlignment } from '../lib/directPrint'

type SettingsTab = 'company' | 'branding' | 'documents' | 'shipping' | 'exchange' | 'printing'

interface Props { onNavigate: (screen: Screen) => void }

export default function Settings({ onNavigate }: Props) {
  const { settings, updateSettings } = useAppStore()
  const { shippingRates, exchangeRates, saveShippingRate, saveExchangeRate } = useRatesStore()
  const { currentUser, users, loadUsers } = useAuthStore()
  const [tab, setTab] = useState<SettingsTab>('company')
  const [form, setForm] = useState({ ...settings })
  const today = new Date().toISOString().slice(0, 10)
  const [shippingForm, setShippingForm] = useState({ air: '', sea: '', effectiveFrom: today })
  const [fxForm, setFxForm] = useState({ rateDate: today, usdToTzs: '', usdToAed: '', source: 'MANUAL' as ExchangeRateSource, notes: '' })
  const [saving, setSaving] = useState(false)

  useEffect(() => { loadUsers() }, [loadUsers])
  useEffect(() => { setForm({ ...settings }) }, [settings])
  const canEdit = hasPermission(currentUser?.role, 'settings.edit', currentUser?.permissionsMode, currentUser?.permissions)
  const text = (key: TextSettingKey) => ({ value: String(form[key] ?? ''), onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm(current => ({ ...current, [key]: event.target.value })), disabled: !canEdit || saving })

  if (!canUser(currentUser, 'settings')) {
    return <div className="min-h-full flex items-center justify-center bg-slate-50 p-12"><div className="text-center"><div className="text-4xl mb-3">🔒</div><h2 className="font-semibold text-slate-800">Access Restricted</h2><p className="text-sm text-slate-500">You do not have permission to open Company Settings.</p></div></div>
  }

  const activeRate = (method: ShipmentType) => shippingRates.find(rate => rate.shippingMethod === method && rate.isActive)
  const displayUser = (id?: string) => users.find(user => user.id === id)?.name || (id === currentUser?.id ? currentUser?.name : id?.slice(0, 8)) || '—'

  async function saveCompany() {
    if (!canEdit) { toast.error('Only an administrator can change company settings.'); return }
    const prefixKeys = ['trackingPrefix', 'invoicePrefix', 'receiptPrefix', 'packingListPrefix', 'grnPrefix', 'customerPrefix'] as const
    const cleaned: CompanySettings = { ...form }
    for (const key of prefixKeys) {
      cleaned[key] = normalizeDocumentPrefix(form[key]) || DEFAULT_SETTINGS[key]
    }
    for (const key of ['primaryColor', 'secondaryColor', 'accentColor'] as const) {
      if (!/^#[0-9a-f]{6}$/i.test(cleaned[key])) { toast.error('Brand colours must be 6-digit hex values such as #023A99.'); return }
    }
    if (!cleaned.companyName.trim()) { toast.error('Company name is required.'); return }
    if (!(cleaned.labelWidthMm >= 30 && cleaned.labelWidthMm <= 120 && cleaned.labelHeightMm >= 20 && cleaned.labelHeightMm <= 160 && cleaned.labelGapMm >= 0 && cleaned.labelGapMm <= 10)) {
      toast.error('Label roll size must be 30-120mm wide, 20-160mm high, with a 0-10mm gap.'); return
    }
    cleaned.paymentMethods = cleaned.paymentMethods.map(method => method.trim()).filter(Boolean)
    cleaned.branches = cleaned.branches.filter(branch => branch.name.trim())
    setSaving(true)
    try { await updateSettings(cleaned); setForm(cleaned); toast.success('Company settings saved.') }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Settings could not be saved.') }
    finally { setSaving(false) }
  }

  async function saveCargoRate(method: ShipmentType) {
    const value = method === 'Air Cargo' ? shippingForm.air : shippingForm.sea
    if (Number(value) <= 0) { toast.error('Enter a positive USD rate.'); return }
    setSaving(true)
    try { await saveShippingRate(method, value, shippingForm.effectiveFrom); toast.success(`${method} rate saved with history.`) }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Shipping rate could not be saved.') }
    finally { setSaving(false) }
  }

  async function saveFx() {
    if (!currentUser || Number(fxForm.usdToTzs) <= 0 || Number(fxForm.usdToAed) <= 0) { toast.error('Enter positive USD/TZS and USD/AED rates.'); return }
    setSaving(true)
    try { await saveExchangeRate({ ...fxForm, userId: currentUser.id }); toast.success(`Exchange rates for ${fxForm.rateDate} saved.`) }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Exchange rates could not be saved.') }
    finally { setSaving(false) }
  }

  return (
    <div className="app-page">
      <div className="max-w-5xl mx-auto">
        <PageHeader title="Settings" description="Company, rates and cargo printing defaults" action={<button onClick={() => onNavigate('dashboard')} className="secondary-button">Back to Dashboard</button>} />
        <div className="flex gap-2 mb-5 overflow-x-auto">
          {([['company','Company'],['branding','Branding'],['documents','Documents & Numbering'],['shipping','Shipping Rates'],['exchange','Exchange Rates'],['printing','Printing']] as const).map(([id, label]) => <button key={id} onClick={() => setTab(id)} className={`min-h-11 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold ${tab === id ? 'bg-navy-900 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}>{label}</button>)}
        </div>

        {tab === 'company' && (
          <div className="space-y-4">
            <SettingsCard title="Company Identity"><div className="grid md:grid-cols-2 gap-3"><Field label="Company Name"><input value={form.companyName} onChange={event => setForm(current => ({ ...current, companyName: event.target.value }))} className="form-input" /></Field><Field label="Business Type"><input value={form.businessType} onChange={event => setForm(current => ({ ...current, businessType: event.target.value }))} className="form-input" /></Field><Field label="Phone"><input type="tel" value={form.phone} onChange={event => setForm(current => ({ ...current, phone: event.target.value }))} className="form-input" /></Field><Field label="Email"><input type="email" value={form.email} onChange={event => setForm(current => ({ ...current, email: event.target.value }))} className="form-input" /></Field><Field label="Website"><input value={form.website} onChange={event => setForm(current => ({ ...current, website: event.target.value }))} className="form-input" /></Field><Field label="Office Address"><input value={form.address} onChange={event => setForm(current => ({ ...current, address: event.target.value }))} className="form-input" /></Field></div></SettingsCard>
            <SettingsCard title="Routes & Financial Defaults"><div className="grid md:grid-cols-2 gap-3"><Field label="Default Origin"><input value={form.defaultOrigin} onChange={event => setForm(current => ({ ...current, defaultOrigin: event.target.value }))} className="form-input" /></Field><Field label="Destination Country"><input value={form.defaultDestinationCountry} onChange={event => setForm(current => ({ ...current, defaultDestinationCountry: event.target.value }))} className="form-input" /></Field><Field label="Default Currency"><select value={form.defaultCurrency} onChange={event => setForm(current => ({ ...current, defaultCurrency: event.target.value as typeof form.defaultCurrency }))} className="form-input"><option>USD</option><option>TZS</option><option>AED</option></select></Field><Field label="Exchange Rate Policy"><select value={form.exchangeRatePolicy} onChange={event => setForm(current => ({ ...current, exchangeRatePolicy: event.target.value as typeof form.exchangeRatePolicy }))} className="form-input"><option value="REQUIRE_TODAY">Require today's exact rate</option><option value="LATEST_APPROVED">Use latest approved rate</option></select></Field><Field label="Tax ID"><input value={form.taxId} onChange={event => setForm(current => ({ ...current, taxId: event.target.value }))} className="form-input" /></Field><Field label="Bank Name"><input value={form.bankName} onChange={event => setForm(current => ({ ...current, bankName: event.target.value }))} className="form-input" /></Field><Field label="Bank Account"><input value={form.bankAccount} onChange={event => setForm(current => ({ ...current, bankAccount: event.target.value }))} className="form-input" /></Field><Field label="Account Name"><input value={form.bankAccountName} onChange={event => setForm(current => ({ ...current, bankAccountName: event.target.value }))} className="form-input" /></Field><Field label="Bank SWIFT"><input value={form.bankSwift} onChange={event => setForm(current => ({ ...current, bankSwift: event.target.value }))} className="form-input" /></Field></div></SettingsCard>
            <SettingsCard title="Contact & Registration">
              <p className="mb-3 text-xs text-slate-500">Enter only verified company details. Blank fields are left off printed documents.</p>
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Short Name (sidebar, labels)"><input {...text('shortName')} className="form-input" /></Field>
                <Field label="WhatsApp"><input {...text('whatsapp')} className="form-input" /></Field>
                <Field label="Tax ID (TIN)"><input {...text('taxId')} className="form-input" /></Field>
                <Field label="Registration Number"><input {...text('registrationNumber')} className="form-input" /></Field>
              </div>
            </SettingsCard>
            <SettingsCard title="Offices">
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Dubai Office Address" className="md:col-span-3"><input {...text('dubaiAddress')} className="form-input" /></Field>
                <Field label="Dubai Phone"><input {...text('dubaiPhone')} className="form-input" /></Field>
                <Field label="Dubai Email"><input {...text('dubaiEmail')} type="email" className="form-input" /></Field>
                <span className="hidden md:block" />
                <Field label="Tanzania Office Address" className="md:col-span-3"><input {...text('tanzaniaAddress')} className="form-input" /></Field>
                <Field label="Tanzania Phone"><input {...text('tanzaniaPhone')} className="form-input" /></Field>
                <Field label="Tanzania Email"><input {...text('tanzaniaEmail')} type="email" className="form-input" /></Field>
              </div>
            </SettingsCard>
            <SettingsCard title="Branches">
              <BranchesEditor branches={form.branches} disabled={!canEdit || saving} onChange={branches => setForm(current => ({ ...current, branches }))} />
            </SettingsCard>
            <SettingsCard title="Notification Preferences">
              <p className="mb-3 text-xs text-slate-500">Saved for when an SMS, WhatsApp or email provider is connected. No customer messages are sent by this system yet.</p>
              <div className="space-y-2">
                <Toggle label="Notify customers when shipment status changes" checked={form.notifyCustomerOnStatusChange} disabled={!canEdit || saving} onChange={checked => setForm(current => ({ ...current, notifyCustomerOnStatusChange: checked }))} />
                <Toggle label="Notify customers when a payment is recorded" checked={form.notifyCustomerOnPayment} disabled={!canEdit || saving} onChange={checked => setForm(current => ({ ...current, notifyCustomerOnPayment: checked }))} />
              </div>
            </SettingsCard>
            <SettingsCard title="Terms & Conditions"><textarea value={form.termsAndConditions} onChange={event => setForm(current => ({ ...current, termsAndConditions: event.target.value }))} rows={4} className="form-input resize-none" /></SettingsCard>
            <SaveBar canEdit={canEdit} saving={saving} onSave={saveCompany} label="Save Company Settings" />
          </div>
        )}

        {tab === 'branding' && (
          <div className="space-y-4">
            <SettingsCard title="Logo">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                <div className="flex h-28 w-48 items-center justify-center rounded-xl border border-slate-200 bg-white p-3"><img src={companyLogoUrl(form.logoPath)} alt="Current logo" className="max-h-full max-w-full object-contain" /></div>
                <div className="space-y-2 text-sm">
                  <input type="file" accept="image/png,image/jpeg,image/webp" disabled={!canEdit || saving} onChange={event => { const file = event.target.files?.[0]; if (file) void readLogo(file, logoPath => setForm(current => ({ ...current, logoPath }))); event.target.value = '' }} className="block text-sm" />
                  <p className="text-xs text-slate-500">PNG, JPG or WEBP up to 300 KB. Used on the sidebar, login page, invoices, receipts, labels and packing lists.</p>
                  {form.logoPath && <button type="button" disabled={!canEdit || saving} onClick={() => setForm(current => ({ ...current, logoPath: '' }))} className="secondary-button">Use bundled KITOMANGA logo</button>}
                </div>
              </div>
            </SettingsCard>
            <SettingsCard title="Brand Colours">
              <div className="grid gap-3 md:grid-cols-3">
                {([['primaryColor', 'Primary (blue)'], ['secondaryColor', 'Secondary accent (red)'], ['accentColor', 'Dark navy']] as const).map(([key, label]) => <Field key={key} label={label}><div className="flex gap-2"><input type="color" value={/^#[0-9a-f]{6}$/i.test(form[key]) ? form[key] : DEFAULT_SETTINGS[key]} disabled={!canEdit || saving} onChange={event => setForm(current => ({ ...current, [key]: event.target.value.toUpperCase() }))} className="h-11 w-14 rounded-lg border border-slate-200" aria-label={`${label} picker`} /><input {...text(key)} className="form-input font-mono" /></div></Field>)}
              </div>
              <p className="mt-3 text-xs text-slate-500">Defaults come from the official logo (#023A99 blue, #D90714 red) and the website theme colour (#022B6F). Keep enough contrast with white text.</p>
              <button type="button" disabled={!canEdit || saving} onClick={() => setForm(current => ({ ...current, primaryColor: DEFAULT_SETTINGS.primaryColor, secondaryColor: DEFAULT_SETTINGS.secondaryColor, accentColor: DEFAULT_SETTINGS.accentColor }))} className="secondary-button mt-3">Reset to KITOMANGA colours</button>
            </SettingsCard>
            <SaveBar canEdit={canEdit} saving={saving} onSave={saveCompany} label="Save Branding" />
          </div>
        )}

        {tab === 'documents' && (
          <div className="space-y-4">
            <SettingsCard title="Document Number Prefixes">
              <p className="mb-3 text-xs text-slate-500">Numbers are allocated by the database, so they stay unique when several staff save at once. Changing a prefix only affects new documents.</p>
              <div className="grid gap-3 md:grid-cols-2">
                {([['trackingPrefix', 'Shipment / tracking', true], ['invoicePrefix', 'Invoice', true], ['receiptPrefix', 'Receipt', true], ['packingListPrefix', 'Packing list', true], ['grnPrefix', 'Goods Received Note (reserved)', true], ['customerPrefix', 'Customer', false]] as const).map(([key, label, dated]) => <Field key={key} label={label}><input {...text(key)} className="form-input font-mono uppercase" /><span className="mt-1 block font-mono text-[11px] text-slate-500">e.g. {dated ? previewDatedNumber(form[key] || DEFAULT_SETTINGS[key]) : previewRunningNumber(form[key] || DEFAULT_SETTINGS[key])}</span></Field>)}
                <Field label="Time zone for the date in numbers"><input {...text('documentNumberTimezone')} placeholder="Asia/Dubai" className="form-input" /></Field>
                <Field label="Shared document links work for (hours)"><input type="number" min={1} max={720} value={form.documentShareExpiryHours} disabled={!canEdit || saving} onChange={event => setForm(current => ({ ...current, documentShareExpiryHours: Number(event.target.value) || 72 }))} className="form-input" /><span className="mt-1 block text-[11px] text-slate-500">Email and WhatsApp document links stop working after this time (1 hour to 30 days). Default 72.</span></Field>
              </div>
            </SettingsCard>
            <SettingsCard title="Payment Methods & Bank Details">
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Payment methods (one per line)" className="md:col-span-2"><textarea value={form.paymentMethods.join('\n')} disabled={!canEdit || saving} onChange={event => setForm(current => ({ ...current, paymentMethods: event.target.value.split('\n') }))} rows={4} className="form-input resize-none" /><span className="mt-1 block text-[11px] text-slate-500">Shown when recording payments: {paymentMethodOptions(form).join(', ')}</span></Field>
                <Field label="Bank Name"><input {...text('bankName')} className="form-input" /></Field>
                <Field label="Account Name"><input {...text('bankAccountName')} className="form-input" /></Field>
                <Field label="Account Number"><input {...text('bankAccount')} className="form-input" /></Field>
                <Field label="SWIFT"><input {...text('bankSwift')} className="form-input" /></Field>
                <Field label="IBAN"><input {...text('iban')} className="form-input" /></Field>
                <Field label="Payment Instructions" className="md:col-span-2"><textarea {...text('paymentInstructions')} rows={2} className="form-input resize-none" /></Field>
              </div>
            </SettingsCard>
            <SettingsCard title="Document Footers">
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Invoice Footer"><textarea {...text('invoiceFooter')} rows={2} className="form-input resize-none" /></Field>
                <Field label="Receipt Footer"><textarea {...text('receiptFooter')} rows={2} className="form-input resize-none" /></Field>
                <Field label="Quote Footer"><textarea {...text('quoteFooter')} rows={2} className="form-input resize-none" /></Field>
                <Field label="Packing List Footer"><textarea {...text('packingListFooter')} rows={2} className="form-input resize-none" /></Field>
              </div>
            </SettingsCard>
            <SaveBar canEdit={canEdit} saving={saving} onSave={saveCompany} label="Save Document Settings" />
          </div>
        )}

        {tab === 'shipping' && (
          <div className="space-y-5">
            <div className="grid md:grid-cols-2 gap-4">
              {(['Air Cargo','Sea Cargo'] as ShipmentType[]).map(method => {
                const current = activeRate(method)
                const unit = method === 'Air Cargo' ? 'KG' : 'CBM'
                return <SettingsCard key={method} title={method.toUpperCase()}><div className="rounded-xl bg-slate-50 p-4 mb-4"><div className="text-xs text-slate-500">Current Rate</div><div className="text-xl font-bold text-slate-800">{current ? `USD ${current.rate} / ${unit}` : 'Not configured'}</div>{current && <div className="text-xs text-slate-500 mt-2">Effective {current.effectiveFrom} · Updated by {displayUser(current.updatedBy)}</div>}</div><Field label={`New USD Rate / ${unit}`}><input type="number" min="0" step="0.000001" value={method === 'Air Cargo' ? shippingForm.air : shippingForm.sea} onChange={event => setShippingForm(value => ({ ...value, [method === 'Air Cargo' ? 'air' : 'sea']: event.target.value }))} className="form-input" /></Field><Field label="Effective From"><input type="date" value={shippingForm.effectiveFrom} onChange={event => setShippingForm(value => ({ ...value, effectiveFrom: event.target.value }))} className="form-input" /></Field><button disabled={saving} onClick={() => saveCargoRate(method)} className="primary-button mt-3">Save {method} Rate</button></SettingsCard>
              })}
            </div>
            <SettingsCard title="Shipping Rate History"><HistoryTable headers={['Effective','Method','Rate','Unit','Status','Updated By']} rows={shippingRates.map(rate => [rate.effectiveFrom, rate.shippingMethod, `USD ${rate.rate}`, rate.pricingUnit, rate.isActive ? 'Active' : 'Inactive', displayUser(rate.updatedBy)])} /></SettingsCard>
          </div>
        )}

        {tab === 'exchange' && (
          <div className="space-y-5">
            <SettingsCard title="Today's Exchange Rates"><div className="grid md:grid-cols-2 gap-3"><Field label="Rate Date"><input type="date" value={fxForm.rateDate} onChange={event => setFxForm(current => ({ ...current, rateDate: event.target.value }))} className="form-input" /></Field><Field label="Source"><select value={fxForm.source} onChange={event => setFxForm(current => ({ ...current, source: event.target.value as ExchangeRateSource }))} className="form-input"><option>MANUAL</option><option>OVERRIDE</option><option>API</option></select></Field><Field label="1 USD = TZS"><input type="number" min="0" step="0.000001" value={fxForm.usdToTzs} onChange={event => setFxForm(current => ({ ...current, usdToTzs: event.target.value }))} className="form-input" /></Field><Field label="1 USD = AED"><input type="number" min="0" step="0.000001" value={fxForm.usdToAed} onChange={event => setFxForm(current => ({ ...current, usdToAed: event.target.value }))} className="form-input" /></Field><Field className="md:col-span-2" label="Source / Notes"><input value={fxForm.notes} onChange={event => setFxForm(current => ({ ...current, notes: event.target.value }))} className="form-input" /></Field></div><button disabled={saving} onClick={saveFx} className="primary-button mt-4">Save Today's Rates</button></SettingsCard>
            <SettingsCard title="Daily Exchange Rate History"><HistoryTable headers={['Date','USD/TZS','USD/AED','Source','Updated By','Updated']} rows={exchangeRates.map(rate => [rate.rateDate, String(rate.usdToTzs), String(rate.usdToAed), rate.source, displayUser(rate.updatedBy), new Date(rate.updatedAt).toLocaleString()])} /></SettingsCard>
          </div>
        )}

        {tab === 'printing' && (
          <div className="space-y-4">
            <SettingsCard title="Item QR Sticker Printing">
              <div className="max-w-md">
                <Field label="Default Item Sticker Size">
                  <select value={form.defaultItemStickerSize} onChange={event => setForm(current => ({ ...current, defaultItemStickerSize: event.target.value as ItemStickerSize }))} className="form-input">
                    <option value="50x30">50mm x 30mm</option>
                    <option value="60x40">60mm x 40mm</option>
                    <option value="100x50">100mm x 50mm</option>
                    <option value="roll">Label roll ({form.labelWidthMm}mm x {form.labelHeightMm}mm)</option>
                  </select>
                </Field>
                <p className="mt-2 text-xs text-slate-500">Used by Print Sticker and Print All Item Stickers. Labels print in black and white with minimal margins.</p>
                <div className="mt-4">
                  <Field label="Shipping Label Size">
                    <select value={form.shippingLabelSize} onChange={event => setForm(current => ({ ...current, shippingLabelSize: event.target.value as ShippingLabelSize }))} className="form-input">
                      <option value="152x101">152mm x 101mm (4 x 6 in)</option>
                      <option value="roll">Label roll ({form.labelWidthMm}mm x {form.labelHeightMm}mm)</option>
                    </select>
                  </Field>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-3">
                  <Field label="Label width (mm)"><input type="number" min={30} max={120} step={0.5} value={form.labelWidthMm} onChange={event => setForm(current => ({ ...current, labelWidthMm: Number(event.target.value) }))} className="form-input" /></Field>
                  <Field label="Label height (mm)"><input type="number" min={20} max={160} step={0.5} value={form.labelHeightMm} onChange={event => setForm(current => ({ ...current, labelHeightMm: Number(event.target.value) }))} className="form-input" /></Field>
                  <Field label="Gap between labels (mm)"><input type="number" min={0} max={10} step={0.5} value={form.labelGapMm} onChange={event => setForm(current => ({ ...current, labelGapMm: Number(event.target.value) }))} className="form-input" /></Field>
                </div>
                <p className="mt-2 text-xs text-slate-500">Measure one label on the roll with a ruler. Receipt-style thermal printers cannot see the gap, so each printed page is label height plus gap. In the print dialog choose Actual size (100%), not Fit to page.</p>
                <div className="mt-4"><SaveBar canEdit={canEdit} saving={saving} onSave={saveCompany} label="Save Printing Settings" /></div>
              </div>
            </SettingsCard>
            <DirectPrintCard settings={form} />
          </div>
        )}
      </div>
    </div>
  )
}

type TextSettingKey = { [K in keyof CompanySettings]: CompanySettings[K] extends string ? K : never }[keyof CompanySettings]

const LOGO_MAX_BYTES = 300 * 1024

function readLogo(file: File, onLoaded: (dataUrl: string) => void) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { toast.error('Use a PNG, JPG or WEBP logo.'); return }
  if (file.size > LOGO_MAX_BYTES) { toast.error('Logo must be 300 KB or smaller.'); return }
  const reader = new FileReader()
  reader.onload = () => { if (typeof reader.result === 'string') onLoaded(reader.result) }
  reader.onerror = () => toast.error('The logo could not be read.')
  reader.readAsDataURL(file)
}

function DirectPrintCard({ settings }: { settings: CompanySettings }) {
  const available = canPrintDirect()
  const [printers, setPrinters] = useState<string[]>([])
  const [printer, setPrinter] = useState(() => getDirectPrinter() ?? '')
  const [busy, setBusy] = useState(false)
  const [alignment, setAlignment] = useState<LabelAlignment>(() => getLabelAlignment())
  const [startedLow, setStartedLow] = useState(0)

  function updateAlignment(next: LabelAlignment) {
    setAlignment(next)
    setLabelAlignment(next)
  }

  async function feed(mm: number) {
    if (!printer) { toast.error('Choose the label printer first.'); return }
    setBusy(true)
    try { await feedPaper(printer, mm) }
    catch (error) { toast.error(`Feed failed: ${error instanceof Error ? error.message : String(error)}`) }
    finally { setBusy(false) }
  }

  async function refresh() {
    try { setPrinters(await listPrinters()) }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)) }
  }
  useEffect(() => { if (available) void refresh() }, [available])

  function choose(name: string) {
    setPrinter(name)
    setDirectPrinter(name || null)
    toast.success(name ? `Labels will print straight to ${name} on this computer.` : 'Labels will use the print dialog on this computer.')
  }

  async function test() {
    if (!printer) { toast.error('Choose the label printer first.'); return }
    setBusy(true)
    try { await printTestLabel(printer, settings, alignment); toast.success('Test label sent.') }
    catch (error) { toast.error(`Test print failed: ${error instanceof Error ? error.message : String(error)}`) }
    finally { setBusy(false) }
  }

  return (
    <SettingsCard title="Direct Label Printing (this computer)">
      {!available ? (
        <p className="text-sm text-slate-500">Available in the KITOMANGA Windows app (version 1.0.2 or newer). Labels then print straight to the thermal printer at the label roll size above, without the print dialog. In a web browser, labels use the print dialog.</p>
      ) : (
        <div className="max-w-xl space-y-3">
          <Field label="Label printer">
            <div className="flex gap-2">
              <select value={printer} onChange={event => choose(event.target.value)} className="form-input">
                <option value="">Off - use the print dialog</option>
                {printer && !printers.includes(printer) && <option value={printer}>{printer} (not found)</option>}
                {printers.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              <button type="button" onClick={() => void refresh()} className="secondary-button whitespace-nowrap">Refresh</button>
            </div>
          </Field>
          <div className="rounded-lg border border-slate-200 p-3 space-y-3">
            <p className="text-sm font-semibold text-slate-700">Line labels up with the paper</p>
            <ol className="list-decimal pl-5 text-xs text-slate-600 space-y-1">
              <li>Print a test label (below).</li>
              <li>If it does not start at the top of a label, measure how many mm below the top it started, enter it here and press <strong>Re-align</strong>. The paper moves on to the top of the next label once; every print after that ends exactly one label further on.</li>
              <li>Peel printed labels off the backing instead of tearing the roll: tearing pulls the paper and the labels go out of line again (then re-align).</li>
              <li>If prints creep up or down over several labels, change the gap above by 0.5mm and save.</li>
            </ol>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Print started this many mm low">
                <input type="number" min={0} max={settings.labelHeightMm + settings.labelGapMm} step={0.5} value={startedLow} onChange={event => setStartedLow(Math.max(0, Number(event.target.value) || 0))} className="form-input w-32" />
              </Field>
              <button type="button" disabled={!printer || busy || startedLow <= 0} onClick={() => void feed(realignFeedMm(startedLow, settings))} className="secondary-button disabled:opacity-50">Re-align</button>
              <button type="button" disabled={!printer || busy} onClick={() => void feed(1)} className="secondary-button disabled:opacity-50">Feed 1mm</button>
              <button type="button" disabled={!printer || busy} onClick={() => void feed(settings.labelHeightMm + settings.labelGapMm)} className="secondary-button disabled:opacity-50">Feed 1 label</button>
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={alignment.gapSensor} onChange={event => updateAlignment({ ...alignment, gapSensor: event.target.checked })} className="mt-0.5" />
              <span>Use the printer's label-gap sensor (the printer finds the next label by itself, so labels stay in line even after tearing). Not every printer supports it: try it with two test labels and switch it off if the paper does not stop at the next label.</span>
            </label>
          </div>
          <button type="button" disabled={!printer || busy} onClick={() => void test()} className="primary-button disabled:opacity-50">{busy ? 'Printing...' : 'Print test label'}</button>
          <p className="text-xs text-slate-500">Saved on this computer only. Item stickers and shipping labels then print at {settings.labelWidthMm} x {settings.labelHeightMm}mm with a {settings.labelGapMm}mm gap. If labels creep up or down over several prints, adjust the gap above by 0.5mm and save.</p>
        </div>
      )}
    </SettingsCard>
  )
}

function SaveBar({ canEdit, saving, onSave, label }: { canEdit: boolean; saving: boolean; onSave: () => void; label: string }) {
  if (!canEdit) return <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">You can view these settings. Only an administrator can change them.</p>
  return <button disabled={saving} onClick={onSave} className="primary-button">{saving ? 'Saving…' : label}</button>
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return <label className="flex min-h-11 items-center gap-3 text-sm text-slate-700"><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} className="size-4 accent-[var(--kml-primary)]" />{label}</label>
}

function BranchesEditor({ branches, disabled, onChange }: { branches: CompanyBranch[]; disabled: boolean; onChange: (branches: CompanyBranch[]) => void }) {
  const update = (index: number, patch: Partial<CompanyBranch>) => onChange(branches.map((branch, i) => i === index ? { ...branch, ...patch } : branch))
  return <div className="space-y-3">
    {branches.length === 0 && <p className="text-sm text-slate-500">No branches added yet.</p>}
    {branches.map((branch, index) => <div key={index} className="grid gap-2 rounded-xl border border-slate-200 p-3 md:grid-cols-[1fr_1.5fr_1fr_1fr_auto]">
      <input aria-label="Branch name" placeholder="Branch name" value={branch.name} disabled={disabled} onChange={event => update(index, { name: event.target.value })} className="form-input" />
      <input aria-label="Branch address" placeholder="Address" value={branch.address} disabled={disabled} onChange={event => update(index, { address: event.target.value })} className="form-input" />
      <input aria-label="Branch phone" placeholder="Phone" value={branch.phone} disabled={disabled} onChange={event => update(index, { phone: event.target.value })} className="form-input" />
      <input aria-label="Branch email" placeholder="Email" type="email" value={branch.email} disabled={disabled} onChange={event => update(index, { email: event.target.value })} className="form-input" />
      <button type="button" disabled={disabled} onClick={() => onChange(branches.filter((_, i) => i !== index))} className="min-h-11 rounded-lg border border-red-200 px-3 text-sm font-semibold text-red-600">Remove</button>
    </div>)}
    <button type="button" disabled={disabled} onClick={() => onChange([...branches, { name: '', address: '', phone: '', email: '' }])} className="secondary-button">Add branch</button>
  </div>
}

function SettingsCard({ title, children }: { title: string; children: React.ReactNode }) { return <section className="section-surface"><h2 className="border-b bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-700 sm:px-5">{title}</h2><div className="p-4 sm:p-5">{children}</div></section> }
function Field({ label, className = '', children }: { label: string; className?: string; children: React.ReactNode }) { return <label className={`block ${className}`}><span className="form-label">{label}</span>{children}</label> }
function HistoryTable({ headers, rows }: { headers: string[]; rows: string[][] }) { return <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{headers.map(header => <th key={header} className="text-left px-3 py-2 text-xs text-slate-500 border-b">{header}</th>)}</tr></thead><tbody>{rows.length ? rows.map((row, index) => <tr key={`${row[0]}-${index}`} className="border-b last:border-0">{row.map((value, column) => <td key={`${column}-${value}`} className="px-3 py-2 whitespace-nowrap">{value}</td>)}</tr>) : <tr><td colSpan={headers.length} className="text-center py-8 text-slate-400">No rate history yet.</td></tr>}</tbody></table></div> }
