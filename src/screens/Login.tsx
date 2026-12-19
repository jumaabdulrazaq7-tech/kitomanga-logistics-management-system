import { useState } from 'react'
import toast from 'react-hot-toast'
import { useAuthStore } from '../store/useAuthStore'
import BrandLogo from '../components/BrandLogo'
import { BRAND } from '../config/brand'
import LanguageSwitch from '../components/LanguageSwitch'

export default function Login() {
  const login = useAuthStore(state => state.login)
  const requestPasswordReset = useAuthStore(state => state.requestPasswordReset)
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [rememberMe, setRememberMe] = useState(true)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [resetLoading, setResetLoading] = useState(false)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!identifier.trim() || !password) {
      setError('Please enter your email/username and password.')
      return
    }
    setLoading(true)
    setError('')
    const result = await login(identifier, password)
    setLoading(false)
    if (!result.success) setError(result.error || 'Invalid email/username or password.')
  }

  async function handleForgotPassword() {
    if (!identifier.trim()) {
      setError('Enter your email or username first, then choose Forgot Password.')
      return
    }
    setResetLoading(true)
    setError('')
    try {
      await requestPasswordReset(identifier)
      toast.success('If the account is active, password reset instructions have been sent.')
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Password reset could not be requested.')
    } finally {
      setResetLoading(false)
    }
  }

  return (
    <main className="hc-login">
      <LoginScene />
      <div className="hc-login-lang"><LanguageSwitch tone="dark" /></div>
      <div className="hc-login-center">
        <div className="hc-login-logo"><BrandLogo priority /></div>
        <p className="hc-login-tagline">Reliable cargo solutions between Dubai and Tanzania</p>
        <section className="hc-login-card login-form-heading" aria-label={`${BRAND.companyName} staff sign in`}>
          <h2>Welcome Back</h2>
          <p>Sign in to continue to your {BRAND.shortName} workspace.</p>

        <form onSubmit={handleSubmit} className="login-form">
          {error && (
            <div role="alert" className="login-alert">
              <AlertIcon />
              <span>{error}</span>
            </div>
          )}

          <div className="login-field">
            <label htmlFor="login-identifier">Email or Username</label>
            <div className="login-input-wrap">
              <UserIcon />
              <input
                id="login-identifier"
                value={identifier}
                onChange={event => setIdentifier(event.target.value)}
                placeholder="Enter your email or username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                disabled={loading}
              />
            </div>
          </div>

          <div className="login-field">
            <label htmlFor="login-password">Password</label>
            <div className="login-input-wrap">
              <LockIcon />
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={event => setPassword(event.target.value)}
                placeholder="Enter your password"
                autoComplete="current-password"
                disabled={loading}
              />
              <button
                type="button"
                onClick={() => setShowPassword(value => !value)}
                className="login-password-toggle"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
          </div>

          <div className="login-options">
            <label className="remember-control">
              <input type="checkbox" checked={rememberMe} onChange={event => setRememberMe(event.target.checked)} />
              <span>Remember me</span>
            </label>
            <button type="button" onClick={handleForgotPassword} disabled={resetLoading || loading} className="forgot-link">
              {resetLoading ? 'Sending...' : 'Forgot password?'}
            </button>
          </div>

          <button type="submit" disabled={loading} className="login-submit">
            {loading && <span className="button-spinner" aria-hidden="true" />}
            {loading ? 'Signing In...' : 'Sign In'}
            {!loading && <ArrowRightIcon />}
          </button>

          <p className="login-admin-note"><ShieldIcon /> Staff accounts are created and managed by your system administrator.</p>
        </form>
        </section>
        <div className="hc-login-lanes" aria-label="Services">
          <span translate="no">DXB → DAR</span>
          <span>Air Freight</span>
          <span>Sea Freight</span>
          <span>Warehousing</span>
        </div>
        <p className="hc-login-copyright">© {new Date().getFullYear()} {BRAND.companyName}. Secure internal workspace.</p>
      </div>
    </main>
  )
}

// Decorative background: flight routes Dubai ⇄ Dar es Salaam with planes, clouds, and a ship at sea.
const PLANE = 'M24 0c0-1.8-2.6-3-5.5-3L-15-2.6-21.5-9h-3.2L-20.6 0l-4.1 9h3.2L-15 2.6 18.5 3C21.4 3 24 1.8 24 0Z M7-2.8-5.5-20h-5l6.3 17.2ZM7 2.8-5.5 20h-5l6.3-17.2Z'

function LoginScene() {
  return (
    <div className="hc-login-scene" aria-hidden="true">
      <div className="cloud c1" /><div className="cloud c2" /><div className="cloud c3" />
      <svg className="routes" viewBox="0 0 1200 380" preserveAspectRatio="xMidYMin meet">
        <path id="kml-route-out" d="M120 318 Q600 -258 1080 318" fill="none" stroke="rgba(255,255,255,.28)" strokeWidth="2" strokeDasharray="2 10" strokeLinecap="round" />
        <path id="kml-route-back" d="M1080 318 Q600 -170 120 318" fill="none" stroke="rgba(255,255,255,.14)" strokeWidth="2" strokeDasharray="2 10" strokeLinecap="round" />
        <path className="route-draw" d="M120 318 Q600 -258 1080 318" fill="none" stroke="rgba(255,255,255,.55)" strokeWidth="2.5" strokeLinecap="round" pathLength={100} />
        <Hub x={120} label="DUBAI" begin="0s" />
        <Hub x={1080} label="DAR ES SALAAM" begin="1.2s" />
        <g className="plane" fill="#fff" opacity="0">
          <path d={PLANE} />
          <animateMotion dur="9s" repeatCount="indefinite" rotate="auto"><mpath href="#kml-route-out" /></animateMotion>
          <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.07;.93;1" dur="9s" repeatCount="indefinite" />
        </g>
        <g className="plane" fill="#fff" opacity="0" transform="scale(.7)">
          <path d={PLANE} />
          <animateMotion dur="14s" begin="4s" repeatCount="indefinite" rotate="auto"><mpath href="#kml-route-back" /></animateMotion>
          <animate attributeName="opacity" values="0;.5;.5;0" keyTimes="0;.07;.93;1" dur="14s" begin="4s" repeatCount="indefinite" />
        </g>
      </svg>
      <div className="sea">
        <div className="ship">
          <svg viewBox="0 0 130 56" width="130" height="56"><g fill="#fff">
            <rect x="10" y="10" width="16" height="22" rx="1.5" opacity=".95" /><rect x="14" y="4" width="4" height="7" opacity=".8" />
            <rect x="30" y="20" width="18" height="12" opacity=".75" /><rect x="50" y="20" width="18" height="12" opacity=".9" /><rect x="70" y="20" width="18" height="12" opacity=".7" /><rect x="90" y="20" width="16" height="12" opacity=".85" />
            <rect x="40" y="9" width="18" height="10" opacity=".85" /><rect x="60" y="9" width="18" height="10" opacity=".65" /><rect x="80" y="9" width="16" height="10" opacity=".8" />
            <path d="M0 33h128l-12 17H9Z" />
          </g></svg>
        </div>
        <svg className="wave w1" viewBox="0 0 1440 80" preserveAspectRatio="none"><path d="M0 40c120-26 240-26 360 0s240 26 360 0 240-26 360 0 240 26 360 0v40H0Z" /></svg>
        <svg className="wave w2" viewBox="0 0 1440 80" preserveAspectRatio="none"><path d="M0 46c120 22 240 22 360 0s240-22 360 0 240 22 360 0 240-22 360 0v34H0Z" /></svg>
      </div>
    </div>
  )
}

function Hub({ x, label, begin }: { x: number; label: string; begin: string }) {
  return (
    <g>
      <circle cx={x} cy="318" r="6" fill="#fff" />
      <circle cx={x} cy="318" r="6" fill="none" stroke="#fff" strokeWidth="2">
        <animate attributeName="r" values="6;22" dur="2.4s" begin={begin} repeatCount="indefinite" />
        <animate attributeName="opacity" values=".8;0" dur="2.4s" begin={begin} repeatCount="indefinite" />
      </circle>
      <text x={x} y="358" textAnchor="middle">{label}</text>
    </g>
  )
}

function AlertIcon() {
  return <svg className="size-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
}

const UserIcon = () => <svg aria-hidden="true" className="login-field-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.5 20.1a7.5 7.5 0 0115 0" /></svg>
const LockIcon = () => <svg aria-hidden="true" className="login-field-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M7.5 10.5V7.875a4.5 4.5 0 119 0V10.5m-10.5 0h12a1.5 1.5 0 011.5 1.5v7.5H4.5V12A1.5 1.5 0 016 10.5z" /></svg>
const EyeIcon = () => <svg aria-hidden="true" className="size-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" /><circle cx="12" cy="12" r="2.5" /></svg>
const EyeOffIcon = () => <svg aria-hidden="true" className="size-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 3l18 18M10.6 6.2A9.8 9.8 0 0112 6c6 0 9.5 6 9.5 6a17.5 17.5 0 01-2.2 2.9M6.1 6.1C3.7 8 2.5 12 2.5 12s3.5 6 9.5 6c1.5 0 2.8-.4 4-1M9.8 9.8a3.1 3.1 0 004.4 4.4" /></svg>
const ArrowRightIcon = () => <svg aria-hidden="true" className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14m-5-5 5 5-5 5" /></svg>
const ShieldIcon = () => <svg aria-hidden="true" className="size-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 3l7 3v5c0 4.6-2.9 8.1-7 10-4.1-1.9-7-5.4-7-10V6l7-3z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9.5 12l1.6 1.6 3.7-4" /></svg>
