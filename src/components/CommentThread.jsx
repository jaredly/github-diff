import { useState } from 'react'
import ReplyForm from './ReplyForm'

export default function CommentThread({ comments, onCommentCreated }) {
  const [showReplyForm, setShowReplyForm] = useState(false)
  
  // Sort comments: original first, then replies
  const sortedComments = [...comments].sort((a, b) => {
    // Root comments first
    if (!a.inReplyToId && b.inReplyToId) return -1
    if (a.inReplyToId && !b.inReplyToId) return 1
    // Then by date
    return new Date(a.createdAt) - new Date(b.createdAt)
  })
  
  // Get the root comment (first non-reply)
  const rootComment = sortedComments.find(c => !c.inReplyToId) || sortedComments[0]
  
  const handleReplySubmit = async () => {
    setShowReplyForm(false)
    if (onCommentCreated) {
      await onCommentCreated()
    }
  }
  
  return (
    <div className="comment-thread mx-4 my-2">
      {sortedComments.map((comment, index) => (
        <div 
          key={comment.id} 
          className={`${index > 0 ? 'mt-3 pt-3 border-t border-base-300' : ''}`}
        >
          <div className="flex items-center gap-2 mb-1">
            <span className="font-semibold text-sm">{comment.user}</span>
            <span className="text-xs text-base-content/50">
              {new Date(comment.createdAt).toLocaleString()}
            </span>
            {comment.inReplyToId && (
              <span className="badge badge-ghost badge-xs">reply</span>
            )}
          </div>
          <div className="text-sm whitespace-pre-wrap">{comment.body}</div>
        </div>
      ))}
      
      {/* Reply button */}
      {!showReplyForm && (
        <button
          className="btn btn-xs btn-ghost mt-2"
          onClick={() => setShowReplyForm(true)}
        >
          Reply
        </button>
      )}
      
      {/* Reply form */}
      {showReplyForm && rootComment && (
        <ReplyForm
          commentId={rootComment.id}
          onCancel={() => setShowReplyForm(false)}
          onSubmit={handleReplySubmit}
        />
      )}
    </div>
  )
}
