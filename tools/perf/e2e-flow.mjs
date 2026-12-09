/**
 * 端到端：用全新 Chromium 配置驱动生产页面，走通 ARCH-06 报告包调阅全流程，
 * 并校验首屏脚本 gzip 传输量不超过阈值。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:4173'
const budget = Number(process.argv[3] ?? 46500)
const userDataDir = mkdtempSync(join(tmpdir(), 'cdp-e2e-'))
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failures = 0
function check(name, condition, detail = '') {
  if (condition) {
    console.log(`PASS  ${name}`)
  } else {
    failures += 1
    console.log(`FAIL  ${name} ${detail}`)
  }
}

async function getWs() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
          let body = ''
          res.on('data', (c) => (body += c))
          res.on('end', () => resolve(body))
        }).on('error', reject)
      })
      const tab = JSON.parse(list).find((t) => t.type === 'page')
      if (tab?.webSocketDebuggerUrl) return tab.webSocketDebuggerUrl
    } catch { /* 等待浏览器 */ }
    await sleep(100)
  }
  throw new Error('调试端口未就绪')
}

function gzipSize(url) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
      let bytes = 0
      res.on('data', (c) => (bytes += c.length))
      res.on('end', () => resolve(bytes))
    }).on('error', reject)
  })
}

async function main() {
  const ws = new WebSocket(await getWs())
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const pending = new Map()
  const scripts = []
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
      scripts.push(msg.params.response.url)
    }
  })

  const evalInPage = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails) {
      throw new Error(JSON.stringify(result.exceptionDetails.exception?.description ?? result.exceptionDetails))
    }
    return result.result.value
  }
  const click = async (selector) => {
    await evalInPage(`document.querySelector(${JSON.stringify(selector)}).click()`)
    await sleep(150)
  }
  const setValue = async (selector, value) => {
    await evalInPage(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
  }
  const text = async (selector) => evalInPage(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`)
  const exists = async (selector) => evalInPage(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)
  const count = async (selector) => evalInPage(`document.querySelectorAll(${JSON.stringify(selector)}).length`)

  await send('Network.enable')
  await send('Page.enable')

  // ---------- 1. 首屏性能 ----------
  await send('Page.navigate', { url: `${baseUrl}/` })
  await sleep(2500)
  const uniqUrls = [...new Set(scripts)]
  let total = 0
  for (const u of uniqUrls) total += await gzipSize(u)
  check(`首屏脚本 gzip 传输 ${total} B <= ${budget} B`, total <= budget, `actual=${total}`)

  // ---------- 2. 打开成果归档 ----------
  await send('Page.navigate', { url: `${baseUrl}/archive` })
  await sleep(1500)
  check('归档列表存在 ARCH-06', await exists('[data-testid="row-4"]'))
  const archiveCode = await text('[data-testid="row-4"] td')
  check('ARCH-06 行首列是档案编号', archiveCode === 'ARCH-06', archiveCode)

  // ---------- 3. 打开调阅面板 ----------
  await click('[data-testid="access-open-4"]')
  await sleep(600)
  check('调阅面板已挂载', await exists('[data-testid="archive-access-panel"]'))
  const okCandidates = await count('[data-testid="candidate-ok"]')
  const excludedCandidates = await count('[data-testid="candidate-excluded"]')
  check('候选可发报告为 2 份（REPO-06 两个签发件）', okCandidates === 2, `ok=${okCandidates}`)
  check('候审 REPO-060 出现在排除项', excludedCandidates >= 1, `excluded=${excludedCandidates}`)
  const exclusionTexts = await evalInPage(
    `[...document.querySelectorAll('[data-testid="candidate-excluded"]')].map(e => e.textContent).join('|')`,
  )
  check('排除项包含 REPO-060', exclusionTexts.includes('REPO-060'), exclusionTexts)

  // ---------- 4. 登记申请并生成报告包 ----------
  await setValue('[data-testid="access-applicant"]', '北岭项目收件人')
  await click('[data-testid="access-create"]')
  await sleep(300)
  check('申请登记成功', await exists('[data-testid="access-request"]'))
  await click('[data-testid="access-build"]')
  await sleep(300)
  check('报告包目录已生成', await exists('[data-testid="access-package"]'))
  const manifestCodes = await evalInPage(
    `[...document.querySelectorAll('[data-testid="manifest-code"]')].map(e => e.textContent)`,
  )
  const manifestVersions = await evalInPage(
    `[...document.querySelectorAll('[data-testid="manifest-version"]')].map(e => e.textContent)`,
  )
  check('目录只有 REPO-06', manifestCodes.every((c) => c === 'REPO-06') && manifestCodes.length === 2,
    JSON.stringify(manifestCodes))
  check('目录列出原签发件与更正件', manifestVersions.includes('V1-原签发件') && manifestVersions.includes('V2-更正签发件'),
    JSON.stringify(manifestVersions))
  const packageExclusions = await evalInPage(
    `[...document.querySelectorAll('[data-testid="package-exclusion"]')].map(e => e.textContent).join('|')`,
  )
  check('包内排除说明点名 REPO-060 候审', packageExclusions.includes('REPO-060'), packageExclusions)

  // ---------- 5. 下载报告包并解析内容 ----------
  const downloaded = await evalInPage(`(async () => {
    // 拦截下载：重写 Blob 点击为读取内容
    const origCreate = URL.createObjectURL
    let captured = null
    URL.createObjectURL = (blob) => {
      captured = blob
      return 'blob:captured'
    }
    document.querySelector('[data-testid="access-download"]').click()
    await new Promise(r => setTimeout(r, 200))
    URL.createObjectURL = origCreate
    if (!captured) return null
    return JSON.parse(await captured.text())
  })()`)
  check('下载得到报告包 JSON', downloaded !== null)
  check('包内 reports 与目录同集合', JSON.stringify(
    downloaded.reports.map((r) => `${r['登记编号']}@${r['生效版本']}`).sort(),
  ) === JSON.stringify(downloaded.manifest.map((i) => `${i.reportCode}@${i.version}`).sort()))
  check('下载包不含候审 REPO-060', !downloaded.reports.some((r) => r['登记编号'] === 'REPO-060'))
  check('下载包排除说明含 REPO-060', downloaded.exclusions.some((r) => r.reportCode === 'REPO-060'))

  // ---------- 6. 确认失败：不允许留下视同已发 ----------
  await click('[data-testid="access-confirm-fail"]')
  await sleep(300)
  const statusAfterFail = await text('[data-testid="access-status"]')
  check('确认失败后状态回到申请中', statusAfterFail === '申请中', statusAfterFail)
  const noteAfterFail = await text('[data-testid="access-result-note"]')
  check('失败结论已保留', noteAfterFail?.includes('核对失败') === true, noteAfterFail)

  // ---------- 7. 重新打开（重生成包）后取旧签发件办结 ----------
  await click('[data-testid="access-build"]')
  await sleep(300)
  const statusAfterRebuild = await text('[data-testid="access-status"]')
  check('重新生成后回到待收件确认', statusAfterRebuild === '待收件确认', statusAfterRebuild)
  // select 需先让 Vue 完成 option 注册，再用原生 setter 触发 v-model
  await sleep(100)
  await setValue('[data-testid="access-received-select"]', 'REPO-06@V1-原签发件')
  await sleep(100)
  const selectValue = await evalInPage(
    `document.querySelector('[data-testid="access-received-select"]').value`,
  )
  check('收件版本下拉已选中 V1', selectValue === 'REPO-06@V1-原签发件', selectValue)
  await click('[data-testid="access-confirm-ok"]')
  await sleep(300)
  const finalStatus = await text('[data-testid="access-status"]')
  check('办结成功', finalStatus === '已办结', finalStatus)
  const receivedText = await text('[data-testid="access-received"]')
  check('实际收到登记为旧签发件 V1', receivedText?.includes('REPO-06') && receivedText?.includes('V1-原签发件'), receivedText)
  check('办结后不再显示确认区', !(await exists('[data-testid="access-confirm"]')))

  // ---------- 8. 持久化：刷新后仍能核对 ----------
  await send('Page.navigate', { url: `${baseUrl}/archive` })
  await sleep(1200)
  await click('[data-testid="access-open-4"]')
  await sleep(600)
  const persistedStatus = await text('[data-testid="access-status"]')
  const persistedReceived = await text('[data-testid="access-received"]')
  check('刷新后仍为已办结', persistedStatus === '已办结', persistedStatus)
  check('刷新后实际收到仍是 V1', persistedReceived?.includes('V1-原签发件') === true, persistedReceived)
  const historyRows = await count('[data-testid="access-history-row"]')
  check('历次调阅登记可查（1 条）', historyRows === 1, `rows=${historyRows}`)

  // ---------- 9. 测绘报告模块复核 ----------
  await send('Page.navigate', { url: `${baseUrl}/report` })
  await sleep(1500)
  // REPO-06 V1 在种子表 id=4
  await click('[data-testid="review-open-4"]')
  await sleep(600)
  check('报告复核面板已挂载', await exists('[data-testid="report-access-panel"]'))
  const reviewRows = await count('[data-testid="report-review-row"]')
  check('REPO-06 V1 复核记录为 2 条（失败包 + 办结包）', reviewRows === 2, `rows=${reviewRows}`)
  const receivedMarks = await evalInPage(
    `[...document.querySelectorAll('[data-testid="review-received-at"]')].filter(e => e.textContent !== '—').length`,
  )
  check('只有 1 条记录有实际收件时间', receivedMarks === 1, `marks=${receivedMarks}`)
  const deliveredMarks = await evalInPage(
    `[...document.querySelectorAll('[data-testid="review-delivered"]')].map(e => e.textContent).join('|')`,
  )
  check('两条都标记为随包发出', deliveredMarks === '是|是', deliveredMarks)

  await send('Browser.close').catch(() => {})
  ws.close()
}

main()
  .catch((error) => {
    console.error(error)
    failures += 1
  })
  .finally(async () => {
    browser.kill('SIGTERM')
    await sleep(500)
    try {
      rmSync(userDataDir, { recursive: true, force: true })
    } catch {
      // 浏览器进程释放目录句柄可能稍慢，再等一次后重试
      await sleep(1000)
      rmSync(userDataDir, { recursive: true, force: true })
    }
    if (failures > 0) {
      console.log(`\n${failures} 项检查失败`)
      process.exit(1)
    }
    console.log('\n全部端到端检查通过')
  })
