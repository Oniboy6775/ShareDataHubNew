export function receiptSummary(tx) {
  const failed = tx.trans_Status === 'failed'
  const reversed = failed || tx.trans_Status === 'refunded'
  if (!reversed || !['data', 'airtime'].includes(tx.trans_Type)) {
    return { balance: tx.balance_After }
  }
  if (tx.refundConfirmed === true) {
    return { failed, balance: tx.balance_After, note: 'Refunded to wallet', refunded: true }
  }
  // Older records can still contain a temporary debit. Never infer a wallet credit.
  if (tx.refundConfirmed == null && tx.balance_After != null && tx.balance_After === tx.balance_Before) {
    return { failed, balance: tx.balance_After, note: 'Balance unchanged' }
  }
  return { failed, balance: null, note: tx.refundConfirmed == null ? 'Refund status unavailable' : 'Refund unconfirmed' }
}
