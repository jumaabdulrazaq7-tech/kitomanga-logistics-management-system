import { create } from 'zustand'
import { BRAND } from '../config/brand.ts'
import { supabase } from '../lib/supabase'
import {
  mergeDrafts,
  parseDraftForm,
  pendingDraftsKey,
  readPendingDrafts,
  writePendingDrafts,
  type PendingDrafts,
  type ShipmentDraft,
} from '../lib/shipmentDraft'

// Unfinished shipment entries for the signed-in staff member.
//
// Saving has two layers so nothing typed is lost:
//  1. `saveLocal` writes the draft to localStorage immediately (synchronous,
//     survives closing the tab or losing the connection);
//  2. `sync` uploads every local copy to public.shipment_drafts (so the draft
//     can be resumed on any device) and removes the local copy once the
//     server has it. Syncs run one at a time, in order.

type SyncState = 'idle' | 'saving' | 'saved' | 'offline'

interface DraftState {
  userId?: string
  drafts: ShipmentDraft[]
  loaded: boolean
  syncState: SyncState
  lastSyncedAt?: string
  load: (userId: string) => Promise<void>
  saveLocal: (draft: ShipmentDraft) => void
  sync: () => Promise<void>
  remove: (id: string) => Promise<void>
  reset: () => void
}

const storage = (): Storage | undefined => typeof localStorage === 'undefined' ? undefined : localStorage
const keyFor = (userId: string) => pendingDraftsKey(BRAND.storagePrefix, userId)

function mapDraft(row: any): ShipmentDraft {
  return {
    id: row.id,
    step: Number(row.current_step) || 0,
    customerLabel: row.customer_label ?? '',
    shippingMethod: row.shipping_method ?? '',
    form: parseDraftForm(row.form_data, row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// Drafts discarded or completed in this session; a save that was already in
// flight must not bring them back into the list.
const removedIds = new Set<string>()

let queue: Promise<void> = Promise.resolve()
const enqueue = (task: () => Promise<void>) => {
  const run = queue.then(task)
  queue = run.catch(() => {})
  return run
}

export const useShipmentDraftStore = create<DraftState>()((set, get) => {
  const pending = (): PendingDrafts => {
    const userId = get().userId
    return userId ? readPendingDrafts(storage(), keyFor(userId)) : {}
  }
  const writePending = (drafts: PendingDrafts) => {
    const userId = get().userId
    if (userId) writePendingDrafts(storage(), keyFor(userId), drafts)
  }

  async function uploadPending() {
    const userId = get().userId
    const entries = Object.values(pending())
    if (!userId || entries.length === 0) return
    set({ syncState: 'saving' })
    let failed = false
    for (const draft of entries) {
      const { data, error } = await supabase.rpc('save_shipment_draft', {
        p_id: draft.id,
        p_current_step: draft.step,
        p_customer_label: draft.customerLabel,
        p_shipping_method: draft.shippingMethod,
        p_form_data: draft.form,
      })
      if (get().userId !== userId) return
      if (removedIds.has(draft.id)) continue
      if (error) {
        failed = true
        console.warn('[drafts] save failed, kept on this device:', error.message)
        continue
      }
      // Only drop the local copy if nothing newer was typed while uploading.
      const latest = pending()
      if (latest[draft.id]?.updatedAt === draft.updatedAt) {
        delete latest[draft.id]
        writePending(latest)
      }
      const saved = mapDraft(Array.isArray(data) ? data[0] : data)
      set(state => ({ drafts: mergeDrafts(state.drafts.filter(entry => entry.id !== saved.id).concat(saved), pending()) }))
    }
    set(failed ? { syncState: 'offline' } : { syncState: 'saved', lastSyncedAt: new Date().toISOString() })
  }

  return {
    drafts: [],
    loaded: false,
    syncState: 'idle',

    load: async userId => {
      if (get().userId !== userId) set({ userId, drafts: [], loaded: false, syncState: 'idle', lastSyncedAt: undefined })
      // Upload anything left on this device first (e.g. the tab was closed
      // before the last save reached the server).
      await enqueue(uploadPending).catch(() => {})
      const { data, error } = await supabase.from('shipment_drafts').select('*').order('updated_at', { ascending: false })
      if (get().userId !== userId) return
      if (error) console.warn('[drafts] load failed, showing drafts saved on this device only:', error.message)
      set({ drafts: mergeDrafts((data ?? []).map(mapDraft), pending()), loaded: true })
    },

    saveLocal: draft => {
      if (!get().userId || removedIds.has(draft.id)) return
      const next = { ...pending(), [draft.id]: draft }
      writePending(next)
      set(state => ({ drafts: mergeDrafts(state.drafts, next) }))
    },

    sync: () => enqueue(uploadPending),

    remove: async id => {
      removedIds.add(id)
      const next = pending()
      delete next[id]
      writePending(next)
      set(state => ({ drafts: state.drafts.filter(draft => draft.id !== id) }))
      await enqueue(async () => {
        const { error } = await supabase.from('shipment_drafts').delete().eq('id', id)
        if (error) throw new Error(error.message)
      })
    },

    reset: () => set({ userId: undefined, drafts: [], loaded: false, syncState: 'idle', lastSyncedAt: undefined }),
  }
})
