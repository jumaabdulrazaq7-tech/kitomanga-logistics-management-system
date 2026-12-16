import { supabase } from './supabase'
import { BRAND } from '../config/brand'
import { shareLinkUrl } from './documentShareText'
import type { ShareChannel, ShareDocumentType } from './documentShareText'

export const SHARED_DOCUMENTS_BUCKET = 'shared-documents'

/** A document that can be shared. `build` makes the PDF when it is needed. */
export interface ShareableDocument {
  key: string
  type: ShareDocumentType
  number: string
  title: string
  fileName: string
  shipmentId?: string
  paymentId?: string
  packingListId?: string
  customerId?: string
  trackingNumber?: string
  recipientName?: string
  recipientEmail?: string
  recipientPhone?: string
  build: () => Promise<Blob>
}

export interface CreatedShare {
  id: string
  token: string
  expiresAt: string
  url: string
}

/** The public address of this app (the native app shells use the web address). */
export function publicAppOrigin(): string {
  const { protocol, hostname, port, origin } = window.location
  const nativeShell = hostname === 'localhost' && !port // Capacitor serves the app from https://localhost or capacitor://localhost
  return (protocol === 'https:' || protocol === 'http:') && !nativeShell ? origin : BRAND.appUrl
}

/** Turns a blob: URL from the PDF builders into the PDF bytes. */
export async function blobFromObjectUrl(url: string): Promise<Blob> {
  const response = await fetch(url)
  const blob = await response.blob()
  return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })
}

/**
 * Uploads the PDF under a random name in the private bucket and records the
 * share. Returns the secure link; the token in it is shown only this once.
 */
export async function createDocumentShare(document: ShareableDocument, channel: ShareChannel, recipient: string | null, expiresInHours: number): Promise<CreatedShare> {
  const pdf = await document.build()
  if (!pdf.size) throw new Error('The document could not be generated.')
  const path = `${crypto.randomUUID()}.pdf`
  const { error: uploadError } = await supabase.storage.from(SHARED_DOCUMENTS_BUCKET)
    .upload(path, pdf, { contentType: 'application/pdf', upsert: false })
  if (uploadError) throw new Error(`The document could not be uploaded: ${uploadError.message}`)
  const { data, error } = await supabase.rpc('create_document_share', {
    p_document_type: document.type,
    p_document_number: document.number,
    p_file_name: document.fileName,
    p_storage_path: path,
    p_channel: channel,
    p_recipient: recipient,
    p_shipment_id: document.shipmentId ?? null,
    p_payment_id: document.paymentId ?? null,
    p_packing_list_id: document.packingListId ?? null,
    p_customer_id: document.customerId ?? null,
    p_expires_in_hours: expiresInHours,
  })
  if (error) throw new Error(error.message)
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; token: string; expires_at: string } | null
  if (!row?.token) throw new Error('The share link could not be created.')
  return { id: row.id, token: row.token, expiresAt: row.expires_at, url: shareLinkUrl(publicAppOrigin(), row.token) }
}

export class EmailNotConfiguredError extends Error {}

/** Sends the shared PDF as an email attachment through the send-document-email Edge Function. */
export async function sendDocumentEmail(input: { shareId: string; link: string; to: string; subject: string; message: string }): Promise<void> {
  const { data, error } = await supabase.functions.invoke('send-document-email', { body: input })
  if (!error) return
  let payload: { error?: string; code?: string } | null = data && typeof data === 'object' ? data as { error?: string; code?: string } : null
  const context = typeof error === 'object' && error && 'context' in error ? (error as { context: unknown }).context : null
  if (!payload?.error && context instanceof Response) {
    try { payload = await context.clone().json() } catch { payload = null }
  }
  if (payload?.code === 'EMAIL_NOT_CONFIGURED') throw new EmailNotConfiguredError(payload.error || 'Email sending is not set up yet.')
  throw new Error(payload?.error || 'The email could not be sent. Check the address and try again.')
}

export interface ShareRecord {
  id: string
  channel: ShareChannel
  recipient: string | null
  expiresAt: string
  revokedAt: string | null
  createdByName: string
  createdAt: string
  accessCount: number
  emailStatus: 'SENT' | 'FAILED' | null
}

export async function listDocumentShares(documentNumber: string): Promise<ShareRecord[]> {
  const { data, error } = await supabase.from('document_shares')
    .select('id, channel, recipient, expires_at, revoked_at, created_by_name, created_at, access_count, email_status')
    .eq('document_number', documentNumber)
    .order('created_at', { ascending: false })
    .limit(20)
  if (error) throw new Error(error.message)
  return (data ?? []).map((row: any) => ({
    id: row.id, channel: row.channel, recipient: row.recipient, expiresAt: row.expires_at, revokedAt: row.revoked_at,
    createdByName: row.created_by_name, createdAt: row.created_at, accessCount: Number(row.access_count ?? 0), emailStatus: row.email_status,
  }))
}

export async function revokeDocumentShare(id: string): Promise<void> {
  const { error } = await supabase.rpc('revoke_document_share', { p_share_id: id })
  if (error) throw new Error(error.message)
}
