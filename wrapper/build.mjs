import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
  const result = Bun.spawnSync([...compiler, 'compile', '--aot', '--trim', '--no-compile-function-source',
    '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig',
    'wrapper/cli.mjs', '--outfile', output], { cwd: root, stdout: 'inherit', stderr: 'inherit' })
  if (!result.success) throw Error('Bun AOT compilation failed')
  if (process.argv.includes('--package')) {
    const name = `pclaude-${process.platform}-${process.arch}.tar.gz`
    const archive = join(staging, name)
    // Keep local account names and macOS extended attributes out of the download.
    const owner = process.platform === 'darwin'
      ? ['--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root']
      : ['--owner=0', '--group=0', '--numeric-owner']
    const tar = Bun.spawnSync(['tar', '-czf', name, '--format', 'ustar', ...owner, 'pclaude'], {
      cwd: staging, env: { ...process.env, COPYFILE_DISABLE: '1' }, stderr: 'inherit',
    })
    if (!tar.success) throw Error('Unable to package pclaude')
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
