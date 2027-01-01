// A local Claude stand-in. Only append a literal byte, never execute inputs.
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setImmediate } from 'node:timers/promises'

const args = process.argv.slice(2)
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
const { CASE } = process.env
if (CASE === 'signal') {
  emit({ ready: true })
  process.stdin.resume()
} else if (CASE === 'echo') {
  process.stdin.pipe(process.stdout)
  process.stderr.write('stderr intact')
  process.exitCode = 23
} else if (CASE === 'allowed' || CASE === 'fallback' || CASE === 'denied') {
  const { init, assistant, ask } = JSON.parse(readFileSync(new URL('permission.json', import.meta.url)))
  init.plugins[0].path = args[0].slice('--plugin-dir='.length)
  const { tool_name, input, tool_use_id: id } = ask.request
  const hash = createHash('sha256').update(JSON.stringify([tool_name, input])).digest('hex')
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line)
    if (frame.type === 'user') {
      emit(init)
      emit(assistant)
      if (CASE === 'denied') {
        emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true }] } })
        emit({ type: 'result', subtype: 'success', result: 'blocked' })
        break
      }
      const signal = { type: 'system', subtype: 'ui_log', plugin: 'approval-reviewer', session_id: init.session_id,
        text: 'pclaude/v1 ' + JSON.stringify({ id, hash, at: Date.now() }) }
      if (CASE === 'allowed') emit(signal)
      const request = JSON.stringify(ask)
      process.stdout.write(request.slice(0, 12))
      await setImmediate()
      process.stdout.write(request.slice(12) + '\r\n')
      if (CASE === 'fallback') emit(signal)
      emit(ask)
      continue
    }
    if (frame.type === 'control_response') {
      const { response } = frame
      if (response.request_id !== ask.request_id) process.exit(42)
      if (response.response.behavior === 'allow') appendFileSync('marker', 'x')
      emit({ type: 'result', result: response.response.behavior })
      break
    }
  }
  process.stdin.destroy()
} else {
  emit({ args, cwd: process.cwd(), env: process.env.EXAMPLE, stdin: readFileSync(0, 'utf8') })
}
