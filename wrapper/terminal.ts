import type { Register } from 'claude-code'
import { registerReviewer } from '../hooks/register.ts'
import { fingerprint, supported } from './launcher.ts'

type Pending = {
  id: string
  overlap: boolean
  publish?: (hash: string, fresh: () => boolean) => Promise<void>
}

export const register: Register = (on, options) => {
  const live = new Set<Pending>()

  // PermissionRequest has no tool_use_id. Keep a slot for *every* candidate,
  // including explicit asks, until the entire tool.call has unwound. The
  // on-disk slot is only a single-use latch. It carries no approval data.
  on('tool.call', async ($, e, next) => {
    if (!['Bash', 'Write', 'Edit', 'NotebookEdit'].includes(e.tool)) return next(e)
    const id = e.tool_use_id
    const slot: Pending = { id, overlap: live.size > 0 }
    for (const other of live) other.overlap = true
    live.add(slot)
    let path: string | undefined
    let published = false
    try {
      try {
        // Do this before opening a second slot. Even if that write fails,
        // the second prompt must not inherit an earlier grant.
        if (slot.overlap) await $.env.set('PCLAUDE_GRANT', undefined)
        const dir = await $.env.get('PCLAUDE_RUNTIME')
        const { promptId } = await $.session.info()
        // After Esc, Claude can cancel even fs.remove in the finally block.
        // A leftover slot belongs to that prompt only, never to its successor.
        if (dir && /^\/tmp\/pclaude\.[A-Za-z0-9]{12}$/.test(dir) && /^toolu_[\w-]+$/.test(id) &&
            promptId && /^[\w-]{1,128}$/.test(promptId)) {
          const name = dir + '/' + promptId + '.' + id
          const initial = await $.fs.write(name, '', { ifVersion: 0 })
          if (initial.isSet) {
            path = name
            slot.publish = async (hash, fresh) => {
              const session = await $.session.id()
              const current = await $.session.info()
              const valid = () => !slot.overlap && live.has(slot) && fresh() && !next.signal.aborted
              if (current.promptId !== promptId || !valid()) throw Error('ambiguous call')
              const grant = JSON.stringify({ session, promptId, id, hash, at: Date.now() })
              published = true
              const result = await $.env.set('PCLAUDE_GRANT', grant)
              if (result.deny || !valid()) {
                await $.env.set('PCLAUDE_GRANT', undefined)
                throw Error('stale call')
              }
            }
          }
        }
      } catch { /* No slot means native permissions. */ }
      return await next(e)
    } finally {
      if (published) {
        try { await $.env.set('PCLAUDE_GRANT', undefined) } catch {}
      }
      if (path) {
        try { await $.fs.remove(path) } catch {}
        try { await $.fs.remove(path + '.used') } catch {}
      }
      live.delete(slot)
    }
  })

  registerReviewer(on, options, (call, native, engine) => {
    if (call.approver !== 'person' || !supported(call, native, engine)) return
    const [slot] = live
    if (!slot?.publish || slot.overlap || slot.id !== call.tool_use_id) return
    const publish = slot.publish
    return async fresh => publish(await fingerprint(call.tool, call.input), fresh)
  })
}
