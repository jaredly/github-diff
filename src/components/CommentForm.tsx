import { useState, FormEvent } from 'react'

interface CommentFormProps {
  filePath: string
  line: number
  side: 'LEFT' | 'RIGHT'
  onCancel: () => void
  onSubmit: () => Promise<void>
}

export default function CommentForm({ filePath, line, side, onCancel, onSubmit }: CommentFormProps) {
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    
    if (!body.trim()) return
    
    setSubmitting(true)
    setError(null)
    
    try {
      const response = await fetch('/api/comment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: filePath,
          line,
          side,
          body: body.trim()
        })
      })
      
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to create comment')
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
    <div className="bg-base-200 p-3 mx-4 my-2 rounded border-l-4 border-blue-500">
      <form onSubmit={handleSubmit}>
        <div className="text-xs text-base-content/60 mb-2">
          New comment on line {line}
        </div>
        
        <textarea
          className="textarea textarea-bordered comment-input w-full"
          placeholder="Leave a comment (pending until you submit the review on GitHub)"
          rows={3}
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
            className="btn btn-sm btn-ghost"
            onClick={onCancel}
            disabled={submitting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={submitting || !body.trim()}
          >
            {submitting ? (
              <span className="loading loading-spinner loading-xs"></span>
            ) : (
              'Add comment'
            )}
          </button>
        </div>
      </form>
    </div>
  )
}
