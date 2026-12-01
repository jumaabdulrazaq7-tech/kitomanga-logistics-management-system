import { useAppStore } from '../store/useAppStore'
import { companyLogoUrl } from '../lib/companyBranding'
import kitomangaMark from '../imports/kitomanga-mark.png'

interface BrandLogoProps {
  className?: string
  priority?: boolean
  /** "mark" shows the emblem only (collapsed sidebar). A custom logo from settings always wins. */
  variant?: 'full' | 'mark'
}

export default function BrandLogo({ className = '', priority = false, variant = 'full' }: BrandLogoProps) {
  const logoPath = useAppStore(s => s.settings.logoPath)
  const companyName = useAppStore(s => s.settings.companyName)
  const src = variant === 'mark' && !logoPath?.trim() ? kitomangaMark : companyLogoUrl(logoPath)
  return (
    <img
      src={src}
      alt={companyName || 'Company logo'}
      className={`brand-logo ${className}`}
      decoding="async"
      loading={priority ? 'eager' : 'lazy'}
    />
  )
}
