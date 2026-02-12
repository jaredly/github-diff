import express from 'express'
import cors from 'cors'
import { createServer as createViteServer } from 'vite'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import parseDiff from 'parse-diff'
import { execa } from 'execa'

// Parse CLI arguments
const args = process.argv.slice(2)
if (args.length < 2) {
  console.error('Usage: pnpm dev <pr-url> <diff-file>')
  console.error('Example: pnpm dev https://github.com/owner/repo/pull/123 ./changes.diff')
  process.exit(1)
}

const [prUrl, diffFilePath] = args

// Parse PR URL
const prUrlMatch = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
if (!prUrlMatch) {
  console.error('Invalid PR URL. Expected format: https://github.com/owner/repo/pull/123')
  process.exit(1)
}

const [, owner, repo, prNumber] = prUrlMatch

// Read and parse diff file
const resolvedDiffPath = resolve(diffFilePath)
if (!existsSync(resolvedDiffPath)) {
  console.error(`Diff file not found: ${resolvedDiffPath}`)
  process.exit(1)
}

const diffContent = readFileSync(resolvedDiffPath, 'utf-8')
const parsedDiff = parseDiff(diffContent)

// Extract file paths from diff
const diffFiles = parsedDiff.map(file => file.to || file.from)

console.log(`\n📋 PR: ${owner}/${repo}#${prNumber}`)
console.log(`📄 Diff contains ${parsedDiff.length} file(s):`)
diffFiles.forEach(f => console.log(`   - ${f}`))
console.log('')

// Create Express app
const app = express()
app.use(cors())
app.use(express.json())

// Store for pending review ID
let pendingReviewId = null

// Helper to run gh CLI commands
async function ghApi(endpoint, method = 'GET', data = null) {
  const args = ['api', endpoint, '-H', 'Accept: application/vnd.github+json']
  
  if (method !== 'GET') {
    args.push('-X', method)
  }
  
  if (data) {
    for (const [key, value] of Object.entries(data)) {
      args.push('-f', `${key}=${value}`)
    }
  }
  
  const result = await execa('gh', args)
  return JSON.parse(result.stdout)
}

// Helper to run gh CLI with raw JSON body
async function ghApiRaw(endpoint, method, body) {
  const args = ['api', endpoint, '-H', 'Accept: application/vnd.github+json', '-X', method, '--input', '-']
  const result = await execa('gh', args, { input: JSON.stringify(body) })
  return JSON.parse(result.stdout)
}

// API: Get PR info
app.get('/api/pr-info', async (req, res) => {
  try {
    const pr = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}`)
    res.json({
      owner,
      repo,
      number: parseInt(prNumber),
      title: pr.title,
      body: pr.body,
      state: pr.state,
      user: pr.user.login,
      head: pr.head.sha,
      base: pr.base.sha,
      url: prUrl
    })
  } catch (error) {
    console.error('Error fetching PR info:', error)
    res.status(500).json({ error: error.message })
  }
})

// API: Get diff
app.get('/api/diff', (req, res) => {
  res.json({
    raw: diffContent,
    parsed: parsedDiff,
    files: diffFiles
  })
})

// API: Get comments for files in the diff
app.get('/api/comments', async (req, res) => {
  try {
    // Get all review comments on the PR
    const comments = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}/comments`)
    
    // Filter to only comments on files in our diff
    const relevantComments = comments.filter(c => diffFiles.includes(c.path))
    
    // Group by file and line
    const grouped = {}
    for (const comment of relevantComments) {
      const key = `${comment.path}:${comment.original_line || comment.line}`
      if (!grouped[key]) {
        grouped[key] = []
      }
      grouped[key].push({
        id: comment.id,
        body: comment.body,
        user: comment.user.login,
        createdAt: comment.created_at,
        updatedAt: comment.updated_at,
        path: comment.path,
        line: comment.original_line || comment.line,
        side: comment.side,
        inReplyToId: comment.in_reply_to_id
      })
    }
    
    res.json({ comments: relevantComments, grouped })
  } catch (error) {
    console.error('Error fetching comments:', error)
    res.status(500).json({ error: error.message })
  }
})

// API: Get or create pending review
async function getOrCreatePendingReview() {
  if (pendingReviewId) {
    return pendingReviewId
  }
  
  try {
    // Check for existing pending review
    const reviews = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}/reviews`)
    const pending = reviews.find(r => r.state === 'PENDING')
    
    if (pending) {
      pendingReviewId = pending.id
      return pendingReviewId
    }
    
    // Create new pending review
    const pr = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}`)
    const newReview = await ghApiRaw(`/repos/${owner}/${repo}/pulls/${prNumber}/reviews`, 'POST', {
      commit_id: pr.head.sha,
      body: '',
      event: 'PENDING'
    })
    
    pendingReviewId = newReview.id
    return pendingReviewId
  } catch (error) {
    console.error('Error getting/creating pending review:', error)
    throw error
  }
}

// API: Create a pending review comment
app.post('/api/comment', async (req, res) => {
  try {
    const { path, line, body, side = 'RIGHT' } = req.body
    
    if (!path || !line || !body) {
      return res.status(400).json({ error: 'Missing required fields: path, line, body' })
    }
    
    // Get the PR to get the commit SHA
    const pr = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}`)
    
    // Create comment as part of a pending review
    const comment = await ghApiRaw(`/repos/${owner}/${repo}/pulls/${prNumber}/comments`, 'POST', {
      body,
      commit_id: pr.head.sha,
      path,
      line: parseInt(line),
      side
    })
    
    res.json({
      id: comment.id,
      body: comment.body,
      user: comment.user.login,
      createdAt: comment.created_at,
      path: comment.path,
      line: comment.line,
      side: comment.side
    })
  } catch (error) {
    console.error('Error creating comment:', error)
    res.status(500).json({ error: error.message })
  }
})

// API: Reply to a comment
app.post('/api/reply', async (req, res) => {
  try {
    const { commentId, body } = req.body
    
    if (!commentId || !body) {
      return res.status(400).json({ error: 'Missing required fields: commentId, body' })
    }
    
    const reply = await ghApiRaw(`/repos/${owner}/${repo}/pulls/${prNumber}/comments/${commentId}/replies`, 'POST', {
      body
    })
    
    res.json({
      id: reply.id,
      body: reply.body,
      user: reply.user.login,
      createdAt: reply.created_at,
      path: reply.path,
      line: reply.line
    })
  } catch (error) {
    console.error('Error replying to comment:', error)
    res.status(500).json({ error: error.message })
  }
})

// Start server
const PORT = 3001

async function start() {
  // Create Vite dev server in middleware mode
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa'
  })
  
  // Use Vite's connect instance as middleware
  app.use(vite.middlewares)
  
  app.listen(PORT, () => {
    console.log(`🚀 Server running at http://localhost:${PORT}`)
    console.log(`   Reviewing PR: ${prUrl}`)
    console.log(`   Diff file: ${resolvedDiffPath}\n`)
  })
}

start().catch(console.error)
