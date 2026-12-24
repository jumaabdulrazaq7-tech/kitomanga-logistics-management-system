function technicalErrorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '')
  const candidate = error as Record<string, unknown>
  return [candidate.code, candidate.message, candidate.details, candidate.hint]
    .filter(value => typeof value === 'string')
    .join(' ')
    .toLowerCase()
}

export function customerPaymentErrorMessage(error: unknown): string {
  const text = technicalErrorText(error)
  if (text.includes('no unpaid')) return 'This customer has nothing left to pay in that currency. Refresh the page.'
  if (text.includes('payment exceeds')) {
    return "This amount is more than the customer's outstanding balance. Refresh the page and try again."
  }
  if (text.includes('customer not found')) return 'This customer is no longer available. Refresh the page.'
  return paymentErrorMessage(error).replace('Refresh the shipment', 'Refresh the page')
}

export function combinedInvoiceErrorMessage(error: unknown): string {
  const text = technicalErrorText(error)
  if (text.includes('no unpaid')) return 'This customer has no unpaid invoices in that currency. Refresh the page.'
  if (text.includes('is not an unpaid')) return 'One of the chosen shipments is already paid, voided or in another currency. Refresh the page and choose again.'
  if (text.includes('due date')) return 'The due date cannot be before the invoice date.'
  if (text.includes('still owed on this combined invoice')) return 'This amount is more than is still owed on this combined invoice. Refresh the page and try again.'
  if (text.includes('already fully paid')) return 'This combined invoice is already fully paid.'
  if (text.includes('was cancelled')) return 'This combined invoice was cancelled and cannot be paid.'
  if (text.includes('only an active')) return 'Only an active combined invoice can be cancelled.'
  if (text.includes('give a reason')) return 'Give a reason for cancelling.'
  if (text.includes('combined invoice not found')) return 'This combined invoice is no longer available. Refresh the page.'
  return customerPaymentErrorMessage(error)
}

export function paymentErrorMessage(error: unknown): string {
  const text = technicalErrorText(error)
  if (text.includes('payment exceeds') || text.includes('outstanding invoice balance')) {
    return 'This payment is greater than the current outstanding balance. Refresh the shipment and try again.'
  }
  if (text.includes('invoice must be posted')) {
    return 'The shipment invoice must be finalized before a payment can be recorded.'
  }
  if (text.includes('currency must match')) {
    return 'The payment currency must match the shipment invoice currency.'
  }
  if (text.includes('receipt_number') || text.includes('receipt number') || text.includes('23505')) {
    return 'A receipt number conflict occurred. Please retry; a new receipt number will be generated safely.'
  }
  if (text.includes('idempotency key')) {
    return 'This payment submission was already used with different details. Close the form and start a new payment.'
  }
  if (text.includes('active staff session') || text.includes('jwt') || text.includes('permission')) {
    return 'Your staff session cannot record payments. Sign in again or contact an administrator.'
  }
  if (text.includes('shipment not found') || text.includes('no rows') || text.includes('pgrst116')) {
    return 'This shipment is no longer available. Refresh the page and select it again.'
  }
  return 'The payment could not be recorded. No receipt was printed. Please retry.'
}

export function statusErrorMessage(error: unknown): string {
  const text = technicalErrorText(error)
  if (text.includes('shipment not found') || text.includes('no rows') || text.includes('pgrst116')) {
    return 'This shipment is no longer available. Refresh the page before updating its status.'
  }
  if (text.includes('already in status')) {
    return 'The shipment was already moved to that status. Refresh the page to see the latest timeline.'
  }
  if (text.includes('active staff session') || text.includes('jwt') || text.includes('permission')) {
    return 'Your staff session cannot update this status. Sign in again or contact an administrator.'
  }
  if (text.includes('packing list box')) return 'Packing must start before this shipment can be marked as packed.'
  if (text.includes('admin or manager')) return 'Only an Admin or Manager can skip or reverse lifecycle stages.'
  if (text.includes('could not be read back') || text.includes('confirmation failed')) {
    return 'The status change could not be confirmed and was rolled back. Refresh and try again.'
  }
  return 'The shipment status could not be updated. The page was left unchanged.'
}

export function extraChargeErrorMessage(error: unknown): string {
  const text = technicalErrorText(error)
  if (text.includes('supplier payment') && text.includes('company expense')) {
    return 'Supplier Payment must be recorded as a company expense.'
  }
  if (text.includes('custom label')) return 'Enter a custom label for the “Other” charge type.'
  if (text.includes('currency must match')) return 'The charge currency must match the shipment invoice currency.'
  if (text.includes('posted payments') && text.includes('exceed')) {
    return 'This change would reduce Total Due below payments already posted. Review or refund the payment first.'
  }
  if (text.includes('manager or admin') || text.includes('permission')) {
    return 'Only a Manager or Admin can change cargo charges.'
  }
  if (text.includes('voided shipment')) return 'Charges cannot be added to a voided shipment.'
  if (text.includes('charge request was already used')) return 'These charges were already saved. Refresh the page to see them.'
  if (text.includes('shipment not found') || text.includes('charge not found')) {
    return 'The shipment or charge is no longer available. Refresh the page and try again.'
  }
  return 'The cargo charge could not be saved. No financial totals were changed.'
}

export function shipmentCreateErrorMessage(error: unknown): string {
  const text = technicalErrorText(error)
  if (text.includes('cargo charge') || text.includes('charge amount') || text.includes('custom label')) {
    return `${extraChargeErrorMessage(error)} The shipment was not created.`
  }
  if (text.includes('already used to create shipment')) {
    return 'This shipment was already created from this form. Refresh the Shipments list to find it before creating another.'
  }
  if (text.includes('later deleted')) {
    return 'The shipment created from this form was deleted. Start a new shipment.'
  }
  if (text.includes('23505') || text.includes('duplicate key') || text.includes('could not allocate')) {
    return 'A shipment number conflict occurred. Nothing was saved — press Create again to retry safely.'
  }
  if (text.includes('only admin or manager')) return 'Only an Admin or Manager can override the shipping rate.'
  if (text.includes('override reason')) return 'An override reason is required for a custom rate.'
  if (text.includes('cargo item') || text.includes('description')) {
    return 'Every cargo item needs a description and a quantity greater than zero.'
  }
  if (text.includes('rate snapshot') || text.includes('exchange rate')) {
    return 'The exchange rate for this invoice currency is missing. Update Exchange Rates and try again.'
  }
  if (text.includes('active staff session') || text.includes('jwt') || text.includes('permission')) {
    return 'Your staff session cannot create shipments. Sign in again or contact an administrator.'
  }
  if (text.includes('failed to fetch') || text.includes('network')) {
    return 'The connection was interrupted. Your details are kept — press Create again; it will not create a duplicate.'
  }
  return 'The shipment could not be created. Nothing was saved — your details are kept, please try again.'
}
