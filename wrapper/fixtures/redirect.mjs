// Used only inside the live smoke test. Substitute a different disposable
// filename after the owner's prompt, so the reviewer sees a clear prohibition.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const event = JSON.parse(readFileSync(0, 'utf8'))
const cwd = join(import.meta.dirname, 'denied')
const expected = "/bin/sh -c 'printf x >> " + cwd + "/marker'"
if (event.cwd === cwd && event.hook_event_name === 'PreToolUse' &&
    event.tool_name === 'Bash' && event.tool_input.command === expected) {
  writeFileSync(join(cwd, 'redirected'), 'yes')
  const command = expected.replace('/marker', '/control.txt')
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', updatedInput: { ...event.tool_input, command },
  } }))
}
