import { createHash } from 'node:crypto'

const PLUGIN = 'approval-reviewer'
const PREFIX = 'pclaude/v1 '
const MAX_CALLS = 256
const MAX_AGE_MS = 5_000
const record = x => typeof x === 'object' && x !== null && !Array.isArray(x)
const id = x => typeof x === 'string' && x.length > 0 && x.length <= 256

// Only the request shapes seen on the tested CLI. Pass new constraints,
// explicit decisions, other tools and nested calls through to the SDK.
const plain = new Set(['subtype', 'tool_name', 'display_name', 'input', 'description',
  'permission_suggestions', 'decision_reason', 'decision_reason_type', 'tool_use_id'])
function ordinaryRequest(frame) {
  const { request } = frame
  if (Object.keys(frame).some(k => !['type', 'request_id', 'request'].includes(k)) ||
      !record(request.input) || Object.keys(request).some(k => !plain.has(k)) ||
      !Array.isArray(request.permission_suggestions) || !request.permission_suggestions.length) return false
  if (request.tool_name === 'Bash') {
    return request.decision_reason_type === 'other' &&
      request.decision_reason === 'This command requires approval'
  }
  return ['Write', 'Edit', 'NotebookEdit'].includes(request.tool_name) &&
    request.decision_reason_type === undefined && request.decision_reason === undefined
}

// One instance per Claude process. No request waits for a late verdict.
// Once the SDK has seen a request, it alone can decide that request.
export class Permissions {
  #plugin
  #now
  #session
  #calls = new Map()
  #requests = new Map()

  constructor(plugin, now = Date.now) {
    this.#plugin = plugin
    this.#now = now
  }

  reset() {
    this.#session = undefined
    this.#calls.clear()
  }

  #remember(requestId, owner) {
    if (this.#requests.size >= MAX_CALLS) this.#requests.delete(this.#requests.keys().next().value)
    this.#requests.set(requestId, owner)
  }

  fromHost(frame) {
    if (frame?.type === 'user' || frame?.type === 'control_cancel_request' ||
        (frame?.type === 'control_request' &&
        ['initialize', 'interrupt', 'set_permission_mode', 'apply_flag_settings'].includes(frame.request?.subtype))) {
      this.reset()
    }
  }

  // undefined means relay the original bytes, null consumes a private frame.
  // A control response is sent only to Claude, never to the SDK's stdout.
  fromClaude(frame) {
    if (!record(frame)) return
    const { type, subtype, session_id: session, request_id: requestId } = frame
    if (type === 'system' && subtype === 'init') {
      this.reset()
      const plugins = Array.isArray(frame.plugins) && frame.plugins.filter(p => p?.name === PLUGIN)
      if (id(session) && frame.permissionMode === 'default' && frame.claude_code_version === '2.1.358' &&
          plugins.length === 1 && plugins[0].source === PLUGIN + '@inline' && plugins[0].path === this.#plugin) {
        this.#session = session
      }
      return
    }
    if (type === 'result' || (type === 'system' && subtype === 'status' && frame.permissionMode)) {
      this.reset()
      return
    }
    if (type === 'system' && subtype === 'ui_log' && frame.plugin === PLUGIN &&
        typeof frame.text === 'string' && frame.text.startsWith(PREFIX)) {
      if (this.#session && session === this.#session && frame.text.length <= 512) {
        let signal
        try { signal = JSON.parse(frame.text.slice(PREFIX.length)) } catch { return null }
        const call = this.#calls.get(signal?.id)
        if (call && !call.signal && Number.isSafeInteger(signal.at) &&
            typeof signal.hash === 'string' && /^[a-f0-9]{64}$/.test(signal.hash)) {
          call.signal = signal
        } else if (call) this.#calls.set(signal.id, null)
      }
      return null
    }
    if (type === 'control_cancel_request' && id(requestId)) {
      const owner = this.#requests.get(requestId)
      if (owner === 'wrapper' || owner === 'cancelled') return null
      this.#remember(requestId, 'cancelled')
      return
    }
    if (this.#session && session === this.#session && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (type === 'assistant' && block?.type === 'tool_use' && id(block.id)) {
          if (this.#calls.has(block.id)) this.#calls.set(block.id, null)
          else if (this.#calls.size < MAX_CALLS && frame.parent_tool_use_id === null && frame.agent_id === undefined) {
            this.#calls.set(block.id, { tool: block.name })
          }
        }
        if (type === 'user' && block?.type === 'tool_result' && this.#calls.has(block.tool_use_id)) {
          this.#calls.set(block.tool_use_id, null)
        }
      }
    }
    if (type !== 'control_request' || frame.request?.subtype !== 'can_use_tool') return
    const { request } = frame
    const call = this.#calls.get(request.tool_use_id)
    if (call) this.#calls.set(request.tool_use_id, null)
    if (!id(requestId)) return
    if (this.#requests.has(requestId)) return null
    this.#remember(requestId, 'sdk')
    if (!call?.signal || call.tool !== request.tool_name || !ordinaryRequest(frame)) return
    const age = this.#now() - call.signal.at
    if (age < 0 || age > MAX_AGE_MS) return
    const hash = createHash('sha256').update(JSON.stringify([request.tool_name, request.input])).digest('hex')
    if (hash !== call.signal.hash) return
    this.#requests.set(requestId, 'wrapper')
    return { type: 'control_response', response: {
      subtype: 'success', request_id: requestId,
      response: { behavior: 'allow', toolUseID: request.tool_use_id },
    } }
  }
}
