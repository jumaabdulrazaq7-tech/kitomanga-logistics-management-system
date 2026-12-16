import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../lib/supabase'
import { useAuthStore } from '../store/useAuthStore'
import { getBusinessTimeZone } from '../lib/businessDate'

export const DELIVERY_PROOF_BUCKET = 'delivery-proofs'
const MAX_BYTES = 5 * 1024 * 1024
const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

interface Confirmation {
  recipient_name: string
  recipient_phone: string | null
  delivered_at: string
  notes: string | null
  proof_storage_path: string | null
}

/**
 * Who collected a delivered shipment, and a photo as proof (signed delivery
 * note, the collector's ID, or the cargo being handed over).
 */
export default function DeliveryConfirmationCard({ shipmentId }: { shipmentId: string }) {
  const isAdmin = useAuthStore(state => state.currentUser?.role === 'Admin')
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  async function load() {
    const { data, error } = await supabase.from('shipment_delivery_confirmations')
      .select('recipient_name, recipient_phone, delivered_at, notes, proof_storage_path')
      .eq('shipment_id', shipmentId)
      .maybeSingle()
    if (error) console.error('[DeliveryConfirmationCard] load failed:', error.message)
    setConfirmation((data as Confirmation | null) ?? null)
    setLoaded(true)
  }

  useEffect(() => { void load() }, [shipmentId])

  useEffect(() => {
    let cancelled = false
    setPhotoUrl(null)
    const path = confirmation?.proof_storage_path
    if (!path) return
    supabase.storage.from(DELIVERY_PROOF_BUCKET).createSignedUrl(path, 3600).then(({ data }) => {
      if (!cancelled) setPhotoUrl(data?.signedUrl ?? null)
    })
    return () => { cancelled = true }
  }, [confirmation?.proof_storage_path])

  async function upload(file: File) {
    const extension = EXTENSIONS[file.type]
    if (!extension) { toast.error('Use a JPG, PNG or WEBP photo.'); return }
    if (file.size > MAX_BYTES) { toast.error('The photo must be 5 MB or smaller.'); return }
    setUploading(true)
    try {
      const path = `${shipmentId}/${Date.now()}.${extension}`
      const { error: uploadError } = await supabase.storage.from(DELIVERY_PROOF_BUCKET).upload(path, file, { contentType: file.type, upsert: false })
      if (uploadError) throw new Error(uploadError.message)
      const { error } = await supabase.rpc('attach_delivery_proof', { p_shipment_id: shipmentId, p_path: path })
      if (error) throw new Error(error.message)
      toast.success('Delivery photo saved.')
      await load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The photo could not be saved.')
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  if (!loaded) return null
  if (!confirmation) {
    return <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">No delivery confirmation was recorded for this shipment.</div>
  }
  const deliveredAt = new Date(confirmation.delivered_at)
  const when = Number.isNaN(deliveredAt.getTime()) ? confirmation.delivered_at : new Intl.DateTimeFormat('en-GB', {
    timeZone: getBusinessTimeZone(), year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(deliveredAt)
  const canUpload = !confirmation.proof_storage_path || isAdmin

  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
      <div className="text-xs font-bold uppercase tracking-wide text-emerald-800">Delivery Confirmation</div>
      <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
        <div><dt className="text-xs text-emerald-700">Collected by</dt><dd className="font-semibold text-slate-800">{confirmation.recipient_name}</dd></div>
        <div><dt className="text-xs text-emerald-700">Phone</dt><dd className="text-slate-800">{confirmation.recipient_phone ? <a href={`tel:${confirmation.recipient_phone}`} className="hover:underline">{confirmation.recipient_phone}</a> : '—'}</dd></div>
        <div><dt className="text-xs text-emerald-700">When</dt><dd className="text-slate-800">{when}</dd></div>
      </dl>
      {confirmation.notes && <p className="mt-2 text-sm text-slate-700">{confirmation.notes}</p>}
      {photoUrl && (
        <a href={photoUrl} target="_blank" rel="noreferrer" className="mt-3 block w-fit">
          <img src={photoUrl} alt="Proof of delivery" className="max-h-48 rounded-lg border border-emerald-200 object-contain" />
        </a>
      )}
      {canUpload && (
        <div className="mt-3">
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="hidden"
            onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file) }} />
          <button type="button" disabled={uploading} onClick={() => fileInput.current?.click()} className="secondary-button min-h-10 text-xs">
            {uploading ? 'Saving photo…' : confirmation.proof_storage_path ? 'Replace delivery photo' : 'Add delivery photo'}
          </button>
          <p className="mt-1 text-xs text-emerald-700">A photo of the signed delivery note, the collector's ID or the cargo being handed over.</p>
        </div>
      )}
    </div>
  )
}
