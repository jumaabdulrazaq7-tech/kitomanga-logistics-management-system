import kitomangaLogo from '../imports/kitomanga-logo.png'

/** Logo configured in Company Settings, falling back to the bundled KITOMANGA logo. */
export function companyLogoUrl(logoPath?: string): string {
  return logoPath?.trim() || kitomangaLogo
}
