/**
 * 用全新 Chromium 配置打开生产页面，统计首屏脚本实际传输字节数。
 *
 * 输出两个口径：
 * - cdpEncoded：CDP Network.loadingFinished 的 encodedDataLength；
 * - gzipTransfer：按首屏实际请求到的脚本 URL，用 Accept-Encoding: gzip 重新请求，
 *   统计线上 gzip 响应体字节（与历史基线 54231 B 同口径，curl size_download 等价值）。
 *
 * 用法：node measure-scripts.mjs <url> [userDataDir]
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

const targetUrl = process.argv[2] ?? 'http://127.0.0.1:4173/'
const keepProfile = process.argv[3]
const userDataDir = keepProfile ?? mkdtempSync(join(tmpdir(), 'cdp-profile-'))
const port = 9222 + Math.floor(Math.random() * 700)

const browser = spawn(
  '/usr/bin/chromium',
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--no-sandbox',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'ignore'] },
)

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function getWebSocketUrl() {
  const http = await import('node:http')
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
          let body = ''
          res.on('data', (chunk) => {
            body += chunk
          })
          res.on('end', () => resolve(body))
        })
        req.on('error', reject)
      })
      const tabs = JSON.parse(list)
      const tab = tabs.find((item) => item.type === 'page')
      if (tab?.webSocketDebuggerUrl) return tab.webSocketDebuggerUrl
    } catch {
      // 浏览器尚未就绪
    }
    await sleep(100)
  }
  throw new Error('Chromium 远程调试端口未就绪')
}

function gzipSize(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
      let bytes = 0
      res.on('data', (chunk) => {
        bytes += chunk.length
      })
      res.on('end', () => resolve({ bytes, encoding: res.headers['content-encoding'] ?? 'identity' }))
    })
    req.on('error', reject)
  })
}

async function main() {
  const wsUrl = await getWebSocketUrl()
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })

  let seq = 0
  const pending = new Map()
  const scriptEvents = []
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
      return
    }
    if (msg.method === 'Network.responseReceived' && msg.params.type === 'Script') {
      scriptEvents.push({ url: msg.params.response.url, requestId: msg.params.requestId })
    }
    if (msg.method === 'Network.loadingFinished') {
      const hit = scriptEvents.find((item) => item.requestId === msg.params.requestId)
      if (hit) hit.encoded = msg.params.encodedDataLength
    }
  })

  await send('Network.enable')
  await send('Page.enable')
  await send('Page.navigate', { url: targetUrl })

  // 等首屏脚本全部加载完成（网络静默）
  await sleep(4000)

  const rows = []
  let cdpTotal = 0
  let gzipTotal = 0
  for (const item of scriptEvents) {
    const cdp = item.encoded ?? 0
    cdpTotal += cdp
    const { bytes, encoding } = await gzipSize(item.url)
    gzipTotal += bytes
    rows.push({
      url: item.url.replace(/^https?:\/\/[^/]+/, ''),
      cdpEncoded: cdp,
      gzipTransfer: bytes,
      encoding,
    })
  }

  console.log(JSON.stringify({ cdpTotal, gzipTotal, rows }, null, 2))

  await send('Browser.close').catch(() => {})
  ws.close()
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    browser.kill('SIGTERM')
    if (!keepProfile) {
      await sleep(300)
      try {
        rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        await sleep(1000)
        rmSync(userDataDir, { recursive: true, force: true })
      }
    }
  })
