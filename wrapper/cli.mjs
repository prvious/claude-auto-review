import { accessSync, constants, rmSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { isatty } from 'node:tty'
import { createPlugin } from './plugin.mjs'
import { unmanaged } from './policy.mjs'
import { runStream } from './stream.mjs'
import { runTerminalHook } from './terminal.mjs'

const commands = new Set([
  'auth', 'plugin', 'plugins', 'mcp', 'agents', 'attach', 'auto-mode', 'doctor', 'gateway',
  'import', 'install', 'logs', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'kill',
  'ultrareview', 'update', 'upgrade', 'accept-program',
])
const passthrough = new Set(['-v', '--version', '-h', '--help', '--bare', '--safe-mode',
  '--dangerously-skip-permissions', '--permission-prompts=none'])
const print = new Set(['-p', '--print', '--background', '--bg', '--desktop'])
const flags = new Set(['--input-format', '--output-format', '--permission-prompt-tool', '--permission-mode'])

function target(args) {
  if (commands.has(args[0])) return
  const options = new Map()
  let interactive = isatty(0) && isatty(1)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') break
    if (passthrough.has(arg)) return
    const eq = arg.indexOf('=')
    const flag = eq < 0 ? arg : arg.slice(0, eq)
    if (print.has(flag)) interactive = false
    if (flags.has(flag)) options.set(flag, eq < 0 ? args[++i] : arg.slice(eq + 1))
  }
  const input = options.get('--input-format')
  const output = options.get('--output-format')
  const permissions = options.get('--permission-prompt-tool')
  if (process.env.CLAUDE_CODE_ENTRYPOINT === 't3-code' && process.env.CLAUDE_AGENT_SDK_VERSION === '0.3.326' &&
      input === 'stream-json' && output === 'stream-json' && permissions === 'stdio' &&
      options.get('--permission-mode') === 'default') return 't3'
  if (interactive && !input && !output && !permissions) return 'terminal'
}

function findClaude() {
  const exe = process.env.PCLAUDE_CLAUDE || Bun.which('claude')
  if (exe) {
    try {
      const real = statSync(exe, { bigint: true })
      const self = statSync(process.execPath, { bigint: true })
      if (real.dev === self.dev && real.ino === self.ino) {
        console.error('pclaude: the Claude executable points back to pclaude.')
        process.exit(126)
      }
      accessSync(exe, constants.X_OK)
      if (real.isFile()) return resolve(exe)
    } catch {}
  }
  console.error('pclaude: cannot find Claude Code. Set PCLAUDE_CLAUDE to its executable path.')
  process.exit(127)
}

function main(args) {
  if (args.length === 1 && args[0] === '--pclaude-hook') return runTerminalHook()
  const real = findClaude()
  // Replace this process for the terminal, capability probes and other CLI
  // invocations. Only the supervised T3 stream needs a parent process.
  const exec = () => process.execve(real, [real, ...args], process.env)
  const mode = target(args)
  if (!mode) return exec()
  if (mode === 't3' && !unmanaged()) {
    console.error('pclaude: could not verify an unmanaged T3 server. Using stock Claude.')
    return exec()
  }

  let session
  try {
    session = createPlugin(mode === 'terminal')
  } catch {
    console.error('pclaude: could not prepare the session plugin. Using stock Claude.')
    return exec()
  }
  const { runtime, plugin } = session
  const cleanup = () => rmSync(runtime, { recursive: true, force: true })
  if (mode === 't3') return runStream(real, plugin, args, cleanup)
  delete process.env.PCLAUDE_GRANT
  process.env.PCLAUDE_RUNTIME = runtime
  try {
    process.execve(real, [real, '--plugin-dir=' + plugin, ...args], process.env)
  } finally {
    // On success the classic SessionEnd hook owns cleanup.
    cleanup()
  }
}

main(process.argv.slice(2))
