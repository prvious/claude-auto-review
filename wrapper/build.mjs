import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function run(cmd, options = {}) {
  const result = Bun.spawnSync(cmd, { stdout: 'inherit', stderr: 'inherit', ...options })
  if (!result.success) throw Error(`${cmd[0]} failed to build or package pclaude`)
}

// Older releases silently ignore --aot on "build --compile". Use the
// dedicated native compiler and pin a build-only fallback for older Bun hosts.
const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
mkdirSync(dist, { recursive: true })
const staging = mkdtempSync(join(dist, '.build-'))
try {
  const output = join(staging, 'pclaude')
  const compiler = Bun.semver.satisfies(Bun.version, '>=1.5.0')
    ? [process.execPath] : [process.execPath, 'x', 'bun@1.5.0']
  run([...compiler, 'compile', '--aot', '--trim', '--no-compile-function-source',
    '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig',
    'wrapper/cli.mjs', '--outfile', output], { cwd: root })
  if (process.platform === 'darwin') {
    // Sign before archiving so the checksum covers the exact executable users get.
    run(['codesign', '--force', '--sign', '-', '--timestamp=none', '--identifier', 'com.prvious.pclaude', output])
    run(['codesign', '--verify', '--strict', output])
  }
  if (process.argv.includes('--package')) {
    const name = `pclaude-${process.platform}-${process.arch}.tar.gz`
    const archive = join(staging, name)
    // Keep local account names and macOS extended attributes out of the download.
    const owner = process.platform === 'darwin'
      ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root']
      : ['--owner=0', '--group=0', '--numeric-owner']
    run(['tar', '-czf', name, '--format', 'ustar', ...owner, 'pclaude'], {
      cwd: staging, env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    const digest = new Bun.CryptoHasher('sha256').update(readFileSync(archive)).digest('hex')
    writeFileSync(archive + '.sha256', digest + '  ' + name + '\n')
    renameSync(archive, join(dist, name))
    renameSync(archive + '.sha256', join(dist, name + '.sha256'))
    console.log('Packaged dist/' + name + ' with SHA-256 ' + digest)
  }
  renameSync(output, join(dist, 'pclaude'))
} finally {
  rmSync(staging, { recursive: true, force: true })
}
