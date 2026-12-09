/**
 * 第二条端到端分支：下载期间更正件发布后，收件人核对选择新签发件 V2 办结；
 * 随后再次打开同档案调阅，验证已办结历史仍可查、可发起新调阅。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:4173'
const userDataDir = mkdtempSync(join(tmpdir(), 'cdp-e2e-v2-'))
const port = 9222 + Math.floor(Math.random() * 700)
const browser = spawn('/usr/bin/chromium', [
  `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-background-networking', '--no-sandbox', 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] })
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let failures = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' ' + detail : ''}`); if (!ok) failures += 1 }

async function getWs() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await new Promise((res, rej) => http.get(`http://127.0.0.1:${port}/json/list`, (r) => {
        let b = ''; r.on('data', c => b += c); r.on('end', () => res(b))
      }).on('error', rej))
      const tab = JSON.parse(list).find(t => t.type === 'page')
      if (tab?.webSocketDebuggerUrl) return tab.webSocketDebuggerUrl
    } catch {}
    await sleep(100)
  }
}
const ws = new WebSocket(await getWs())
await new Promise((r, rej) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', rej, { once: true }) })
let seq = 0; const pending = new Map()
const send = (m, p = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method: m, params: p })) })
ws.addEventListener('message', e => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result) }
})
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value
const click = async (s) => { await ev(`document.querySelector(${JSON.stringify(s)}).click()`); await sleep(200) }
const setVal = async (s, v) => ev(`(() => {
  const el = document.querySelector(${JSON.stringify(s)});
  const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
})()`)
const text = async (s) => ev(`document.querySelector(${JSON.stringify(s)})?.textContent ?? null`)
const exists = async (s) => ev(`Boolean(document.querySelector(${JSON.stringify(s)}))`)

await send('Page.enable')
await send('Page.navigate', { url: `${baseUrl}/archive` })
await sleep(1500)
await click('[data-testid="access-open-4"]')
await sleep(500)
await setVal('[data-testid="access-applicant"]', '北岭项目收件人')
await click('[data-testid="access-create"]')
await click('[data-testid="access-build"]')
await sleep(200)
await setVal('[data-testid="access-received-select"]', 'REPO-06@V2-更正签发件')
await click('[data-testid="access-confirm-ok"]')
const status = await text('[data-testid="access-status"]')
check('选择更正件 V2 后办结', status === '已办结', status)
const received = await text('[data-testid="access-received"]')
check('实际收到登记为更正件 V2', received?.includes('V2-更正签发件') === true, received)
check('V2 办结后生成按钮禁用', await ev(`document.querySelector('[data-testid="access-build"]').disabled`) === true)

// 历史接件可查
const historyRows = await ev(`document.querySelectorAll('[data-testid="access-history-row"]').length`)
check('历史登记 1 条', historyRows === 1, `rows=${historyRows}`)

// 已办结后通过「发起新调阅」开始第二次接件，旧办结记录保留
check('已办结后提供发起新调阅入口', await exists('[data-testid="access-new-request"]'))
await click('[data-testid="access-new-request"]')
await sleep(200)
check('新调阅申请表单已出现', await exists('[data-testid="access-create"]'))
await setVal('[data-testid="access-applicant"]', '北岭项目第二位收件人')
await click('[data-testid="access-create"]')
await sleep(300)
const secondStatus = await text('[data-testid="access-status"]')
check('第二次调阅处于申请中', secondStatus === '申请中', secondStatus)
await click('[data-testid="access-build"]')
await sleep(200)
await setVal('[data-testid="access-received-select"]', 'REPO-06@V1-原签发件')
await click('[data-testid="access-confirm-ok"]')
await sleep(300)
const secondReceived = await text('[data-testid="access-received"]')
check('第二次办结实际收到旧签发件 V1', secondReceived?.includes('V1-原签发件') === true, secondReceived)
const historyRows2 = await ev(`document.querySelectorAll('[data-testid="access-history-row"]').length`)
check('历次登记共 2 条，各自保留实际收到版本', historyRows2 === 2, `rows=${historyRows2}`)
const historyText = await ev(`[...document.querySelectorAll('[data-testid="access-history-row"]')].map(r => r.textContent).join('||')`)
check('历史中 V2 与 V1 各登记一次', historyText.includes('V2-更正签发件') && historyText.includes('V1-原签发件'), historyText)

// 测绘报告复核：两次调阅各生成一个包，V2 在第一次办结收件，V1 在第二次办结收件
await send('Page.navigate', { url: `${baseUrl}/report` })
await sleep(1200)
await click('[data-testid="review-open-5"]') // id=5 是 V2 更正件
await sleep(500)
const v2Rows = await ev(`document.querySelectorAll('[data-testid="report-review-row"]').length`)
check('V2 复核记录 2 条（两次调阅各一包）', v2Rows === 2, `rows=${v2Rows}`)
const v2Received = await ev(`[...document.querySelectorAll('[data-testid="review-received-at"]')].filter(e => e.textContent !== '—').length`)
check('V2 只有 1 条带实际收件时间（首次办结）', v2Received === 1, `marks=${v2Received}`)

await click('[data-testid="review-open-4"]') // id=4 是 V1 原签发件
await sleep(500)
const v1Rows = await ev(`document.querySelectorAll('[data-testid="report-review-row"]').length`)
check('V1 复核记录 2 条（两次调阅各一包）', v1Rows === 2, `rows=${v1Rows}`)
const v1Received = await ev(`[...document.querySelectorAll('[data-testid="review-received-at"]')].filter(e => e.textContent !== '—').length`)
check('V1 只有 1 条带实际收件时间（第二次办结）', v1Received === 1, `marks=${v1Received}`)
const v1Notes = await ev(`[...document.querySelectorAll('[data-testid="report-review-row"] td:last-child')].map(e => e.textContent).join('|')`)
check('V1 两条记录分别为已收件与尚未收件', v1Notes.includes('确认收到') && v1Notes.includes('尚未登记为实际收到'), v1Notes)

await send('Browser.close').catch(() => {})
ws.close()
browser.kill('SIGTERM')
await sleep(500)
try { rmSync(userDataDir, { recursive: true, force: true }) } catch { await sleep(1000); rmSync(userDataDir, { recursive: true, force: true }) }
if (failures) { console.log(`\n${failures} 项失败`); process.exit(1) }
console.log('\nV2 分支端到端检查通过')
