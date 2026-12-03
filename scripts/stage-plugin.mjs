import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Copy only the audited public surface, never dependencies or local research.
const args = process.argv.slice(2)
const isolated = args.length === 1 && args[0] === '--isolated-accounting'
if (args.length && !isolated) throw new Error('Usage: npm run stage:plugin -- [--isolated-accounting]')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
execFileSync(process.execPath, ['scripts/audit-public.mjs'], { cwd: root, stdio: 'inherit' })
const files = [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))]
  .filter(file => !isolated || (file !== 'adapters/pi.ts' && file !== 'test/pi-bridge.test.ts'))
const target = resolve(root, '.orca/plugin')
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
for (const file of files) {
  const source = resolve(root, file)
  const destination = resolve(target, file)
  mkdirSync(dirname(destination), { recursive: true })
  if (isolated && file === 'orca-plugin.json') {
    const manifest = JSON.parse(readFileSync(source, 'utf8'))
    manifest.main = 'src/worker-local.ts'
    writeFileSync(destination, JSON.stringify(manifest, null, 2) + '\n')
  } else {
    cpSync(source, destination)
  }
}
console.log(`Staged ${files.length} audited files in .orca/plugin.`)
