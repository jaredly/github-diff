import { ChildProcess, spawn, spawnSync } from 'child_process'
import { Writable, Readable } from 'stream'
import type { WebSocket } from 'ws'
import * as acp from '@agentclientprotocol/sdk'

// Agent configuration
interface BaseAgentConfig {
  name: string
  command: string
}

interface AcpAgentConfig extends BaseAgentConfig {
  type: 'acp'
  args: string[]
}

interface CliAgentConfig extends BaseAgentConfig {
  type: 'cli'
  args: string[]
  promptMode: 'stdin' | 'arg'
}

type AgentConfig = AcpAgentConfig | CliAgentConfig

const AGENTS: Record<string, AgentConfig> = {
  'claude': {
    type: 'acp',
    name: 'Claude Code',
    command: 'claude',
    args: ['--acp'] // ACP mode
  },
  'claude-cli': {
    type: 'cli',
    name: 'Claude Code (CLI)',
    command: 'claude',
    args: ['-p'], // Print mode fallback
    promptMode: 'stdin'
  },
  'copilot': {
    type: 'acp',
    name: 'GitHub Copilot',
    command: 'copilot',
    args: ['--acp'] // ACP mode
  },
  'codex-acp': {
    type: 'acp',
    name: 'Codex',
    command: 'codex-acp', // ACP adapter from https://github.com/zed-industries/codex-acp
    args: []
  },
  'codex-cli': {
    type: 'cli',
    name: 'Codex (CLI)',
    command: 'codex',
    args: ['exec', '--full-auto'],
    promptMode: 'arg'
  }
}

// Check if a command exists
function commandExists(cmd: string): boolean {
  try {
    const result = spawnSync('which', [cmd], { encoding: 'utf-8' })
    return result.status === 0
  } catch {
    return false
  }
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

// ACP Client that forwards updates to WebSocket
// This client is locked down - no file system access, no shell access
class WebSocketAcpClient implements acp.Client {
  constructor(private ws: WebSocket) {}

  async requestPermission(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    // SECURITY: Deny all tool calls that require permission
    // This is a read-only code review assistant - no file/shell access allowed
    const toolTitle = params.toolCall.title?.toLowerCase() || ''
    
    // Always deny file operations, shell commands, etc.
    const denyPatterns = ['write', 'create', 'delete', 'remove', 'shell', 'bash', 'exec', 'run', 'edit', 'modify']
    const shouldDeny = denyPatterns.some(p => toolTitle.includes(p))
    
    // Find reject option first (SDK uses reject_once / reject_always)
    const denyOption = params.options.find(o => o.kind === 'reject_once' || o.kind === 'reject_always')
    
    if (shouldDeny && denyOption) {
      // Notify user that an action was blocked
      try {
        this.ws.send(JSON.stringify({ 
          type: 'permission_denied', 
          title: params.toolCall.title,
          reason: 'File system and shell access is disabled for code review'
        }))
      } catch {
        // WebSocket may be closed
      }
      return {
        outcome: {
          outcome: 'selected',
          optionId: denyOption.optionId
        }
      }
    }
    
    // For non-dangerous operations, allow if possible (SDK uses allow_once / allow_always)
    const allowOption = params.options.find(o => o.kind === 'allow_once' || o.kind === 'allow_always')
    if (allowOption) {
      return {
        outcome: {
          outcome: 'selected',
          optionId: allowOption.optionId
        }
      }
    }
    
    // Default to deny if no allow option
    if (denyOption) {
      return {
        outcome: {
          outcome: 'selected',
          optionId: denyOption.optionId
        }
      }
    }
    
    // Last resort: select first option
    return {
      outcome: {
        outcome: 'selected',
        optionId: params.options[0].optionId
      }
    }
  }

  async sessionUpdate(params: acp.SessionNotification): Promise<void> {
    const update = params.update

    try {
      switch (update.sessionUpdate) {
        case 'agent_message_chunk':
          if (update.content.type === 'text') {
            this.ws.send(JSON.stringify({ type: 'chunk', content: update.content.text }))
          }
          break
        case 'tool_call':
          // Notify about tool calls
          this.ws.send(JSON.stringify({ 
            type: 'tool_call', 
            title: update.title, 
            status: update.status 
          }))
          break
        case 'tool_call_update':
          this.ws.send(JSON.stringify({ 
            type: 'tool_call_update', 
            toolCallId: update.toolCallId,
            status: update.status 
          }))
          break
        case 'agent_thought_chunk':
          // Could optionally show thinking
          break
        case 'config_option_update':
          // Forward config option update to the client
          this.ws.send(JSON.stringify({
            type: 'config_options_update',
            configOptions: (update as { configOptions?: ConfigOption[] }).configOptions || []
          }))
          break
        default:
          break
      }
    } catch {
      // WebSocket may be closed
    }
  }

  async writeTextFile(_params: acp.WriteTextFileRequest): Promise<acp.WriteTextFileResponse> {
    // SECURITY: File writes are disabled
    throw new Error('File system access is disabled for code review')
  }

  async readTextFile(_params: acp.ReadTextFileRequest): Promise<acp.ReadTextFileResponse> {
    // SECURITY: File reads are disabled - all context should come from the diff
    throw new Error('File system access is disabled for code review')
  }
}

// ACP client that collects agent text output (for one-off categorization, no WebSocket)
class CollectingAcpClient implements acp.Client {
  private chunks: string[] = []
  private onChunk?: (chunk: string) => void

  constructor(options?: { onChunk?: (chunk: string) => void }) {
    this.onChunk = options?.onChunk
  }

  getOutput(): string {
    return this.chunks.join('')
  }

  async requestPermission(params: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const denyPatterns = ['write', 'create', 'delete', 'remove', 'shell', 'bash', 'exec', 'run', 'edit', 'modify']
    const toolTitle = params.toolCall.title?.toLowerCase() || ''
    const shouldDeny = denyPatterns.some(p => toolTitle.includes(p))
    const denyOption = params.options.find((o: { kind?: string }) => o.kind === 'deny' || o.kind === 'deny_all')
    if (shouldDeny && denyOption) {
      return { outcome: { outcome: 'selected', optionId: denyOption.optionId } }
    }
    const allowOption = params.options.find((o: { kind?: string }) => o.kind === 'allow' || o.kind === 'allow_all')
    if (allowOption) return { outcome: { outcome: 'selected', optionId: allowOption.optionId } }
    if (denyOption) return { outcome: { outcome: 'selected', optionId: denyOption.optionId } }
    return { outcome: { outcome: 'selected', optionId: params.options[0].optionId } }
  }

  async sessionUpdate(params: acp.SessionNotification): Promise<void> {
    const update = params.update
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      this.chunks.push(update.content.text)
      this.onChunk?.(update.content.text)
    }
  }

  async writeTextFile(_params: acp.WriteTextFileRequest): Promise<acp.WriteTextFileResponse> {
    throw new Error('File system access is disabled for code review')
  }

  async readTextFile(_params: acp.ReadTextFileRequest): Promise<acp.ReadTextFileResponse> {
    throw new Error('File system access is disabled for code review')
  }
}

// Config option types (from ACP)
interface ConfigOptionValue {
  value: string
  name: string
  description?: string
}

interface ConfigOption {
  id: string
  name: string
  description?: string
  category?: string
  type: 'select'
  currentValue: string
  options: ConfigOptionValue[]
}

// Session types
interface AcpSession {
  type: 'acp'
  process: ChildProcess
  connection: acp.ClientSideConnection
  sessionId: string
  context: string
  agentId: string
  configOptions: ConfigOption[]
}

interface CliSession {
  type: 'cli'
  process: ChildProcess | null
  context: string
  conversationHistory: ChatMessage[]
  agentId: string
}

type ChatSession = AcpSession | CliSession

// Active sessions by websocket
const sessions = new Map<WebSocket, ChatSession>()

export function getAvailableAgents() {
  return Object.entries(AGENTS)
    .filter(([, config]) => commandExists(config.command))
    .map(([id, config]) => ({
      id,
      name: config.name,
      type: config.type,
      available: true
    }))
}

export async function createChatSession(
  ws: WebSocket,
  agentId: string,
  diffContext: string,
  prInfo: { owner: string; repo: string; number: number; title: string },
  conversationHistory: ChatMessage[] = []
): Promise<void> {
  const agentConfig = AGENTS[agentId]
  if (!agentConfig) {
    ws.send(JSON.stringify({ type: 'error', message: `Unknown agent: ${agentId}` }))
    return
  }

  // Build the system context
  let systemContext = `You are a code review assistant helping review a GitHub Pull Request.

IMPORTANT: You are running in a sandboxed environment with NO file system or shell access.
- Do NOT attempt to read files, write files, or run shell commands
- All the code context you need is provided in the diff below
- Focus only on analyzing and discussing the provided diff

PR: ${prInfo.owner}/${prInfo.repo}#${prInfo.number}
Title: ${prInfo.title}

The user is reviewing a subset of the changes in this PR. Here is the diff they are looking at:

\`\`\`diff
${diffContext}
\`\`\`

Help the user understand and review these changes. You can:
- Explain what specific changes do
- Compare changes between files shown in the diff
- Suggest improvements or identify potential issues
- Answer questions about the code

Be concise and focus on what's relevant to the specific changes shown.`

  // Filter out system messages from history and add previous conversation context
  const relevantHistory = conversationHistory.filter(m => m.role !== 'system')
  if (relevantHistory.length > 0) {
    systemContext += `\n\n--- Previous conversation (for context) ---\n`
    for (const msg of relevantHistory) {
      const roleLabel = msg.role === 'user' ? 'User' : 'Assistant'
      systemContext += `\n${roleLabel}: ${msg.content}\n`
    }
    systemContext += `\n--- End of previous conversation ---\n\nPlease continue helping with the code review, keeping the above conversation in mind.`
  }

  if (agentConfig.type === 'acp') {
    await createAcpSession(ws, agentId, agentConfig, systemContext)
  } else {
    createCliSession(ws, agentId, agentConfig, systemContext, relevantHistory)
  }
}

async function createAcpSession(
  ws: WebSocket,
  agentId: string,
  config: AcpAgentConfig,
  systemContext: string
): Promise<void> {
  try {
    // Spawn the agent process
    const proc = spawn(config.command, config.args, {
      stdio: ['pipe', 'pipe', 'inherit']
    })

    // Create streams for ACP communication
    const input = Writable.toWeb(proc.stdin!) as WritableStream<Uint8Array>
    const output = Readable.toWeb(proc.stdout!) as ReadableStream<Uint8Array>

    // Create ACP client and connection
    const client = new WebSocketAcpClient(ws)
    const stream = acp.ndJsonStream(input, output)
    const connection = new acp.ClientSideConnection(() => client, stream)

    // Initialize the connection
    const initResult = await connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: {
          readTextFile: false,
          writeTextFile: false
        }
      }
    })

    console.log(`ACP connected to ${config.name} (protocol v${initResult.protocolVersion})`)

    // Create a new session
    // Note: We pass context in each prompt, not via systemPrompt (which may not be supported)
    const sessionResult = await connection.newSession({
      cwd: '/tmp', // Use temp dir - actual file access is blocked by our permission handler
      mcpServers: []
    })

    // Extract config options from session result (if available)
    const configOptions: ConfigOption[] = (sessionResult as { configOptions?: ConfigOption[] }).configOptions || []
    
    console.log(`ACP session created: ${sessionResult.sessionId}`)
    if (configOptions.length > 0) {
      console.log(`   Config options: ${configOptions.map(o => o.id).join(', ')}`)
    }

    const session: AcpSession = {
      type: 'acp',
      process: proc,
      connection,
      sessionId: sessionResult.sessionId,
      context: systemContext,
      agentId,
      configOptions
    }

    sessions.set(ws, session)

    ws.send(JSON.stringify({
      type: 'session-created',
      agentName: config.name,
      protocol: 'acp',
      configOptions
    }))

  } catch (error) {
    console.error('ACP connection failed:', error)
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to connect via ACP: ${error instanceof Error ? error.message : 'Unknown error'}`
    }))
  }
}

function createCliSession(
  ws: WebSocket,
  agentId: string,
  config: CliAgentConfig,
  systemContext: string,
  conversationHistory: ChatMessage[]
): void {
  const session: CliSession = {
    type: 'cli',
    process: null,
    context: systemContext,
    conversationHistory,
    agentId
  }

  sessions.set(ws, session)

  ws.send(JSON.stringify({
    type: 'session-created',
    agentName: config.name,
    protocol: 'cli'
  }))
}

export async function sendPrompt(ws: WebSocket, message: string): Promise<void> {
  const session = sessions.get(ws)
  if (!session) {
    ws.send(JSON.stringify({ type: 'error', message: 'No active session' }))
    return
  }

  if (session.type === 'acp') {
    await sendAcpPrompt(ws, session, message)
  } else {
    await sendCliPrompt(ws, session, message)
  }
}

async function sendAcpPrompt(ws: WebSocket, session: AcpSession, message: string): Promise<void> {
  try {
    // Include the full context with every prompt since ACP doesn't reliably support systemPrompt
    const fullPrompt = `${session.context}\n\nUser question: ${message}`
    
    const result = await session.connection.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: fullPrompt }]
    })

    ws.send(JSON.stringify({ type: 'done', stopReason: result.stopReason }))
  } catch (error) {
    ws.send(JSON.stringify({
      type: 'error',
      message: error instanceof Error ? error.message : 'ACP prompt failed'
    }))
  }
}

async function sendCliPrompt(ws: WebSocket, session: CliSession, message: string): Promise<void> {
  const agentConfig = AGENTS[session.agentId] as CliAgentConfig
  if (!agentConfig) {
    ws.send(JSON.stringify({ type: 'error', message: 'Invalid agent' }))
    return
  }

  // Build the full prompt with context
  const fullPrompt = `${session.context}\n\nUser question: ${message}`

  try {
    // Spawn the CLI process - handle different prompt modes
    const args = [...agentConfig.args]

    // For 'arg' mode, append the prompt as the final argument
    if (agentConfig.promptMode === 'arg') {
      args.push(fullPrompt)
    }

    const proc = spawn(agentConfig.command, args, {
      stdio: agentConfig.promptMode === 'stdin' ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']
    })

    session.process = proc

    let outputBuffer = ''
    let errorBuffer = ''
    let hasError = false

    // Handle stdin errors (e.g., EPIPE if process exits early) - only for stdin mode
    if (agentConfig.promptMode === 'stdin') {
      proc.stdin?.on('error', (err) => {
        // Ignore EPIPE - process may have exited, we'll handle it in 'close'
        if ((err as NodeJS.ErrnoException).code !== 'EPIPE') {
          console.error('stdin error:', err)
        }
      })
    }

    // Handle stdout - stream chunks to the client
    proc.stdout?.on('data', (data: Buffer) => {
      const chunk = data.toString()
      outputBuffer += chunk
      try {
        ws.send(JSON.stringify({ type: 'chunk', content: chunk }))
      } catch {
        // WebSocket may be closed
      }
    })

    // Handle stderr
    proc.stderr?.on('data', (data: Buffer) => {
      errorBuffer += data.toString()
    })

    // Handle process completion
    proc.on('close', (code) => {
      session.process = null

      if (hasError) return // Already sent error

      try {
        if (code === 0) {
          ws.send(JSON.stringify({ type: 'done', content: outputBuffer }))
        } else {
          ws.send(JSON.stringify({
            type: 'error',
            message: errorBuffer || `Process exited with code ${code}`
          }))
        }
      } catch {
        // WebSocket may be closed
      }
    })

    proc.on('error', (err) => {
      session.process = null
      hasError = true
      try {
        ws.send(JSON.stringify({
          type: 'error',
          message: `Failed to start ${agentConfig.name}: ${err.message}. Make sure '${agentConfig.command}' is installed and in your PATH.`
        }))
      } catch {
        // WebSocket may be closed
      }
    })

    // Send the prompt to stdin and close it - only for stdin mode
    if (agentConfig.promptMode === 'stdin') {
      proc.stdin?.write(fullPrompt, (err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'EPIPE') {
          console.error('Error writing to stdin:', err)
        }
        proc.stdin?.end()
      })
    }

  } catch (error) {
    try {
      ws.send(JSON.stringify({
        type: 'error',
        message: error instanceof Error ? error.message : 'Unknown error'
      }))
    } catch {
      // WebSocket may be closed
    }
  }
}

export async function cancelPrompt(ws: WebSocket): Promise<void> {
  const session = sessions.get(ws)
  if (!session) return

  if (session.type === 'acp') {
    // Kill the ACP process - it will need to be restarted for next prompt
    try {
      session.process.kill('SIGTERM')
    } catch {
      // Process may already be dead
    }
    sessions.delete(ws)
    ws.send(JSON.stringify({ type: 'cancelled', needsReconnect: true }))
  } else if (session.process) {
    session.process.kill('SIGTERM')
    session.process = null
    ws.send(JSON.stringify({ type: 'cancelled' }))
  }
}

export function closeSession(ws: WebSocket): void {
  const session = sessions.get(ws)
  if (session) {
    if (session.type === 'acp') {
      session.process.kill('SIGTERM')
    } else if (session.process) {
      session.process.kill('SIGTERM')
    }
    sessions.delete(ws)
  }
}

export function hasSession(ws: WebSocket): boolean {
  return sessions.has(ws)
}

// Set a config option for an ACP session
export async function setConfigOption(
  ws: WebSocket, 
  configId: string, 
  value: string
): Promise<void> {
  const session = sessions.get(ws)
  if (!session || session.type !== 'acp') {
    ws.send(JSON.stringify({ type: 'error', message: 'No ACP session active' }))
    return
  }

  try {
    // Call the ACP method to set config option
    const result = await (session.connection as { setSessionConfigOption?: (params: {
      sessionId: string
      configId: string
      value: string
    }) => Promise<{ configOptions: ConfigOption[] }> }).setSessionConfigOption?.({
      sessionId: session.sessionId,
      configId,
      value
    })

    if (result?.configOptions) {
      session.configOptions = result.configOptions
      ws.send(JSON.stringify({
        type: 'config_options_update',
        configOptions: result.configOptions
      }))
    }
  } catch (error) {
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to set config: ${error instanceof Error ? error.message : 'Unknown error'}`
    }))
  }
}

// Get current config options for a session
export function getConfigOptions(ws: WebSocket): ConfigOption[] {
  const session = sessions.get(ws)
  if (!session || session.type !== 'acp') {
    return []
  }
  return session.configOptions
}

// Types for file categorization
type FileBucket = 'must_review' | 'skim' | 'cosmetic'

interface FileCategory {
  path: string
  bucket: FileBucket
  reason: string
  reviewNote?: string
}

function normalizeCategory(row: Record<string, unknown>): FileCategory {
  const cat: FileCategory = {
    path: String(row.path ?? ''),
    bucket: (row.bucket as FileCategory['bucket']) ?? 'must_review',
    reason: String(row.reason ?? '')
  }
  const note = row.review_note ?? row.reviewNote
  if (typeof note === 'string' && note.trim()) cat.reviewNote = note.trim()
  return cat
}

// Run categorization via ACP (same binary as chat, e.g. codex-acp) so auth is consistent
async function categorizeViaAcp(
  config: AcpAgentConfig,
  prompt: string,
  files: string[],
  onProgress?: (charsReceived: number) => void
): Promise<FileCategory[]> {
  const proc = spawn(config.command, config.args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const input = Writable.toWeb(proc.stdin!) as WritableStream<Uint8Array>
  const output = Readable.toWeb(proc.stdout!) as ReadableStream<Uint8Array>
  let totalChars = 0
  const client = new CollectingAcpClient({
    onChunk: (chunk) => {
      totalChars += chunk.length
      onProgress?.(totalChars)
    }
  })
  const stream = acp.ndJsonStream(input, output)
  const connection = new acp.ClientSideConnection(() => client, stream)

  try {
    await connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } }
    })
    const sessionResult = await connection.newSession({ cwd: '/tmp', mcpServers: [] })
    const sessionId = sessionResult.sessionId

    await connection.prompt({
      sessionId,
      prompt: [{ type: 'text', text: prompt }]
    })

    const outputText = client.getOutput()
    const jsonMatch = outputText.match(/\[[\s\S]*\]/)
    if (!jsonMatch) throw new Error('No JSON array found in ACP response')
    const raw = JSON.parse(jsonMatch[0]) as Array<Record<string, unknown>>
    const categories = raw.map(normalizeCategory)
    const validBuckets = ['must_review', 'skim', 'cosmetic']
    for (const cat of categories) {
      if (!cat.path || !validBuckets.includes(cat.bucket)) {
        throw new Error(`Invalid category entry: ${JSON.stringify(cat)}`)
      }
    }
    const categorizedPaths = new Set(categories.map(c => c.path))
    for (const file of files) {
      if (!categorizedPaths.has(file)) {
        categories.push({ path: file, bucket: 'must_review', reason: 'Not categorized by AI - defaulting to must review' })
      }
    }
    return categories
  } finally {
    try { proc.kill('SIGTERM') } catch { /* ignore */ }
  }
}

// Categorize files using an AI agent
export async function categorizeFiles(
  agentId: string,
  diffContent: string,
  files: string[],
  prInfo: { owner: string; repo: string; number: number; title: string },
  onProgress?: (charsReceived: number) => void
): Promise<FileCategory[]> {
  const agentConfig = AGENTS[agentId]
  if (!agentConfig) {
    throw new Error(`Unknown agent: ${agentId}`)
  }

  // Build the prompt
  const prompt = `You are a code review assistant helping triage files in a GitHub Pull Request.

PR: ${prInfo.owner}/${prInfo.repo}#${prInfo.number}
Title: ${prInfo.title}

Here are the files changed in this PR:
${files.map(f => `- ${f}`).join('\n')}

Here is the full diff:

\`\`\`diff
${diffContent}
\`\`\`

Your task is to categorize each file into one of three buckets:

1. **must_review** - Important logic changes, security-sensitive code, complex algorithms, API changes, or anything that could introduce bugs or security issues
2. **skim** - Worth looking at but less critical - minor logic changes, configuration updates, simple refactors
3. **cosmetic** - Auto-generated code, formatting changes, type-only changes, import reorganization, or changes that are easily verified by the type checker

Respond with a JSON array where each object has:
- "path": the file path
- "bucket": one of "must_review", "skim", or "cosmetic"
- "reason": a brief explanation (1 sentence)
- "review_note": (only for must_review) one or two sentences to show above the file when reviewing: what to focus on or why it matters. Omit for skim/cosmetic.

IMPORTANT: Respond ONLY with the JSON array, no other text. Example:
[
  {"path": "src/auth.ts", "bucket": "must_review", "reason": "Security-sensitive authentication logic changes", "review_note": "Check that session handling and token validation are correct; look for any new code paths that could bypass auth."},
  {"path": "package.json", "bucket": "skim", "reason": "Dependency updates"},
  {"path": "src/types.ts", "bucket": "cosmetic", "reason": "Type definitions only"}
]`

  // Use ACP when user selected an ACP agent (e.g. codex-acp) so auth matches chat
  if (agentConfig.type === 'acp') {
    return categorizeViaAcp(agentConfig, prompt, files, onProgress)
  }

  return new Promise((resolve, reject) => {
    let cliConfig: CliAgentConfig | undefined = agentConfig.type === 'cli'
      ? (agentConfig as CliAgentConfig)
      : (AGENTS['claude-cli'] || AGENTS['codex-cli']) as CliAgentConfig | undefined

    // If prompt is large and selected CLI uses arg mode, prefer stdin mode to avoid ARG_MAX
    const argMaxSafe = 120_000
    if (prompt.length > argMaxSafe && cliConfig?.promptMode === 'arg') {
      const stdinConfig = (AGENTS['claude-cli'] || AGENTS['codex-cli']) as CliAgentConfig | undefined
      if (stdinConfig?.promptMode === 'stdin' && commandExists(stdinConfig.command)) {
        cliConfig = stdinConfig
      }
    }

    if (!cliConfig || cliConfig.type !== 'cli') {
      reject(new Error('No CLI agent available for categorization'))
      return
    }

    const args = [...cliConfig.args]
    if (cliConfig.promptMode === 'arg') {
      args.push(prompt)
    }

    const proc = spawn(cliConfig.command, args, {
      stdio: cliConfig.promptMode === 'stdin' ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']
    })

    let output = ''
    let errorOutput = ''

    proc.stdout?.on('data', (data: Buffer) => {
      output += data.toString()
      onProgress?.(output.length)
    })

    proc.stderr?.on('data', (data: Buffer) => {
      errorOutput += data.toString()
    })

    proc.on('close', (code) => {
      if (code !== 0) {
        const stderrTrim = errorOutput.trim()
        const stdoutTrim = output.trim()
        const msg = stderrTrim || stdoutTrim || `Process exited with code ${code}`
        const detail = [stderrTrim && `stderr: ${stderrTrim}`, stdoutTrim && `stdout: ${stdoutTrim}`].filter(Boolean).join('; ')
        if (detail) console.error(`Categorization failed (exit ${code}): ${detail.slice(0, 2000)}`)
        reject(new Error(msg.slice(0, 500)))
        return
      }

      try {
        // Parse the JSON response - try to extract JSON from the output
        const jsonMatch = output.match(/\[[\s\S]*\]/)
        if (!jsonMatch) {
          throw new Error('No JSON array found in response')
        }
        
        const raw = JSON.parse(jsonMatch[0]) as Array<Record<string, unknown>>
        const categories = raw.map(normalizeCategory)

        // Validate the response
        const validBuckets = ['must_review', 'skim', 'cosmetic']
        for (const cat of categories) {
          if (!cat.path || !validBuckets.includes(cat.bucket)) {
            throw new Error(`Invalid category entry: ${JSON.stringify(cat)}`)
          }
        }

        // Add any files that weren't categorized as "must_review" (safe default)
        const categorizedPaths = new Set(categories.map(c => c.path))
        for (const file of files) {
          if (!categorizedPaths.has(file)) {
            categories.push({
              path: file,
              bucket: 'must_review',
              reason: 'Not categorized by AI - defaulting to must review'
            })
          }
        }

        resolve(categories)
      } catch (parseError) {
        console.error('Failed to parse categorization response:', output)
        reject(new Error(`Failed to parse AI response: ${parseError instanceof Error ? parseError.message : 'Unknown error'}`))
      }
    })

    proc.on('error', (err) => {
      reject(new Error(`Failed to start ${cliConfig.command}: ${err.message}`))
    })

    // Send prompt via stdin if needed
    if (cliConfig.promptMode === 'stdin') {
      proc.stdin?.write(prompt, (err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'EPIPE') {
          console.error('Error writing to stdin:', err)
        }
        proc.stdin?.end()
      })

      proc.stdin?.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'EPIPE') {
          console.error('stdin error:', err)
        }
      })
    }
  })
}
