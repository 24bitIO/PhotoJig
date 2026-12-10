import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { gt, inc, valid } from 'semver'

const scriptPath = fileURLToPath(import.meta.url)
const defaultRoot = path.resolve(path.dirname(scriptPath), '..')

function stableVersion(version) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) && valid(version) === version
}

export async function chooseReleaseVersion(current, { interactive, ask }) {
  if (!stableVersion(current)) throw new Error(`Invalid current release version: ${current}`)
  if (!interactive) {
    console.log(`No interactive terminal; publishing version ${current}.`)
    return current
  }
  const patch = inc(current, 'patch')
  if (!patch) throw new Error(`Cannot increment release version ${current}.`)
  const choice = (await ask(`Release version: [p]atch ${patch}, [o]ther, or [N]o change? `)).trim().toLowerCase()
  if (choice === '' || choice === 'n') return current
  if (choice === 'p' || choice === 'y') return patch
  if (choice === 'o') {
    const version = (await ask('Enter release version (for example, 0.2.0): ')).trim()
    if (stableVersion(version)) return version
    throw new Error(`Expected a stable major.minor.patch version, received: ${version}`)
  }
  throw new Error(`Invalid release version choice: ${choice}`)
}

export function updateReleaseVersion(projectRoot, target) {
  if (!stableVersion(target)) throw new Error(`Invalid release version: ${target}`)
  const paths = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']
  const files = paths.map((name) => {
    const file = path.join(projectRoot, name)
    return { file, original: readFileSync(file, 'utf8'), mode: statSync(file).mode & 0o777 }
  })
  const [pkgFile, npmLockFile, configFile, cargoFile, cargoLockFile] = files
  const pkg = JSON.parse(pkgFile.original)
  const npmLock = JSON.parse(npmLockFile.original)
  const config = JSON.parse(configFile.original)
  const cargoPackage = cargoFile.original.match(/^\[package\]([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1]
  const cargoVersion = cargoPackage?.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
  const lockVersion = cargoLockFile.original.match(/^\[\[package\]\]\r?\nname = "photojig"\r?\nversion = "([^"]+)"/m)?.[1]
  const current = config.version
  if (!stableVersion(current) || pkg.version !== current || npmLock.version !== current ||
      npmLock.packages?.['']?.version !== current || cargoVersion !== current || lockVersion !== current) {
    throw new Error('Release versions must match in package.json, package-lock.json, tauri.conf.json, Cargo.toml and Cargo.lock.')
  }
  if (target === current) return

  pkg.version = target
  npmLock.version = target
  npmLock.packages[''].version = target
  pkgFile.updated = `${JSON.stringify(pkg, null, 2)}\n`
  npmLockFile.updated = `${JSON.stringify(npmLock, null, 2)}\n`
  const replaceVersion = (_, prefix, suffix) => `${prefix}${target}${suffix}`
  configFile.updated = configFile.original.replace(/("version"\s*:\s*")[^"]+(")/, replaceVersion)
  cargoFile.updated = cargoFile.original.replace(/^(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, replaceVersion)
  cargoLockFile.updated = cargoLockFile.original.replace(/^(\[\[package\]\]\r?\nname = "photojig"\r?\nversion = ")[^"]+(")/m, replaceVersion)
  if (files.some((file) => !file.updated || file.updated === file.original) || JSON.parse(configFile.updated).version !== target) {
    throw new Error('Could not update every release version; no files were changed.')
  }

  const staged = []
  const committed = []
  let failure
  const recoveryErrors = []
  try {
    for (const [index, file] of files.entries()) {
      const directory = mkdtempSync(path.join(path.dirname(file.file), '.photojig-version-'))
      const stage = { ...file, directory, next: path.join(directory, `next-${index}`), backup: path.join(directory, `backup-${index}`) }
      staged.push(stage)
      writeFileSync(stage.next, stage.updated, { mode: stage.mode })
      writeFileSync(stage.backup, stage.original, { mode: stage.mode })
      chmodSync(stage.next, stage.mode)
      chmodSync(stage.backup, stage.mode)
    }
    for (const stage of staged) {
      if (readFileSync(stage.file, 'utf8') !== stage.original) throw new Error(`Version file changed while preparing: ${stage.file}`)
    }
    for (const stage of staged) {
      renameSync(stage.next, stage.file)
      committed.push(stage)
    }
  } catch (error) {
    failure = error
    for (const stage of committed.reverse()) {
      try { renameSync(stage.backup, stage.file) }
      catch (recoveryError) { recoveryErrors.push(`Could not restore ${stage.file}: ${String(recoveryError)}; backup retained at ${stage.backup}`) }
    }
  } finally {
    for (const stage of staged) {
      if (recoveryErrors.some((error) => error.includes(stage.backup))) continue
      try { rmSync(stage.directory, { recursive: true }) }
      catch (cleanupError) { recoveryErrors.push(`Could not remove ${stage.directory}: ${String(cleanupError)}`) }
    }
  }
  if (failure || recoveryErrors.length) {
    throw new Error([failure && `Version update failed: ${String(failure)}`, ...recoveryErrors].filter(Boolean).join('\n'))
  }
}

function command(program, args, { cwd, env, output = 'inherit' }) {
  const stdio = output === 'capture' ? 'pipe' : output === 'notary' ? ['inherit', 'pipe', 'inherit'] : 'inherit'
  const result = spawnSync(program, args, { cwd, env, stdio, encoding: 'utf8' })
  if (result.error) throw new Error(`Could not run ${program}: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = output === 'capture' ? `: ${(result.stderr || result.stdout || '').trim()}` : ''
    throw new Error(`${program} failed (exit ${result.status ?? 'unknown'})${detail}`)
  }
  return `${result.stdout || ''}${output === 'capture' ? result.stderr || '' : ''}`
}

function requireCredentials(env) {
  if (!env.APPLE_SIGNING_IDENTITY?.startsWith('Developer ID Application: ')) {
    throw new Error('APPLE_SIGNING_IDENTITY must be a Developer ID Application identity.')
  }
  const appleId = env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID
  const apiKey = env.APPLE_API_KEY && env.APPLE_API_ISSUER && env.APPLE_API_KEY_PATH
  if (!appleId && !apiKey) {
    throw new Error('Apple ID notarization credentials or App Store Connect API credentials are required.')
  }
}

export function publish({ projectRoot, websiteRoot, env, run = command }) {
  requireCredentials(env)
  const config = JSON.parse(readFileSync(path.join(projectRoot, 'src-tauri/tauri.conf.json'), 'utf8'))
  const pkg = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  const cargo = readFileSync(path.join(projectRoot, 'src-tauri/Cargo.toml'), 'utf8')
  const cargoPackage = cargo.match(/^\[package\]([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1]
  const cargoVersion = cargoPackage?.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
  const version = config.version
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
      version !== pkg.version || version !== cargoVersion) {
    throw new Error('Use the same stable major.minor.patch version in package.json, Cargo.toml and tauri.conf.json.')
  }
  const publicDir = path.join(websiteRoot, 'public')
  if (!existsSync(path.join(websiteRoot, 'package.json')) || !existsSync(publicDir) || !statSync(publicDir).isDirectory()) {
    throw new Error(`Website root does not contain package.json and a public directory: ${websiteRoot}`)
  }
  const options = { cwd: projectRoot, env }
  const rustHost = run('rustc', ['-vV'], { ...options, output: 'capture' }).match(/^host: (aarch64|x86_64)-apple-darwin$/m)?.[1]
  if (!rustHost) throw new Error('Publishing requires a macOS Rust toolchain for Apple Silicon or Intel.')
  const arch = rustHost === 'aarch64' ? 'aarch64' : 'x64'
  const name = `PhotoJig_${version}_${arch}.dmg`
  const downloads = path.join(publicDir, 'photojig')
  const archive = path.join(downloads, 'archive')
  const previous = existsSync(downloads)
    ? readdirSync(downloads, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => ({ name: entry.name, match: entry.name.match(/^PhotoJig_(\d+\.\d+\.\d+)_(aarch64|x64)\.dmg$/) }))
      .filter((entry) => entry.match && entry.match[2] === arch && entry.name !== name)
    : []
  for (const entry of previous) {
    if (gt(entry.match[1], version)) throw new Error(`A newer ${arch} release already exists: ${entry.name}`)
    if (existsSync(path.join(archive, entry.name))) throw new Error(`Cannot archive ${entry.name}: the archive already contains a file with that name.`)
  }
  const targetDir = env.CARGO_TARGET_DIR
    ? path.resolve(projectRoot, 'src-tauri', env.CARGO_TARGET_DIR)
    : path.join(projectRoot, 'src-tauri', 'target')
  const dmg = path.join(targetDir, 'release/bundle/dmg', name)
  const app = path.join(targetDir, 'release/bundle/macos/PhotoJig.app')

  run('npm', ['run', 'build', '--', '--bundles', 'app,dmg'], options)
  if (!existsSync(dmg)) throw new Error(`Build did not produce ${dmg}.`)
  if (!existsSync(app)) throw new Error(`Build did not produce ${app}.`)
  run('codesign', ['--verify', '--verbose=2', dmg], options)
  const signature = run('codesign', ['-dv', '--verbose=2', dmg], { ...options, output: 'capture' })
  if (!signature.split(/\r?\n/).includes(`Authority=${env.APPLE_SIGNING_IDENTITY}`)) {
    throw new Error('The DMG was not signed with the requested Developer ID Application identity.')
  }
  run('xcrun', ['stapler', 'validate', app], options)

  let notaryCredentials
  if (env.PHOTOJIG_NOTARY_PROFILE) {
    notaryCredentials = ['--keychain-profile', env.PHOTOJIG_NOTARY_PROFILE]
  } else if (env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID) {
    console.log('Apple will request your app-specific password again to notarize the DMG.')
    notaryCredentials = ['--apple-id', env.APPLE_ID, '--team-id', env.APPLE_TEAM_ID]
  } else {
    notaryCredentials = ['--key', env.APPLE_API_KEY_PATH, '--key-id', env.APPLE_API_KEY, '--issuer', env.APPLE_API_ISSUER]
  }
  const result = run('xcrun', ['notarytool', 'submit', dmg, ...notaryCredentials, '--wait', '--output-format', 'json'], { ...options, output: 'notary' })
  let status
  try { status = JSON.parse(result).status } catch { throw new Error('Could not read the notarization result from Apple.') }
  if (status !== 'Accepted') throw new Error(`Apple did not accept the DMG for notarization: ${status ?? 'unknown status'}.`)
  run('xcrun', ['stapler', 'staple', dmg], options)
  run('xcrun', ['stapler', 'validate', dmg], options)
  run('codesign', ['--verify', '--verbose=2', dmg], options)
  run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '-v', dmg], options)

  mkdirSync(downloads, { recursive: true })
  const staging = mkdtempSync(path.join(downloads, '.photojig-publish-'))
  let stagingError
  try {
    const staged = path.join(staging, name)
    copyFileSync(dmg, staged)
    renameSync(staged, path.join(downloads, name))
  } catch (error) {
    stagingError = error
    throw error
  } finally {
    try { rmSync(staging, { recursive: true }) }
    catch (error) {
      if (stagingError) throw new AggregateError([stagingError, error], `Publishing failed (${String(stagingError)}), and staging cleanup failed (${String(error)}).`)
      throw new Error(`The DMG was copied, but staging cleanup failed: ${String(error)}`)
    }
  }
  if (previous.length) {
    try {
      mkdirSync(archive, { recursive: true })
      for (const entry of previous) {
        const old = path.join(downloads, entry.name)
        linkSync(old, path.join(archive, entry.name))
        unlinkSync(old)
      }
    } catch (error) {
      throw new Error(`The new DMG was copied, but older downloads could not all be archived: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  console.log(`Copied ${name} to ${downloads}. Rebuild and deploy the website to publish it.`)
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('Publishing a DMG requires macOS.')
  const env = process.env
  const appleId = env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID
  const apiKey = env.APPLE_API_KEY && env.APPLE_API_ISSUER && env.APPLE_API_KEY_PATH
  if (!env.APPLE_SIGNING_IDENTITY || (!appleId && !apiKey)) {
    const wrapper = path.join(homedir(), '.local/bin/tauri-notarize')
    if (!existsSync(wrapper)) throw new Error('Set Apple signing/notarization environment variables or install ~/.local/bin/tauri-notarize.')
    const result = spawnSync(wrapper, [process.execPath, scriptPath], { stdio: 'inherit', env })
    if (result.error) throw new Error(`Could not run ${wrapper}: ${result.error.message}`)
    if (result.status !== 0) throw new Error(`Notarization wrapper failed (exit ${result.status ?? 'unknown'}).`)
    return
  }
  requireCredentials(env)
  const websiteRoot = path.resolve(env.PHOTOJIG_WEBSITE_ROOT || path.join(defaultRoot, '../studiotech.uk'))
  const config = JSON.parse(readFileSync(path.join(defaultRoot, 'src-tauri/tauri.conf.json'), 'utf8'))
  const interactive = Boolean(process.stdin.isTTY)
  const prompt = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined
  const controller = new AbortController()
  prompt?.on('SIGINT', () => controller.abort())
  prompt?.once('close', () => controller.abort())
  let version
  try {
    version = await chooseReleaseVersion(config.version, {
      interactive,
      ask: (question) => prompt.question(question, { signal: controller.signal }),
    })
  } finally { prompt?.close() }
  updateReleaseVersion(defaultRoot, version)
  publish({ projectRoot: defaultRoot, websiteRoot, env })
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    console.error(`Publish failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
