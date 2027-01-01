import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync } from 'node:fs'
import { removeTerminalPlugin } from './plugin.mjs'

function emptySlot(file) {
  const stat = lstatSync(file)
  return stat.isFile() && stat.size === 0 && stat.uid === process.getuid()
}

// A classic command hook runs only in the interactive launcher. No output
// leaves the Claude dialog in charge, including on malformed input or I/O errors.
function respond(event, dir, grant) {
  if (!dir || !/^\/tmp\/pclaude\.[A-Za-z0-9]{12}$/.test(dir)) return
  const info = lstatSync(dir)
  if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid()) return
  if (event.hook_event_name === 'SessionEnd') {
    for (const name of readdirSync(dir)) {
      if (/^[\w-]{1,128}\.toolu_[\w-]+(?:\.used)?$/.test(name) && emptySlot(dir + '/' + name)) {
        unlinkSync(dir + '/' + name)
      }
    }
    if (event.reason === 'clear' || event.reason === 'resume') return
    removeTerminalPlugin(dir)
    return rmdirSync(dir)
  }
  if (!grant || grant.length > 1024 || event.hook_event_name !== 'PermissionRequest' ||
      event.permission_mode !== 'default' || event.agent_id !== undefined ||
      event.requires_user_interaction !== undefined || event.server_policy_ask_only !== undefined ||
      event.decision_reason_type !== undefined ||
      !['Bash', 'Edit', 'Write', 'NotebookEdit'].includes(event.tool_name) ||
      !Array.isArray(event.permission_suggestions) || !event.permission_suggestions.length) return

  const { session, promptId, id, hash, at } = JSON.parse(grant)
  if (!session || session !== event.session_id || typeof promptId !== 'string' ||
      !/^[\w-]{1,128}$/.test(promptId) || promptId !== event.prompt_id ||
      typeof id !== 'string' || !/^toolu_[\w-]+$/.test(id) ||
      (event.tool_use_id !== undefined && event.tool_use_id !== id)) return
  const name = promptId + '.' + id
  const slots = () => readdirSync(dir).filter(entry => entry.startsWith(promptId + '.'))
  const entries = slots()
  if (entries.length !== 1 || entries[0] !== name) return
  // Claim even a mismatching input. A second prompt cannot reuse the grant.
  const file = dir + '/' + name
  renameSync(file, file + '.used')
  if (!emptySlot(file + '.used')) return
  const data = JSON.stringify([event.tool_name, event.tool_input])
  if (hash !== createHash('sha256').update(data).digest('hex')) return
  const age = Date.now() - at
  if (!Number.isSafeInteger(at) || age < 0 || age > 5000 || slots().length !== 1) return
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }
}

export function runTerminalHook() {
  try {
    const { PCLAUDE_RUNTIME, PCLAUDE_GRANT } = process.env
    const output = respond(JSON.parse(readFileSync(0, 'utf8')), PCLAUDE_RUNTIME, PCLAUDE_GRANT)
    if (output) process.stdout.write(JSON.stringify(output))
  } catch {}
}
