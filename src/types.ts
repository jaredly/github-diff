// PR Info from GitHub API
export interface PRInfo {
  owner: string
  repo: string
  number: number
  title: string
  body: string | null
  state: string
  user: string
  head: string
  base: string
  url: string
}

// Parsed diff types (from parse-diff)
export interface DiffChange {
  type: 'add' | 'del' | 'normal'
  content: string
  ln?: number
  ln1?: number
  ln2?: number
}

export interface DiffChunk {
  content: string
  changes: DiffChange[]
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
}

export interface DiffFile {
  from: string
  to: string
  chunks: DiffChunk[]
  additions: number
  deletions: number
  new?: boolean
  deleted?: boolean
}

// Comment types
export interface Comment {
  id: number
  body: string
  user: string
  createdAt: string
  updatedAt?: string
  path: string
  line: number
  side?: 'LEFT' | 'RIGHT'
  inReplyToId?: number
  pending?: boolean
}

export interface GroupedComments {
  [key: string]: Comment[]
}

export interface CommentsResponse {
  comments: Comment[]
  grouped: GroupedComments
}

// File categorization
export type FileBucket = 'must_review' | 'skim' | 'cosmetic'

export interface FileCategory {
  path: string
  bucket: FileBucket
  reason: string
  /** One or two sentences for must_review files, shown above the file when reviewing */
  reviewNote?: string
}

// Diff response from API
export interface DiffResponse {
  raw: string
  parsed: DiffFile[]
  files: string[]
  categories?: FileCategory[]
}

// Session state from API
export interface SessionState {
  loaded: boolean
  prInfo: PRInfo | null
  fileCount: number
  categorized: boolean
  categories: FileCategory[]
}

// Agent info
export interface Agent {
  id: string
  name: string
  type: 'acp' | 'cli'
}

// View preferences
export interface ViewPrefs {
  sideBySide: boolean
  ignoreWhitespace: boolean
}

// Side-by-side pair
export interface SideBySidePair {
  left: DiffChange | null
  right: DiffChange | null
  type: 'normal' | 'change' | 'add'
}
