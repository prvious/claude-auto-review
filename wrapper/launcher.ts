import type { Register } from 'claude-code'
import { registerReviewer, type PrepareReview } from '../hooks/register.ts'

// A subagent can have its own permission mode. engine.mode describes the main loop.
export function supported(
  call: Parameters<PrepareReview>[0], native: Parameters<PrepareReview>[1], engine: Parameters<PrepareReview>[2],
) {
  if (engine.version !== '2.1.358' || engine.mode !== 'default' ||
      call.agentId !== undefined || !call.tool_use_id) return false
  if (!call.input || typeof call.input !== 'object' || Array.isArray(call.input)) return false
  const input = call.input as Record<string, unknown>
  if (call.tool === 'Bash') {
    return native.reason === 'This command requires approval' && typeof input.command === 'string' &&
      input.dangerouslyDisableSandbox !== true
  }
  if (!['Write', 'Edit', 'NotebookEdit'].includes(call.tool)) return false
  const path = call.tool === 'NotebookEdit' ? input.notebook_path : input.file_path
  return typeof path === 'string' &&
    native.reason === `Claude requested permissions to write to ${path}, but you haven't granted it yet.`
}

export async function fingerprint(tool: string, input: unknown) {
  // No command, file contents, owner text or reason goes into the signal.
  const data = new TextEncoder().encode(JSON.stringify([tool, input]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

const prepareReview: PrepareReview = (call, native, engine, log) => {
  if (call.approver !== 'host' || !supported(call, native, engine)) return
  return async fresh => {
    const hash = await fingerprint(call.tool, call.input)
    if (!fresh()) throw Error('stale review')
    log('pclaude/v1 ' + JSON.stringify({ id: call.tool_use_id, hash, at: Date.now() }))
  }
}

export const register: Register = (on, options) => registerReviewer(on, options, prepareReview)
