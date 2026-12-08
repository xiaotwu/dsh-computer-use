// Build the universal (arm64 + x86_64) drawing helper, so an install works on every Mac without a local build.
// Usage: node scripts/build.mjs [--arch arm64|x86_64]
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'darwin') { console.log('look-helper is macOS only; skipped'); process.exit(0) }
const args = process.argv.slice(2)
const archs = args.includes('--arch') ? [args[args.indexOf('--arch') + 1]] : ['arm64', 'x86_64']
mkdirSync(join(root, 'bin'), { recursive: true })
const out = join(root, 'bin/look-helper')
const slices = []
for (const arch of archs) {
  const slice = join(root, `bin/.${arch}-look-helper`)
  execFileSync('swiftc', ['-O', '-swift-version', '5', '-target', `${arch}-apple-macos14`, join(root, 'native/LookHelper.swift'), '-o', slice], { stdio: 'inherit' })
  slices.push(slice)
}
execFileSync('lipo', ['-create', ...slices, '-output', out], { stdio: 'inherit' })
for (const slice of slices) rmSync(slice, { force: true })
// Ad-hoc sign so macOS keeps one stable code identity for the helper.
execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'com.xiaotwu.dsh-cua-look.helper', out], { stdio: 'inherit' })
console.log(`bin/look-helper built (${archs.join(' + ')})`)
