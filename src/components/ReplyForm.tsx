import { useState, FormEvent } from 'react'

interface ReplyFormProps {
  commentId: number
  onCancel: () => void
  onSubmit: () => Promise<void>
}

export default function ReplyForm({ commentId, onCancel, onSubmit }: ReplyFormProps) {
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    
    if (!body.trim()) return
    
    setSubmitting(true)
    setError(null)
    
    try {
      const response = await fetch('/api/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          commentId,
          body: body.trim()
        })
      })
      
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to post reply')
      }
      
      setBody('')
      await onSubmit()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setSubmitting(false)
    }
  }
  
  return (
    <form onSubmit={handleSubmit} className="mt-3 pt-3 border-t border-base-300">
      <textarea
        className="textarea textarea-bordered comment-input w-full"
        placeholder="Write a reply..."
        rows={2}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        disabled={submitting}
        autoFocus
      />
      
      {error && (
        <div className="text-error text-sm mt-1">{error}</div>
      )}
      
      <div className="flex gap-2 mt-2 justify-end">
        <button
          type="button"
          className="btn btn-xs btn-ghost"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-xs btn-primary"
          disabled={submitting || !body.trim()}
        >
          {submitting ? (
            <span className="loading loading-spinner loading-xs"></span>
          ) : (
            'Reply'
          )}
        </button>
      </div>
    </form>
  )
}
