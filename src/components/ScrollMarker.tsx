interface ScrollMarkerProps {
  show: boolean
  maxFileIndex: number
  currentFileIndex: number
  totalFiles: number
  fileName: string
  onJumpToMarker: () => void
  onReset: () => void
}

export default function ScrollMarker({ 
  show, 
  maxFileIndex,
  currentFileIndex,
  totalFiles,
  fileName,
  onJumpToMarker,
  onReset
}: ScrollMarkerProps) {
  if (!show || maxFileIndex < 0) return null
  
  const filesAhead = maxFileIndex - currentFileIndex
  
  return (
    <div className="fixed bottom-6 right-6 z-50 flex flex-col items-end gap-2">
      <div className="card bg-primary text-primary-content shadow-lg">
        <div className="card-body p-3">
          <div className="flex items-center gap-3">
            <div className="flex flex-col">
              <span className="text-sm font-medium">
                You've reviewed up to file {maxFileIndex + 1}/{totalFiles}
              </span>
              <span className="text-xs opacity-80">
                {fileName} ({filesAhead} file{filesAhead !== 1 ? 's' : ''} ahead)
              </span>
            </div>
            <div className="flex gap-1">
              <button 
                className="btn btn-sm btn-ghost"
                onClick={onReset}
                title="Reset marker to current position"
              >
                Reset
              </button>
              <button 
                className="btn btn-sm btn-secondary"
                onClick={onJumpToMarker}
                title="Jump back to your previous position"
              >
                Jump ↓
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
