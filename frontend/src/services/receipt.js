export function receiptSummary(tx) {
  if (tx.trans_Status === 'processing' && tx.trans_Type === 'data') {
    return { balance: tx.balance_After, note: 'Awaiting confirmation. Do not repeat purchase.' }
  }
  const failed = (tx.trans_Status === 'failed' || (tx.trans_Status === 'refunded' && tx.refundConfirmed)) && ['data', 'airtime'].includes(tx.trans_Type)
  if (!failed) return { balance: tx.balance_After }

  // Older failures may still contain the temporary debit. Never infer a refund.
  if (tx.refundConfirmed === true) {
    return { failed, balance: tx.balance_After, note: 'Refunded to your wallet', refunded: true }
  }
  if (tx.refundConfirmed == null && tx.balance_After != null && tx.balance_After === tx.balance_Before) {
    return { failed, balance: tx.balance_After, note: 'Balance unchanged' }
  }
  return { failed, balance: null, note: tx.refundConfirmed == null ? 'Refund status unavailable' : 'Refund unconfirmed' }
}
