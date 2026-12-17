import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
process.chdir(root)
process.env.ONLYNOTE_DATA_DIR = join(root, 'data')
const instanceId = createHash('sha256').update(root.toLowerCase()).digest('hex')
process.env.ONLYNOTE_LAUNCH_ID = instanceId
const basePort = Number(process.env.ONLYNOTE_DEMO_PORT ?? '4183')
const requestedCapturePort = process.env.ONLYNOTE_CAPTURE_PORT
const captureHost = process.env.ONLYNOTE_CAPTURE_HOST === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0'
const protocol = process.env.ONLYNOTE_TLS_KEY ? 'https' : 'http'

function openEdge(url) {
  if (process.env.ONLYNOTE_DEMO_NO_BROWSER === '1') return
  const candidates = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean).map(path => join(path, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  const edge = candidates.find(path => existsSync(path))
  if (!edge) {
    console.log('找不到 Microsoft Edge，请在浏览器打开 ' + url)
    return
  }
  const profile = join(root, 'data', '.edge-profile')
  const child = spawn(edge, ['--user-data-dir=' + profile, '--no-first-run', '--new-window', '--start-fullscreen', url], {
    stdio: 'ignore', detached: true, windowsHide: true,
  })
  child.on('error', () => console.log('请手动在 Edge 打开 ' + url))
  child.unref()
}

async function available(port, host) {
  if (port === 0) return true
  const probe = createServer()
  try {
    probe.listen(port, host)
    await once(probe, 'listening')
    return true
  } catch (error) {
    if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error
    return false
  } finally {
    if (probe.listening) await new Promise(resolve => probe.close(resolve))
  }
}

async function start() {
  const validPort = port => Number.isInteger(port) && port >= 0 && port <= 65535
  if (!validPort(basePort) || (requestedCapturePort !== undefined && !validPort(Number(requestedCapturePort)))) {
    throw new Error('电脑和手机采集端口须为 0–65535 的整数')
  }
  for (let port = basePort; port <= Math.min(basePort + 9, 65535); port++) {
    if (port !== 0) {
      const url = protocol + '://localhost:' + port + '/'
      const response = await fetch(url + 'api/launch-info', { signal: AbortSignal.timeout(1100) }).catch(() => null)
      if (response?.ok && (await response.json().catch(() => null))?.id === instanceId) {
        openEdge(url)
        return
      }
      if (response) {
        await response.body?.cancel().catch(() => undefined)
        continue
      }
    }
    const capturePort = Number(requestedCapturePort ?? (port === 0 || port === 65535 ? 0 : port + 1))
    if ((port !== 0 && port === capturePort) || !await available(port, '127.0.0.1') || !await available(capturePort, captureHost)) continue
    process.env.PORT = String(port)
    process.env.ONLYNOTE_CAPTURE_PORT = String(capturePort)
    const { server } = await import('./dist-server/server/index.js')
    if (!server.listening) await once(server, 'listening')
    console.log('请保留本窗口。关闭时按 Ctrl+C。')
    openEdge(protocol + '://localhost:' + server.address().port + '/')
    return
  }
  console.error('没有可用的电脑和手机采集端口，请关闭占用程序后重试。')
  process.exitCode = 1
}

await start()
