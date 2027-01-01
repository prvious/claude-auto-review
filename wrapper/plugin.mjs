import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import manifest from '../.claude-plugin/plugin.json' with { type: 'text' }
import policy from '../hooks/policy.ts' with { type: 'text' }
import register from '../hooks/register.ts' with { type: 'text' }
import reviewer from '../hooks/reviewer.ts' with { type: 'text' }
import workspace from '../hooks/workspace.ts' with { type: 'text' }
import launcher from './launcher.ts' with { type: 'text' }
import terminal from './terminal.ts' with { type: 'text' }

// Claude loads the mod in its own runtime. Embed the exact source files as
// data, then give Claude a private, real path for --plugin-dir.
function hooks(interactive) {
  if (!interactive) return { modules: ['../wrapper/launcher.ts'] }
  const executable = "'" + process.execPath.replaceAll("'", "'\\''") + "'"
  const command = { type: 'command', command: executable + ' --pclaude-hook', timeout: 3 }
  return {
    modules: ['../wrapper/terminal.ts'],
    hooks: {
      PermissionRequest: [{ matcher: '^(Bash|Write|Edit|NotebookEdit)$', hooks: [command] }],
      SessionEnd: [{ hooks: [command] }],
    },
  }
}

function contents(interactive) {
  return {
    '.claude-plugin': { 'plugin.json': manifest },
    hooks: {
      'hooks.json': JSON.stringify(hooks(interactive)),
      'policy.ts': policy, 'register.ts': register, 'reviewer.ts': reviewer, 'workspace.ts': workspace,
    },
    wrapper: interactive ? { 'launcher.ts': launcher, 'terminal.ts': terminal } : { 'launcher.ts': launcher },
  }
}

export function createPlugin(interactive) {
  const runtime = mkdtempSync('/tmp/pclaude.' + randomBytes(3).toString('hex'))
  try {
    const plugin = realpathSync(runtime) + (interactive ? '/terminal' : '/approval-reviewer')
    mkdirSync(plugin)
    for (const [dir, files] of Object.entries(contents(interactive))) {
      const path = plugin + '/' + dir
      mkdirSync(path)
      for (const [name, source] of Object.entries(files)) writeFileSync(path + '/' + name, source)
    }
    return { runtime, plugin }
  } catch (error) {
    rmSync(runtime, { recursive: true, force: true })
    throw error
  }
}

// SessionEnd runs in a separate process. Only remove known generated files
// and empty directories under its runtime path. Don't follow symlinks.
function removeGenerated(dir, entries) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return
  for (const [name, entry] of Object.entries(entries)) {
    const path = dir + '/' + name
    if (typeof entry === 'object') removeGenerated(path, entry)
    else if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) unlinkSync(path)
  }
  if (readdirSync(dir).length === 0) rmdirSync(dir)
}

export function removeTerminalPlugin(runtime) {
  const files = contents(true)
  // Claude adds editor type declarations when it loads the inline mod.
  const declarations = { 'index.d.ts': true }
  files['tsconfig.json'] = true
  files['.claude-plugin'].types = {
    '.gitignore': true, 'tsconfig.json': true,
    'claude-code': declarations, 'claude-code-mcp': declarations, 'claude-code-tools': declarations,
  }
  removeGenerated(runtime + '/terminal', files)
}
