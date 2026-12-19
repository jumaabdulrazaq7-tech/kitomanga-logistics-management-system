import { setLanguage, useLanguage, type Language } from '../i18n'

const OPTIONS: { value: Language; short: string; label: string }[] = [
  { value: 'sw', short: 'SW', label: 'Kiswahili' },
  { value: 'en', short: 'EN', label: 'English' },
]

/** Kiswahili / English toggle. Its own text is never translated. */
export default function LanguageSwitch({ tone = 'light', className = '' }: { tone?: 'light' | 'dark'; className?: string }) {
  const language = useLanguage()
  const frame = tone === 'dark' ? 'border-white/15 bg-white/5' : 'border-slate-200 bg-white'
  return (
    <div translate="no" role="group" aria-label="Lugha / Language" className={`inline-flex shrink-0 items-center rounded-lg border p-0.5 text-xs font-semibold ${frame} ${className}`}>
      {OPTIONS.map(option => {
        const active = language === option.value
        const look = active
          ? 'bg-navy-700 text-white shadow-sm'
          : tone === 'dark' ? 'text-navy-200 hover:text-white' : 'text-slate-500 hover:text-slate-800'
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => setLanguage(option.value)}
            aria-pressed={active}
            title={option.label}
            className={`min-h-8 min-w-9 rounded-md px-2 transition-colors ${look}`}
          >
            {option.short}
          </button>
        )
      })}
    </div>
  )
}
