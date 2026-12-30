import { lazy, Suspense, useEffect, useState } from 'react'
import BrandLogo from './components/BrandLogo'
import { Toaster } from 'react-hot-toast'
import { useAuthStore } from './store/useAuthStore'
import { useAppStore } from './store/useAppStore'
import { useRatesStore } from './store/useRatesStore'
import { useAccountingStore } from './store/useAccountingStore'
import { useShipmentDraftStore } from './store/useShipmentDraftStore'
import Login from './screens/Login'
import RequiredPasswordChange from './screens/RequiredPasswordChange'
import { useLocalStorage } from './lib/useLocalStorage'
import Avatar from './components/Avatar'
import MyProfileModal from './components/MyProfileModal'
import LanguageSwitch from './components/LanguageSwitch'
import { BRAND } from './config/brand.ts'
import { applyBrandTheme } from './lib/theme'
import { hasPermission, type PermissionCode } from './lib/permissions'
import type { ShipmentStatus } from './types'

// The documents drawer pulls in the PDF library, so it loads the first time it is opened.
const DocumentsDrawer = lazy(() => import('./components/DocumentsDrawer'))
const Dashboard = lazy(() => import('./screens/Dashboard'))
const Shipments = lazy(() => import('./screens/Shipments'))
const CreateShipment = lazy(() => import('./screens/CreateShipment'))
const ShipmentDetail = lazy(() => import('./screens/ShipmentDetail'))
const PublicTracking = lazy(() => import('./screens/PublicTracking'))
const SharedDocument = lazy(() => import('./screens/SharedDocument'))
const PackingList = lazy(() => import('./screens/PackingList'))
const ScanItem = lazy(() => import('./screens/ScanItem'))
const ItemDetails = lazy(() => import('./screens/ItemDetails'))
const Customers = lazy(() => import('./screens/Customers'))
const CustomerProfile = lazy(() => import('./screens/CustomerProfile'))
const Storage = lazy(() => import('./screens/Storage'))
const Payments = lazy(() => import('./screens/Payments'))
const Accounts = lazy(() => import('./screens/Accounts'))
const Expenses = lazy(() => import('./screens/Expenses'))
const Settings = lazy(() => import('./screens/Settings'))
const AgentConnections = lazy(() => import('./screens/AgentConnections'))
const AssistantAccess = lazy(() => import('./screens/AssistantAccess'))
const AttachPaymentPhoto = lazy(() => import('./screens/AttachPaymentPhoto'))
const AssistantConsent = lazy(() => import('./screens/AssistantConsent'))
const StaffRoles = lazy(() => import('./screens/StaffRoles'))
const FinancialReports = lazy(() => import('./screens/FinancialReports'))
const OperationsReports = lazy(() => import('./screens/OperationsReports'))
const CustomerReviews = lazy(() => import('./screens/CustomerReviews'))
const ActivityLog = lazy(() => import('./screens/ActivityLog'))

function FolderOpenIcon() {
  return <svg className="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 19a2 2 0 01-2-2V7a2 2 0 012-2h4l2 2h4a2 2 0 012 2v1M5 19h14a2 2 0 002-2v-5a2 2 0 00-2-2H9a2 2 0 00-2 2v5a2 2 0 01-2 2z" /></svg>
}

export type Screen =
  | 'dashboard'
  | 'shipments'
  | 'create-shipment'
  | 'shipment-detail'
  | 'public-tracking'
  | 'packing-list'
  | 'scan-item'
  | 'item-detail'
  | 'customers'
  | 'customer-detail'
  | 'storage'
  | 'payments'
  | 'accounts'
  | 'expenses'
  | 'reports'
  | 'operations-reports'
  | 'staff'
  | 'settings'
  | 'agents'
  | 'assistant'
  | 'activity'
  | 'reviews'

type NavItem = { id: string; label: string; icon: () => React.JSX.Element; screen: Screen; permission: PermissionCode; managersOnly?: boolean }
type NavGroup = { id: string; label: string; icon: () => React.JSX.Element; items: NavItem[] }

// One navigation catalogue for the sidebar, the phone drawer and the bottom bar.
// Areas are grouped like the Horse Cargo app: one group open at a time.
// This only organises screens; permissions are still checked per screen.
const NAV_HOME: NavItem = { id: 'dashboard', label: 'Dashboard', icon: GridIcon, screen: 'dashboard', permission: 'dashboard.view' }
const NAV_GROUPS: NavGroup[] = [
  { id: 'cargo', label: 'Cargo Operations', icon: BoxIcon, items: [
    { id: 'shipments', label: 'Shipments', icon: BoxIcon, screen: 'shipments', permission: 'shipments.view' },
    { id: 'packing-list', label: 'Packing Lists', icon: ListIcon, screen: 'packing-list', permission: 'packing.view' },
    { id: 'scan-item', label: 'Scan Item', icon: QrScanIcon, screen: 'scan-item', permission: 'packing.view' },
    { id: 'storage', label: 'Storage', icon: WarehouseIcon, screen: 'storage', permission: 'packing.view' },
    { id: 'operations-reports', label: 'Operations Reports', icon: ChartIcon, screen: 'operations-reports', permission: 'reports.view' },
  ] },
  { id: 'sales', label: 'Sales', icon: UsersIcon, items: [
    { id: 'customers', label: 'Customers', icon: UsersIcon, screen: 'customers', permission: 'customers.view' },
    { id: 'reviews', label: 'Customer Reviews', icon: StarIcon, screen: 'reviews', permission: 'dashboard.view' },
  ] },
  { id: 'finance', label: 'Finance', icon: WalletIcon, items: [
    { id: 'payments', label: 'Payments', icon: ReceiptIcon, screen: 'payments', permission: 'payments.view' },
    { id: 'accounts', label: 'Accounts (Dr / Cr)', icon: ListIcon, screen: 'accounts', permission: 'payments.view' },
    { id: 'expenses', label: 'Expenses', icon: WalletIcon, screen: 'expenses', permission: 'expenses.view' },
    { id: 'reports', label: 'Financial Reports', icon: ChartIcon, screen: 'reports', permission: 'reports.view' },
    { id: 'agents', label: 'Agents & Approvals', icon: ShieldIcon, screen: 'agents', permission: 'payments.view' },
  ] },
  { id: 'administration', label: 'Administration', icon: CogIcon, items: [
    { id: 'assistant', label: 'Work with AI', icon: ShieldIcon, screen: 'assistant', permission: 'dashboard.view', managersOnly: true },
    { id: 'staff', label: 'Staff Management', icon: ShieldIcon, screen: 'staff', permission: 'staff.view' },
    { id: 'settings', label: 'Company Settings', icon: CogIcon, screen: 'settings', permission: 'settings.view' },
    { id: 'activity', label: 'Activity Log', icon: ListIcon, screen: 'activity', permission: 'reports.view', managersOnly: true },
  ] },
]

/** Detail screens belong to the list they were opened from (sidebar highlight and phone Back button). */
const PARENT_SCREEN: Partial<Record<Screen, Screen>> = {
  'shipment-detail': 'shipments',
  'create-shipment': 'shipments',
  'customer-detail': 'customers',
  'item-detail': 'scan-item',
}

const SCREEN_PERMISSIONS: Partial<Record<Screen, PermissionCode>> = {
  dashboard: 'dashboard.view',
  shipments: 'shipments.view',
  'create-shipment': 'shipments.create',
  'shipment-detail': 'shipments.view',
  customers: 'customers.view',
  'customer-detail': 'customers.view',
  'packing-list': 'packing.view',
  'scan-item': 'packing.view',
  storage: 'packing.view',
  'item-detail': 'packing.view',
  payments: 'payments.view',
  accounts: 'payments.view',
  expenses: 'expenses.view',
  reports: 'reports.view',
  'operations-reports': 'reports.view',
  staff: 'staff.view',
  settings: 'settings.view',
  agents: 'payments.view',
  assistant: 'dashboard.view',
  activity: 'reports.view',
  reviews: 'dashboard.view',
}

const SCREEN_TITLES: Partial<Record<Screen, { title: string; eyebrow: string }>> = {
  dashboard: { title: 'Dashboard', eyebrow: 'Operations overview' },
  shipments: { title: 'Shipments', eyebrow: 'All cargo shipments' },
  'create-shipment': { title: 'Create Shipment', eyebrow: 'New cargo entry' },
  'shipment-detail': { title: 'Shipment Details', eyebrow: 'Cargo operations' },
  customers: { title: 'Customers', eyebrow: 'Customer directory' },
  'customer-detail': { title: 'Customer Profile', eyebrow: 'Customer account' },
  'packing-list': { title: 'Packing Lists', eyebrow: 'Dispatch preparation' },
  'scan-item': { title: 'Scan Item', eyebrow: 'QR operations' },
  storage: { title: 'Storage', eyebrow: 'Warehouse inventory' },
  'item-detail': { title: 'Item Details', eyebrow: 'Cargo item' },
  payments: { title: 'Payments', eyebrow: 'Payment records' },
  accounts: { title: 'Accounts (Dr / Cr)', eyebrow: 'Customer and company accounts' },
  expenses: { title: 'Expenses', eyebrow: 'Financial operations' },
  reports: { title: 'Financial Reports', eyebrow: 'Business performance' },
  'operations-reports': { title: 'Operations Reports', eyebrow: 'Cargo performance' },
  staff: { title: 'Staff Management', eyebrow: 'Team access' },
  settings: { title: 'Company Settings', eyebrow: 'Configuration' },
  agents: { title: 'Agents & Approvals', eyebrow: 'n8n connections' },
  assistant: { title: 'Work with AI', eyebrow: 'Entries by instruction' },
  activity: { title: 'Activity Log', eyebrow: 'Who did what' },
  reviews: { title: 'Customer Reviews', eyebrow: 'Website feedback' },
}

export default function App() {
  const { isAuthenticated, currentUser, logout, initialized, init } = useAuthStore()
  const { loadAll, dataLoaded } = useAppStore()
  const loadRates = useRatesStore(s => s.loadRates)
  const loadAccounting = useAccountingStore(s => s.loadAccounting)
  const [screen, setScreen] = useLocalStorage<Screen>(`${BRAND.storagePrefix}-screen`, 'dashboard')
  const [activeShipmentId, setActiveShipmentId] = useLocalStorage<string | undefined>(`${BRAND.storagePrefix}-ship-id`, undefined)
  const [activeDraftId, setActiveDraftId] = useLocalStorage<string | undefined>(`${BRAND.storagePrefix}-draft-id`, undefined)
  const [activeCustomerId, setActiveCustomerId] = useLocalStorage<string | undefined>(`${BRAND.storagePrefix}-customer-id`, undefined)
  const [activeItemCode, setActiveItemCode] = useLocalStorage<string | undefined>(`${BRAND.storagePrefix}-item-code`, undefined)
  const [sidebarCollapsed, setSidebarCollapsed] = useLocalStorage<boolean>(`${BRAND.storagePrefix}-sidebar`, false)
  const [docsOpen, setDocsOpen] = useState(false)
  const [docsEverOpened, setDocsEverOpened] = useState(false)
  useEffect(() => { if (docsOpen) setDocsEverOpened(true) }, [docsOpen])
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  // undefined = follow the current screen's group; null = all closed.
  const [openGroup, setOpenGroup] = useState<string | null | undefined>(undefined)
  const [profileOpen, setProfileOpen] = useState(false)
  const [topbarSearch, setTopbarSearch] = useState('')
  const [shipmentsSeed, setShipmentsSeed] = useState<{ query: string; status: ShipmentStatus | ''; nonce: number }>({ query: '', status: '', nonce: 0 })

  // Restore any existing Supabase session on first load.
  useEffect(() => { init() }, [])

  const brandSettings = useAppStore(s => s.settings)
  useEffect(() => {
    applyBrandTheme(brandSettings)
    document.title = `${brandSettings.companyName || BRAND.companyName} | Management System`
  }, [brandSettings])

  useEffect(() => {
    const itemCode = new URLSearchParams(window.location.search).get('item')
    if (itemCode) {
      setActiveItemCode(itemCode)
      setScreen('item-detail')
    }
  }, [])

  // Only load cargo data once signed in — RLS rejects anonymous reads
  // anyway, and this also means each login always sees the latest data.
  useEffect(() => {
    if (isAuthenticated && !currentUser?.mustChangePassword) {
      loadAll()
      loadRates().catch(error => console.error('[App] load rates failed:', error))
      loadAccounting().catch(error => console.error('[App] load accounting failed:', error))
      if (currentUser?.id) useShipmentDraftStore.getState().load(currentUser.id).catch(error => console.error('[App] load drafts failed:', error))
    }
  }, [isAuthenticated, currentUser?.mustChangePassword, currentUser?.id])

  // Keep data fresh when several staff work at once: reload in the background
  // when the app comes back to the screen (at most once a minute) and every
  // five minutes while it is open.
  useEffect(() => {
    if (!isAuthenticated || currentUser?.mustChangePassword) return
    let last = Date.now()
    let running = false
    const refresh = async (minAgeMs: number) => {
      if (running || document.visibilityState !== 'visible' || Date.now() - last < minAgeMs) return
      running = true
      try {
        await useAppStore.getState().loadAll({ silent: true })
        last = Date.now()
      } catch (error) {
        console.error('[App] background refresh failed:', error)
      } finally {
        running = false
      }
    }
    const onVisible = () => { void refresh(60_000) }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    const timer = window.setInterval(() => { void refresh(5 * 60_000) }, 60_000)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.clearInterval(timer)
    }
  }, [isAuthenticated, currentUser?.mustChangePassword])

  // Reopening the app on Create Shipment from before drafts existed: give the
  // form a draft id so its progress is saved too.
  useEffect(() => {
    if (screen === 'create-shipment' && !activeDraftId) setActiveDraftId(crypto.randomUUID())
  }, [screen, activeDraftId])

  // Upload any unsaved shipment draft before signing out, so it can be
  // resumed after the next sign-in (on this or another device).
  async function handleLogout() {
    const drafts = useShipmentDraftStore.getState()
    await Promise.race([drafts.sync().catch(() => {}), new Promise(resolve => setTimeout(resolve, 4000))])
    drafts.reset()
    await logout()
  }

  function navigate(s: Screen, id?: string) {
    if (s !== 'public-tracking' && new URLSearchParams(window.location.search).has('tracking')) {
      window.history.replaceState({}, '', window.location.pathname)
    }
    setScreen(s)
    setMobileNavOpen(false)
    setOpenGroup(undefined)
    if (s === 'shipment-detail' && id) setActiveShipmentId(id)
    if (s === 'item-detail' && id) setActiveItemCode(id)
    if (s === 'customer-detail' && id) setActiveCustomerId(id)
    // Resume the given draft, or start a new one.
    if (s === 'create-shipment') setActiveDraftId(id ?? crypto.randomUUID())
  }

  function goToShipments(opts?: { query?: string; status?: ShipmentStatus | '' }) {
    setShipmentsSeed(current => ({ query: opts?.query ?? '', status: opts?.status ?? '', nonce: current.nonce + 1 }))
    navigate('shipments')
  }

  if (!initialized) {
    return <AppLoading label="Preparing your secure workspace" dark />
  }

  const sharedDocumentToken = new URLSearchParams(window.location.search).get('document')
  if (sharedDocumentToken) return <><Suspense fallback={<PageLoader />}><SharedDocument token={sharedDocumentToken} /></Suspense><Toaster position="top-right" /></>

  const isPublic = (screen === 'public-tracking' && window.location.pathname !== '/oauth/consent') || new URLSearchParams(window.location.search).has('tracking')
  if (isPublic) return <><Suspense fallback={<PageLoader />}><PublicTracking shipmentId={activeShipmentId} onNavigate={navigate} /></Suspense><Toaster position="top-right" /></>

  if (!isAuthenticated) return <Login />

  if (currentUser?.mustChangePassword) return <RequiredPasswordChange />

  // ChatGPT and Claude send people here to allow the connection (Supabase Auth OAuth server).
  if (window.location.pathname === '/oauth/consent') return <><Suspense fallback={<PageLoader />}><AssistantConsent /></Suspense><Toaster position="top-right" /></>

  if (!dataLoaded) {
    return <AppLoading label="Loading cargo operations" />
  }

  // The link ChatGPT or Claude gives after a payment, for adding its picture.
  const attachTo = new URLSearchParams(window.location.search).get('attach')
  if (attachTo && hasPermission(currentUser?.role, 'payments.create', currentUser?.permissionsMode, currentUser?.permissions)) {
    return <><Suspense fallback={<PageLoader />}><AttachPaymentPhoto receipts={attachTo.toUpperCase().split(',').map(number => number.trim())} /></Suspense><Toaster position="top-right" /></>
  }

  const allowed = (item: NavItem) => (!item.managersOnly || currentUser?.role === 'Admin' || currentUser?.role === 'Manager') && hasPermission(
    currentUser?.role,
    item.permission,
    currentUser?.permissionsMode,
    currentUser?.permissions,
  )
  const homeVisible = allowed(NAV_HOME)
  const visibleGroups = NAV_GROUPS.map(group => ({ ...group, items: group.items.filter(allowed) })).filter(group => group.items.length > 0)
  const currentScreenPermission = SCREEN_PERMISSIONS[screen]
  const currentScreenAllowed = !currentScreenPermission || hasPermission(
    currentUser?.role,
    currentScreenPermission,
    currentUser?.permissionsMode,
    currentUser?.permissions,
  )
  const initials = currentUser ? currentUser.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : 'KM'
  const pageMeta = SCREEN_TITLES[screen] || SCREEN_TITLES.dashboard!
  const navScreen = PARENT_SCREEN[screen] ?? screen
  const activeGroup = visibleGroups.find(group => group.items.some(item => item.screen === navScreen))?.id ?? null
  const shownGroup = openGroup === undefined ? activeGroup : openGroup
  const parentScreen = PARENT_SCREEN[screen]
  const canScan = visibleGroups.some(group => group.items.some(item => item.id === 'scan-item'))
  const visibleItem = (id: string) => visibleGroups.flatMap(group => group.items).find(item => item.id === id)

  function openScreen(item: NavItem) {
    if (item.id === 'shipments') goToShipments()
    else navigate(item.screen)
  }

  // Phone bottom bar: Home · Shipments · Scan · Customers · More (only what the user may open).
  const bottomItems = [
    homeVisible ? { id: 'dashboard', label: 'Home', icon: GridIcon, onClick: () => navigate('dashboard'), active: navScreen === 'dashboard' } : null,
    visibleItem('shipments') ? { id: 'shipments', label: 'Shipments', icon: BoxIcon, onClick: () => goToShipments(), active: navScreen === 'shipments' } : null,
    canScan ? { id: 'scan-item', label: 'Scan', icon: QrScanIcon, onClick: () => navigate('scan-item'), active: navScreen === 'scan-item', raised: true } : null,
    visibleItem('customers') ? { id: 'customers', label: 'Customers', icon: UsersIcon, onClick: () => navigate('customers'), active: navScreen === 'customers' } : null,
  ].filter(Boolean) as { id: string; label: string; icon: () => React.JSX.Element; onClick: () => void; active: boolean; raised?: boolean }[]

  return (
    <div className="app-shell flex h-[100dvh] min-h-0 overflow-hidden">
      <Toaster position="top-right" toastOptions={{ duration: 3000 }} />

      {mobileNavOpen && <button aria-label="Close navigation backdrop" onClick={() => setMobileNavOpen(false)} className="fixed inset-0 z-30 bg-black/50 lg:hidden" />}

      {/* Sidebar */}
      <aside className={`app-sidebar fixed inset-y-0 left-0 z-40 flex w-[280px] flex-shrink-0 flex-col shadow-2xl transition-all duration-200 lg:relative lg:z-auto lg:translate-x-0 lg:shadow-none ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full'} ${sidebarCollapsed ? 'is-collapsed lg:w-[84px]' : 'lg:w-[248px]'}`}>
        <div className="sidebar-brand-row">
          <button onClick={() => setMobileNavOpen(false)} aria-label="Close navigation" className="sidebar-corner-button flex lg:hidden"><CloseIcon /></button>
          {sidebarCollapsed ? (
            <>
              <div className="flex justify-center lg:hidden"><SidebarBrand /></div>
              <button onClick={() => setSidebarCollapsed(false)} aria-label="Expand navigation" title="Expand navigation" className="sidebar-logo-button hidden lg:flex">
                <BrandLogo variant="mark" className="sidebar-logo h-11" priority />
              </button>
            </>
          ) : (
            <>
              <div className="flex justify-center"><SidebarBrand /></div>
              <button onClick={() => setSidebarCollapsed(true)} aria-label="Collapse navigation" title="Collapse navigation" className="sidebar-corner-button hidden lg:flex"><ChevronLeftIcon /></button>
            </>
          )}
        </div>

        {/* Navigation */}
        <nav className="grouped-menu flex-1 overflow-y-auto px-2.5 py-2" aria-label="Main navigation">
          {homeVisible && <NavLink item={NAV_HOME} active={navScreen === 'dashboard'} collapsed={sidebarCollapsed} onClick={() => navigate('dashboard')} />}
          {visibleGroups.map(group => {
            const GroupIcon = group.icon
            const open = shownGroup === group.id
            return (
              <div key={group.id} className="menu-group">
                <button
                  type="button"
                  onClick={() => setOpenGroup(open ? null : group.id)}
                  aria-expanded={open}
                  aria-controls={`menu-group-${group.id}`}
                  title={sidebarCollapsed ? group.label : undefined}
                  className={`menu-group-toggle ${activeGroup === group.id ? 'is-active-group' : ''}`}
                >
                  <GroupIcon />
                  <span className="menu-group-label">{group.label}</span>
                  <span className="menu-chevron" aria-hidden="true">›</span>
                </button>
                <div id={`menu-group-${group.id}`} className="menu-group-links" hidden={!open && !sidebarCollapsed}>
                  {group.items.map(item => <NavLink key={item.id} item={item} active={navScreen === item.screen} collapsed={sidebarCollapsed} onClick={() => openScreen(item)} />)}
                </div>
              </div>
            )
          })}
        </nav>

        {/* User footer */}
        <div className={`side-foot ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
          <div className="flex items-center gap-2.5">
            <button onClick={() => setProfileOpen(true)} aria-label="My Profile" title="My Profile" className="rounded-full">
              <Avatar path={currentUser?.avatarPath} initials={initials} sizeClass="size-8" />
            </button>
            <button onClick={() => setProfileOpen(true)} className="min-w-0 flex-1 text-left" title="My Profile">
              <div className="truncate text-[13px] font-semibold text-white" translate="no">{currentUser?.name}</div>
              <div className="side-foot-role truncate text-[11px]">{currentUser?.role}</div>
            </button>
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <LanguageSwitch tone="dark" />
            <button onClick={handleLogout} title="Sign out" aria-label="Sign out" className="side-foot-logout"><LogoutIcon /></button>
          </div>
        </div>
      </aside>

      {/* Main content */}
      <div className="app-main flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="mobile-topbar safe-area-top flex min-h-14 flex-shrink-0 items-center gap-2 px-2.5 lg:hidden">
          {parentScreen
            ? <button onClick={() => parentScreen === 'shipments' ? goToShipments() : navigate(parentScreen)} aria-label="Back" className="topbar-icon-button"><ArrowLeftIcon /></button>
            : <span className="mobile-brand"><BrandLogo variant="mark" className="h-7 w-7" priority /></span>}
          <div className="min-w-0 flex-1 truncate text-[15px] font-bold">{pageMeta.title}</div>
          <button onClick={() => goToShipments()} aria-label="Search shipments" className="topbar-icon-button"><SearchIcon /></button>
          <button onClick={() => setDocsOpen(true)} aria-label="Open documents" className="topbar-icon-button"><FolderOpenIcon /></button>
          <LanguageSwitch tone="dark" />
        </header>
        {/* Top header */}
        <header className="desktop-topbar hidden min-h-[60px] flex-shrink-0 items-center gap-3 px-6 lg:flex">
          <div className="min-w-0 flex-1 truncate text-base font-bold text-ink">{pageMeta.title}</div>
          <form className="relative w-full max-w-xs" onSubmit={event => { event.preventDefault(); goToShipments({ query: topbarSearch }) }}>
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"><SearchIcon /></span>
            <input value={topbarSearch} onChange={event => setTopbarSearch(event.target.value)} placeholder="Search tracking # or customer…" aria-label="Search tracking number or customer" className="topbar-search w-full rounded-lg py-2 pl-9 pr-3 text-sm placeholder:text-slate-400" />
          </form>
          {canScan && <button onClick={() => navigate('scan-item')} className="top-tool is-brand"><QrScanIcon /> Scan</button>}
          <button onClick={() => setDocsOpen(true)} className="top-tool"><FolderOpenIcon /> Documents</button>
          <button onClick={() => navigate('public-tracking')} className="top-tool"><ExternalIcon /> Public Portal</button>
        </header>

        {/* Page content */}
        <main className="app-content min-h-0 flex-1 overflow-auto overscroll-contain">
          <Suspense fallback={<PageLoader />}>
          {!currentScreenAllowed ? <RouteAccessDenied onDashboard={() => navigate('dashboard')} /> : <>{screen === 'dashboard' && <Dashboard onNavigate={navigate} onViewShipmentsByStatus={status => goToShipments({ status })} />}
          {screen === 'shipments' && <Shipments key={shipmentsSeed.nonce} onNavigate={navigate} initialQuery={shipmentsSeed.query} initialStatus={shipmentsSeed.status} />}
          {screen === 'create-shipment' && activeDraftId && <CreateShipment key={activeDraftId} draftId={activeDraftId} onNavigate={navigate} />}
          {screen === 'shipment-detail' && <ShipmentDetail shipmentId={activeShipmentId || ''} onNavigate={navigate} />}
          {screen === 'packing-list' && <PackingList onNavigate={navigate} />}
          {screen === 'scan-item' && <ScanItem onNavigate={navigate} />}
          {screen === 'item-detail' && <ItemDetails itemCode={activeItemCode || ''} onNavigate={navigate} />}
          {screen === 'customers' && <Customers onNavigate={navigate} />}
          {screen === 'customer-detail' && <CustomerProfile customerId={activeCustomerId || ''} onNavigate={navigate} />}
          {screen === 'storage' && <Storage onNavigate={navigate} />}
          {screen === 'payments' && <Payments onNavigate={navigate} />}
          {screen === 'accounts' && <Accounts onNavigate={navigate} />}
          {screen === 'expenses' && <Expenses onNavigate={navigate} />}
          {screen === 'settings' && <Settings onNavigate={navigate} />}
          {screen === 'agents' && <AgentConnections />}
          {screen === 'assistant' && <AssistantAccess />}
          {screen === 'staff' && <StaffRoles onNavigate={navigate} />}
          {screen === 'reports' && <FinancialReports />}
          {screen === 'operations-reports' && <OperationsReports />}
          {screen === 'activity' && <ActivityLog onNavigate={navigate} />}
          {screen === 'reviews' && <CustomerReviews />}</>}
          </Suspense>
        </main>
      </div>

      {/* Phone bottom bar */}
      <nav className="bottom-nav" aria-label="Quick navigation" style={{ '--bottom-items': bottomItems.length + 1 } as React.CSSProperties}>
        {bottomItems.map(item => {
          const Icon = item.icon
          return (
            <button key={item.id} type="button" onClick={item.onClick} aria-current={item.active ? 'page' : undefined} className={`${item.active ? 'is-active' : ''} ${item.raised ? 'is-raised' : ''}`}>
              {item.raised ? <span className="raised-icon"><Icon /></span> : <Icon />}
              <span>{item.label}</span>
            </button>
          )
        })}
        <button type="button" onClick={() => setMobileNavOpen(true)} aria-label="Open navigation" className={mobileNavOpen ? 'is-active' : ''}>
          <MenuIcon />
          <span aria-hidden="true">More</span>
        </button>
      </nav>

      {docsEverOpened && <Suspense fallback={null}><DocumentsDrawer open={docsOpen} onClose={() => setDocsOpen(false)} /></Suspense>}
      <MyProfileModal open={profileOpen} onClose={() => setProfileOpen(false)} />
    </div>
  )
}

function NavLink({ item, active, collapsed, onClick }: { item: NavItem; active: boolean; collapsed: boolean; onClick: () => void }) {
  const Icon = item.icon
  return (
    <button
      type="button"
      onClick={onClick}
      title={collapsed ? item.label : undefined}
      aria-current={active ? 'page' : undefined}
      className={`sidebar-nav-item ${active ? 'is-active' : ''}`}
    >
      <Icon />
      <span className="sidebar-nav-label">{item.label}</span>
    </button>
  )
}

function SidebarBrand() {
  return <span className="side-logo-tile"><BrandLogo className="side-logo-img" priority /></span>
}

function RouteAccessDenied({ onDashboard }: { onDashboard: () => void }) {
  return <div className="flex min-h-full items-center justify-center p-6"><div className="max-w-md rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center"><div className="text-3xl">🔒</div><h1 className="mt-3 font-bold text-slate-900">Access restricted</h1><p className="mt-2 text-sm text-slate-600">Your current role does not have permission to open this area.</p><button onClick={onDashboard} className="primary-button mt-5">Return to Dashboard</button></div></div>
}

function PageLoader() {
  return <div className="flex min-h-64 items-center justify-center p-6"><div className="loading-state"><span className="brand-spinner" /><span>Loading page</span></div></div>
}

function AppLoading({ label, dark = false }: { label: string; dark?: boolean }) {
  return <div className={`app-loading-screen ${dark ? 'is-dark' : ''}`}><div className="app-loading-mark"><BrandLogo className="h-16" priority /></div><div className="loading-state"><span className="brand-spinner" /><span>{label}</span></div></div>
}

// Icons
function GridIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1" strokeWidth="2" /><rect x="14" y="3" width="7" height="7" rx="1" strokeWidth="2" fill="currentColor" /><rect x="3" y="14" width="7" height="7" rx="1" strokeWidth="2" /><rect x="14" y="14" width="7" height="7" rx="1" strokeWidth="2" /></svg>
}
function BoxIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
}
function UsersIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" /></svg>
}
function ListIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
}
function QrScanIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7V5a1 1 0 011-1h2m10 0h2a1 1 0 011 1v2M4 17v2a1 1 0 001 1h2m10 0h2a1 1 0 001-1v-2M8 8h3v3H8V8zm5 0h3v3h-3V8zm-5 5h3v3H8v-3zm5 0h1m2 0h1v3h-3v-1" /></svg>
}
function WarehouseIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 21V10l9-6 9 6v11M3 21h18M9 21v-6a3 3 0 016 0v6" /></svg>
}
function ReceiptIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
}
function WalletIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>
}
function ChartIcon({ className }: { className?: string } = {}) {
  return <svg className={className || 'size-4'} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg>
}
function StarIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.48 3.5a.56.56 0 011.04 0l2.13 5.11 5.52.44c.5.04.7.66.32.99l-4.2 3.6 1.28 5.38a.56.56 0 01-.84.61L12 16.77l-4.73 2.86a.56.56 0 01-.84-.61l1.28-5.38-4.2-3.6a.56.56 0 01.32-.99l5.52-.44 2.13-5.11z" /></svg>
}
function ShieldIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
}
function CogIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
}
function ChevronLeftIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
}
function ExternalIcon() {
  return <svg className="size-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
}
function LogoutIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
}
function MenuIcon() {
  return <svg className="size-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
}
function CloseIcon() {
  return <svg className="size-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
}

function SearchIcon() {
  return <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
}
function ArrowLeftIcon() {
  return <svg className="size-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 12H5m6-7-7 7 7 7" /></svg>
}
