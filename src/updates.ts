import { gt, valid } from 'semver'
import type { ClientOptions } from '@tauri-apps/plugin-http'

export const UPDATE_URL = 'https://studiotech.uk/photojig/latest.json'
export const DOWNLOAD_URL = 'https://studiotech.uk/photojig'

type FetchMetadata = (url: string, options: RequestInit & ClientOptions) => Promise<Response>
type UpdateResult = { kind: 'available'; version: string } | { kind: 'current' | 'unavailable' }

export async function checkForUpdate(current: string, platform: string, arch: string, fetchMetadata: FetchMetadata): Promise<UpdateResult> {
  if (!valid(current)) throw new Error('The installed app version is invalid.')
  if (platform !== 'macos' && platform !== 'windows') throw new Error(`Updates are not available for ${platform}.`)
  const architecture = arch === 'x86_64' ? 'x64' : arch
  if (architecture !== 'aarch64' && architecture !== 'x64') throw new Error(`Updates are not available for ${arch}.`)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await fetchMetadata(UPDATE_URL, {
      headers: { 'Cache-Control': 'no-cache' },
      maxRedirections: 0,
      connectTimeout: 10000,
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`Update server returned HTTP ${response.status}.`)
    const metadata: unknown = await response.json()
    if (!metadata || typeof metadata !== 'object' || !('architectures' in metadata) ||
        !metadata.architectures || typeof metadata.architectures !== 'object' ||
        !('macos' in metadata.architectures) || !('windows' in metadata.architectures)) {
      throw new Error('The update server returned invalid platform information.')
    }
    const releases: unknown = platform === 'macos' ? metadata.architectures.macos : metadata.architectures.windows
    if (!releases || typeof releases !== 'object' || !('aarch64' in releases) || !('x64' in releases)) {
      throw new Error('The update server returned invalid architecture information.')
    }
    const release: unknown = architecture === 'aarch64' ? releases.aarch64 : releases.x64
    if (release === null) return { kind: 'unavailable' }
    if (!release || typeof release !== 'object' || !('version' in release) ||
        typeof release.version !== 'string' || !valid(release.version)) {
      throw new Error('The update server returned an invalid version.')
    }
    return gt(release.version, current) ? { kind: 'available', version: release.version } : { kind: 'current' }
  } finally {
    clearTimeout(timeout)
  }
}
