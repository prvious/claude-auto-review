import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Permissions } from './permissions.mjs'

export function runStream(real, plugin, args, cleanup) {
  const child = spawn(real, ['--plugin-dir=' + plugin, ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
  const permissions = new Permissions(plugin)
  const limit = 8 * 1024 * 1024
  let review = true
  let sendingLargeFrame = false

  // Frame both directions. An injected reply must never split an SDK write,
  // even when the SDK is part way through sending a large user message.
  async function relay(source, target, host) {
    let chunks = [], bytes = 0, oversized = false
    for await (let chunk of source) {
      while (chunk.length) {
        const nl = chunk.indexOf(10)
        const end = nl === -1 ? chunk.length : nl + 1
        const part = chunk.subarray(0, end)
        chunk = chunk.subarray(end)
        chunks.push(part)
        bytes += part.length
        if (bytes > limit || oversized) {
          // Pass through large images without buffering the rest of the line.
          // A later init can start a fresh review after the frame is complete.
          permissions.reset()
          oversized = true
          if (host) sendingLargeFrame = true
        }
        if (nl === -1 && !oversized) break
        const raw = chunks.length === 1 ? part : Buffer.concat(chunks, bytes)
        chunks = []
        bytes = 0
        let output = raw
        let destination = target
        if (oversized) {
          if (nl !== -1) {
            oversized = false
            if (host) sendingLargeFrame = false
          }
        } else {
          let frame
          try { frame = JSON.parse(raw.toString('utf8')) } catch { permissions.reset() }
          if (host) permissions.fromHost(frame)
          else if ((review && !sendingLargeFrame) || frame?.subtype === 'ui_log') {
            let answer
            try { answer = permissions.fromClaude(frame) } catch { permissions.reset() }
            if (answer === null) continue
            if (answer) {
              destination = child.stdin
              output = JSON.stringify(answer) + '\n'
            }
          }
        }
        if (!destination.write(output)) await once(destination, 'drain')
      }
    }
    if (bytes) target.write(Buffer.concat(chunks, bytes))
    if (host) {
      review = false
      permissions.reset()
      child.stdin.end()
    }
  }

  function stop() {
    review = false
    permissions.reset()
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']
  for (const signal of signals) process.on(signal, () => {
    review = false
    permissions.reset()
    child.kill(signal)
  })
  process.stdout.on('error', stop)
  child.stdin.on('error', () => { review = false })
  child.on('error', error => {
    console.error('pclaude: could not launch Claude Code (' + error.code + ')')
    process.exitCode = error.code === 'ENOENT' ? 127 : 126
  })
  child.on('exit', () => process.stdin.destroy())
  relay(process.stdin, child.stdin, true).catch(stop)
  const done = relay(child.stdout, process.stdout, false).catch(stop)
  child.on('close', async (code, signal) => {
    process.stdin.destroy()
    await done
    cleanup()
    if (signal) {
      for (const name of signals) process.removeAllListeners(name)
      process.kill(process.pid, signal)
    } else process.exitCode ??= code ?? 1
  })
}
