import { strict as assert } from 'node:assert'
import fs from 'node:fs'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { chooseReleaseVersion, publish, updateReleaseVersion } from './publish.mjs'

function fixture({ omitApp = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'photojig-release-test-'))
  const projectRoot = path.join(root, 'photojig')
  const websiteRoot = path.join(root, 'website')
  const downloads = path.join(websiteRoot, 'public/photojig')
  const built = path.join(projectRoot, 'src-tauri/target/release/bundle/dmg/PhotoJig_1.2.3_aarch64.dmg')
  const app = path.join(projectRoot, 'src-tauri/target/release/bundle/macos/PhotoJig.app')
  mkdirSync(path.join(projectRoot, 'src-tauri'), { recursive: true })
  mkdirSync(downloads, { recursive: true })
  writeFileSync(path.join(projectRoot, 'package.json'), JSON.stringify({ version: '1.2.3' }))
  writeFileSync(path.join(projectRoot, 'package-lock.json'), JSON.stringify({
    version: '1.2.3', packages: { '': { version: '1.2.3' }, 'node_modules/other': { version: '1.2.3' } },
  }))
  writeFileSync(path.join(projectRoot, 'src-tauri/tauri.conf.json'), JSON.stringify({ version: '1.2.3' }))
  writeFileSync(path.join(projectRoot, 'src-tauri/Cargo.toml'), '[package]\nname = "photojig"\nversion = "1.2.3"\n\n[dependencies]\n')
  writeFileSync(path.join(projectRoot, 'src-tauri/Cargo.lock'), '[[package]]\nname = "photojig"\nversion = "1.2.3"\n\n[[package]]\nname = "other"\nversion = "1.2.3"\n')
  writeFileSync(path.join(websiteRoot, 'package.json'), '{}')
  const env = {
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example (TEAMID)',
    APPLE_ID: 'test@example.invalid',
    APPLE_PASSWORD: 'dummy-password',
    APPLE_TEAM_ID: 'TEAMID',
    PHOTOJIG_NOTARY_PROFILE: 'test-profile',
  }
  const calls = []
  function run(program, args) {
    calls.push([program, ...args])
    if (program === 'rustc') return 'host: aarch64-apple-darwin\n'
    if (program === 'npm') {
      const bundles = args[args.indexOf('--bundles') + 1]?.split(',') ?? []
      if (bundles.includes('dmg')) {
        mkdirSync(path.dirname(built), { recursive: true })
        writeFileSync(built, 'new dmg')
      }
      if (bundles.includes('app') && !omitApp) mkdirSync(app, { recursive: true })
    }
    if (program === 'xcrun' && args[0] === 'stapler' && args[1] === 'validate' && args[2] === app && !existsSync(app)) throw new Error('App bundle does not exist')
    if (program === 'codesign' && args[0] === '-dv') return `Authority=${env.APPLE_SIGNING_IDENTITY}\n`
    if (program === 'xcrun' && args[0] === 'notarytool') return '{"status":"Accepted"}'
    return ''
  }
  return { root, projectRoot, websiteRoot, downloads, app, built, env, calls, run }
}

test('release prompt offers patch, other and no change, and preserves noninteractive behavior', async () => {
  const choose = (answers, interactive = true) => chooseReleaseVersion('1.2.3', {
    interactive,
    ask: async () => {
      assert.ok(answers.length, 'Unexpected prompt')
      return answers.shift()
    },
  })
  assert.equal(await choose(['p']), '1.2.4')
  assert.equal(await choose(['Y']), '1.2.4')
  assert.equal(await choose(['o', '2.0.0']), '2.0.0')
  assert.equal(await choose(['']), '1.2.3')
  assert.equal(await choose(['n']), '1.2.3')
  assert.equal(await choose([], false), '1.2.3')
  await assert.rejects(choose(['o', '1.2.3-beta']), /stable major.minor.patch/)
  await assert.rejects(choose(['unexpected']), /Invalid release version choice/)
})

test('version updates synchronize both manifests and lockfiles without changing other packages', () => {
  const f = fixture()
  try {
    const packagePath = path.join(f.projectRoot, 'package.json')
    chmodSync(packagePath, 0o644)
    const originalUmask = process.umask(0o077)
    try { updateReleaseVersion(f.projectRoot, '1.2.4') }
    finally { process.umask(originalUmask) }
    assert.equal(statSync(packagePath).mode & 0o777, 0o644)
    const read = (file) => readFileSync(path.join(f.projectRoot, file), 'utf8')
    assert.equal(JSON.parse(read('package.json')).version, '1.2.4')
    const lock = JSON.parse(read('package-lock.json'))
    assert.equal(lock.version, '1.2.4')
    assert.equal(lock.packages[''].version, '1.2.4')
    assert.equal(lock.packages['node_modules/other'].version, '1.2.3')
    assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, '1.2.4')
    assert.match(read('src-tauri/Cargo.toml'), /^version = "1\.2\.4"$/m)
    assert.match(read('src-tauri/Cargo.lock'), /name = "photojig"\nversion = "1\.2\.4"/)
    assert.match(read('src-tauri/Cargo.lock'), /name = "other"\nversion = "1\.2\.3"/)
    updateReleaseVersion(f.projectRoot, '1.2.4')
  } finally { rmSync(f.root, { recursive: true }) }
})

test('inconsistent lockfiles leave all versions unchanged', () => {
  const f = fixture()
  try {
    const lock = path.join(f.projectRoot, 'src-tauri/Cargo.lock')
    writeFileSync(lock, '[[package]]\nname = "photojig"\nversion = "1.2.2"\n')
    const original = readFileSync(path.join(f.projectRoot, 'package.json'), 'utf8')
    assert.throws(() => updateReleaseVersion(f.projectRoot, '1.2.4'), /Release versions must match/)
    assert.equal(readFileSync(path.join(f.projectRoot, 'package.json'), 'utf8'), original)
    assert.match(readFileSync(lock, 'utf8'), /version = "1\.2\.2"/)
  } finally { rmSync(f.root, { recursive: true }) }
})

test('a failed version write restores files already updated', () => {
  const f = fixture()
  const paths = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']
  const originals = paths.map((file) => readFileSync(path.join(f.projectRoot, file), 'utf8'))
  const rename = fs.renameSync
  let failed = false
  try {
    fs.renameSync = (from, to) => {
      if (!failed && to === path.join(f.projectRoot, 'src-tauri/tauri.conf.json')) {
        failed = true
        throw new Error('Simulated write failure')
      }
      return rename(from, to)
    }
    syncBuiltinESMExports()
    assert.throws(() => updateReleaseVersion(f.projectRoot, '1.2.4'), /Simulated write failure/)
    assert.deepEqual(paths.map((file) => readFileSync(path.join(f.projectRoot, file), 'utf8')), originals)
  } finally {
    fs.renameSync = rename
    syncBuiltinESMExports()
    rmSync(f.root, { recursive: true })
  }
})

test('publish copies only a verified notarized DMG to the website', () => {
  const f = fixture()
  try {
    writeFileSync(path.join(f.downloads, 'PhotoJig_1.2.2_aarch64.dmg'), 'old dmg')
    writeFileSync(path.join(f.downloads, 'PhotoJig_1.2.2_x64.dmg'), 'intel dmg')
    publish(f)
    assert.equal(readFileSync(path.join(f.downloads, 'PhotoJig_1.2.3_aarch64.dmg'), 'utf8'), 'new dmg')
    assert.equal(readFileSync(path.join(f.downloads, 'archive/PhotoJig_1.2.2_aarch64.dmg'), 'utf8'), 'old dmg')
    assert.equal(readFileSync(path.join(f.downloads, 'PhotoJig_1.2.2_x64.dmg'), 'utf8'), 'intel dmg')
    const appValidation = f.calls.findIndex(([program, action, step, target]) => program === 'xcrun' && action === 'stapler' && step === 'validate' && target === f.app)
    const submission = f.calls.findIndex(([program, action, step, target]) => program === 'xcrun' && action === 'notarytool' && step === 'submit' && target === f.built)
    assert.ok(appValidation >= 0 && submission > appValidation)
    assert.ok(f.calls.some(([program, action, step, target]) => program === 'xcrun' && action === 'stapler' && step === 'validate' && target === f.built))
    assert.ok(f.calls.some(([program]) => program === 'spctl'))
  } finally { rmSync(f.root, { recursive: true }) }
})

test('a missing app bundle stops publication before notarization', () => {
  const f = fixture({ omitApp: true })
  try {
    const current = path.join(f.downloads, 'PhotoJig_1.2.3_aarch64.dmg')
    writeFileSync(current, 'previous dmg')
    assert.throws(() => publish(f), /Build did not produce .*PhotoJig\.app/)
    assert.equal(readFileSync(current, 'utf8'), 'previous dmg')
    assert.ok(!f.calls.some(([program, action]) => program === 'xcrun' && action === 'notarytool'))
  } finally { rmSync(f.root, { recursive: true }) }
})

test('build, signing and notarization failures leave the previous download unchanged', () => {
  for (const failure of ['notary', 'invalid-notary', 'signature', 'build', 'stapler']) {
    const f = fixture()
    try {
      const current = path.join(f.downloads, 'PhotoJig_1.2.3_aarch64.dmg')
      writeFileSync(current, 'previous dmg')
      const run = (program, args, options) => {
        if (failure === 'build' && program === 'npm') throw new Error('Build failed')
        if (failure === 'signature' && program === 'codesign' && args[0] === '-dv') return 'Authority=Wrong identity\n'
        if (failure === 'notary' && program === 'xcrun' && args[0] === 'notarytool') return '{"status":"Rejected"}'
        if (failure === 'invalid-notary' && program === 'xcrun' && args[0] === 'notarytool') return 'not json'
        if (failure === 'stapler' && program === 'xcrun' && args[0] === 'stapler' && args[1] === 'staple') throw new Error('Stapling failed')
        return f.run(program, args, options)
      }
      assert.throws(() => publish({ ...f, run }), /Build failed|not signed|did not accept|notarization result|Stapling failed/)
      assert.equal(readFileSync(current, 'utf8'), 'previous dmg')
    } finally { rmSync(f.root, { recursive: true }) }
  }
})

test('publish rejects mismatched versions before building', () => {
  const f = fixture()
  try {
    writeFileSync(path.join(f.projectRoot, 'package.json'), JSON.stringify({ version: '1.2.4' }))
    assert.throws(() => publish(f), /same stable/)
    assert.equal(f.calls.length, 0)
  } finally { rmSync(f.root, { recursive: true }) }
})

test('publish refuses to replace a newer release or overwrite an archived download', () => {
  const f = fixture()
  try {
    const newer = path.join(f.downloads, 'PhotoJig_1.2.4_aarch64.dmg')
    writeFileSync(newer, 'newer dmg')
    assert.throws(() => publish(f), /newer .* release/)
    rmSync(newer)
    writeFileSync(path.join(f.downloads, 'PhotoJig_1.2.2_aarch64.dmg'), 'old dmg')
    mkdirSync(path.join(f.downloads, 'archive'))
    writeFileSync(path.join(f.downloads, 'archive/PhotoJig_1.2.2_aarch64.dmg'), 'archived dmg')
    assert.throws(() => publish(f), /archive already contains/)
    assert.equal(readFileSync(path.join(f.downloads, 'PhotoJig_1.2.2_aarch64.dmg'), 'utf8'), 'old dmg')
  } finally { rmSync(f.root, { recursive: true }) }
})
