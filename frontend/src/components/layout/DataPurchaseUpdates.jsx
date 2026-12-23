import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useAuth } from '../../context/AuthContext'
import { authService } from '../../services/auth.service'

// Watch only local receipts submitted during this session. Never repeat a purchase.
export default function DataPurchaseUpdates() {
  const { user, setUser } = useAuth()
  const qc = useQueryClient()
  const key = ['pending-data', user._id]
  const { data: ids = [] } = useQuery({ queryKey: key, enabled: false, queryFn: async () => [] })
  const { data } = useQuery({
    queryKey: ['data-updates', user._id, ids],
    enabled: ids.length > 0,
    queryFn: () => authService.getTransactions({ type: 'data', limit: 50, references: ids.join(',') }).then(r => r.data),
    refetchInterval: 30000,
    staleTime: 0,
  })

  useEffect(() => {
    const settled = data?.transactions?.filter(tx => ids.includes(tx.trans_Id) &&
      (tx.trans_Status === 'success' || tx.refundConfirmed))
    if (!settled?.length) return
    for (const tx of settled) {
      toast.success(tx.refundConfirmed ? 'Data purchase refunded to your wallet' : 'Data delivered', { id: tx.trans_Id })
    }
    qc.setQueryData(['pending-data', user._id], current =>
      current?.filter(id => !settled.some(tx => tx.trans_Id === id)))
    qc.invalidateQueries({ queryKey: ['user-transactions'] })
    authService.getProfile().then(({ data }) =>
      setUser(current => current?._id === data.user._id ? data.user : current)
    ).catch(() => {})
  }, [data, ids, qc, setUser, user._id])

  return null
}
