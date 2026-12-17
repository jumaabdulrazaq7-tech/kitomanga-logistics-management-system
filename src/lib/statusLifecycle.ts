import type { ShipmentStatus, StatusTransitionInput, UserRole } from '../types/index.ts'
import { STATUS_MILESTONES, STATUS_ORDER, statusRank } from '../types/index.ts'

/** The next main milestone after `current` (optional steps are skipped). */
export function nextShipmentStatus(current: ShipmentStatus): ShipmentStatus | null {
  return STATUS_MILESTONES.find(status => statusRank(status) > statusRank(current)) ?? null
}

/**
 * Same rule as is_shipment_status_correction() in the database: moving
 * forward to any status up to and including the next main milestone is a
 * normal step; going back or jumping over a milestone is a correction.
 */
export function isCorrection(current: ShipmentStatus, requested: ShipmentStatus): boolean {
  const from = statusRank(current)
  const to = statusRank(requested)
  if (from < 0 || to <= from) return true
  return STATUS_MILESTONES.some(status => statusRank(status) > from && statusRank(status) < to)
}

/** Statuses a user can pick: normal next steps first, then corrections (with a reason). */
export function statusChoices(current: ShipmentStatus, canCorrect: boolean): { next: ShipmentStatus[]; corrections: ShipmentStatus[] } {
  const others = STATUS_ORDER.filter(status => status !== current)
  return {
    next: others.filter(status => !isCorrection(current, status)),
    corrections: canCorrect ? others.filter(status => isCorrection(current, status)) : [],
  }
}

// Every staff member can skip or reverse a stage (a reason is required, and
// Change History records who did it), the same as transition_shipment_status.
export function canCorrectStatus(role: UserRole | 'Operations Staff' | undefined): boolean {
  return Boolean(role)
}

export function validateStatusTransition(
  current: ShipmentStatus,
  input: StatusTransitionInput,
  role: UserRole | 'Operations Staff',
): string[] {
  const errors: string[] = []
  if (input.status === current) errors.push('Choose a different status.')
  const correction = isCorrection(current, input.status)
  if (correction && !canCorrectStatus(role)) {
    errors.push('Sign in to change the status.')
  }
  if (correction && !input.correctionReason?.trim()) {
    errors.push('Reason for status correction is required.')
  }
  if (input.status === 'IN_CUSTOMS' && !input.customsType) {
    errors.push('Customs type is required.')
  }
  if (input.status === 'DELIVERED') {
    if (!input.delivery?.recipientName.trim()) errors.push('Recipient name is required.')
    if (!input.delivery?.deliveredAt) errors.push('Collection or delivery date is required.')
  }
  return errors
}

export function timelineState(current: ShipmentStatus, step: ShipmentStatus): 'complete' | 'current' | 'future' {
  const currentIndex = statusRank(current)
  const stepIndex = statusRank(step)
  if (stepIndex < currentIndex) return 'complete'
  if (stepIndex === currentIndex) return 'current'
  return 'future'
}

/** The main milestone a status belongs to (an optional step counts as the milestone before it). */
export function milestoneFor(status: ShipmentStatus): ShipmentStatus {
  let result: ShipmentStatus = STATUS_MILESTONES[0]
  for (const milestone of STATUS_MILESTONES) if (statusRank(milestone) <= statusRank(status)) result = milestone
  return result
}

/** Where cargo in this status physically is, for a sensible default location. */
export function statusSide(status: ShipmentStatus): 'origin' | 'destination' {
  return statusRank(status) < statusRank('ON_TRANSIT') ? 'origin' : 'destination'
}
