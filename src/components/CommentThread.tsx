import { useState } from 'react'
import ReplyForm from './ReplyForm'
import type { Comment } from '../types'

interface CommentThreadProps {
  comments: Comment[]
  onCommentCreated: () => Promise<void>
}

export default function CommentThread({ comments, onCommentCreated }: CommentThreadProps) {
  const [showReplyForm, setShowReplyForm] = useState(false)
  
  const sortedComments = [...comments].sort((a, b) => {
    if (!a.inReplyToId && b.inReplyToId) return -1
    if (a.inReplyToId && !b.inReplyToId) return 1
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  })
  
  const rootComment = sortedComments.find(c => !c.inReplyToId) || sortedComments[0]
  
  const handleReplySubmit = async () => {
    setShowReplyForm(false)
    await onCommentCreated()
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
            {comment.pending && (
              <span className="badge badge-warning badge-xs" title="This comment is pending - submit your review on GitHub to publish it">pending</span>
            )}
            {comment.inReplyToId && (
              <span className="badge badge-ghost badge-xs">reply</span>
            )}
          </div>
          <div className={`text-sm whitespace-pre-wrap ${comment.pending ? 'opacity-80' : ''}`}>{comment.body}</div>
        </div>
      ))}
      
      {!showReplyForm && (
        <button
          className="btn btn-xs btn-ghost mt-2"
          onClick={() => setShowReplyForm(true)}
        >
          Reply
        </button>
      )}
      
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
