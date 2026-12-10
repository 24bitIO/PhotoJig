import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { checkForUpdate, UPDATE_URL } from './updates.ts'

test('update checks compare release and prerelease versions', async () => {
  const fetchVersion = (version: string | null) => async (url: string) => {
    assert.equal(url, UPDATE_URL)
    return Response.json({ architectures: {
      macos: { aarch64: version === null ? null : { version }, x64: { version: '1.0.0' } },
      windows: { aarch64: null, x64: { version: '4.0.0' } },
    } })
  }
  assert.deepEqual(await checkForUpdate('1.9.9', 'macos', 'aarch64', fetchVersion('1.10.0')), { kind: 'available', version: '1.10.0' })
  assert.deepEqual(await checkForUpdate('1.0.0-beta.2', 'macos', 'aarch64', fetchVersion('1.0.0')), { kind: 'available', version: '1.0.0' })
  assert.deepEqual(await checkForUpdate('1.0.0', 'macos', 'aarch64', fetchVersion('1.0.0-beta.2')), { kind: 'current' })
  assert.deepEqual(await checkForUpdate('1.0.0', 'macos', 'x86_64', fetchVersion('2.0.0')), { kind: 'current' })
  assert.deepEqual(await checkForUpdate('1.0.0', 'macos', 'aarch64', fetchVersion(null)), { kind: 'unavailable' })
  assert.deepEqual(await checkForUpdate('1.0.0', 'windows', 'x86_64', fetchVersion(null)), { kind: 'available', version: '4.0.0' })
})

test('update checks report HTTP, metadata and network failures', async () => {
  await assert.rejects(checkForUpdate('1.0.0', 'macos', 'aarch64', async () => new Response('', { status: 503 })), /HTTP 503/)
  await assert.rejects(checkForUpdate('1.0.0', 'macos', 'aarch64', async () => Response.json({ architectures: { macos: { aarch64: { version: 'not-a-version' }, x64: null }, windows: {} } })), /invalid version/)
  await assert.rejects(checkForUpdate('1.0.0', 'macos', 'aarch64', async () => Response.json({})), /invalid platform/)
  await assert.rejects(checkForUpdate('1.0.0', 'macos', 'aarch64', async () => { throw new Error('Offline') }), /Offline/)
  await assert.rejects(checkForUpdate('invalid', 'macos', 'aarch64', async () => Response.json({})), /installed app version/)
  await assert.rejects(checkForUpdate('1.0.0', 'linux', 'aarch64', async () => Response.json({})), /not available for linux/)
})
