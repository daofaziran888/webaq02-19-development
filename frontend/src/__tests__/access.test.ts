// @ts-nocheck
/**
 * 档案报告调阅（ARCH-06 / REPO-06）关键链路测试
 *
 * 覆盖：
 * - 候审 REPO-060 不随包发出，已受理的 REPO-06 两个签发版本都在候选内；
 * - 报告包目录与包内报告一一对应，不允许编号与版本错配；
 * - 同一次调阅只能登记一份实际收到的报告，确认失败不留视同已发成果；
 * - 未办结可重新生成包并核对旧签发件/更正件；办结后历史版本仍可查。
 */
import { describe, it, expect, beforeEach } from 'vitest'

import { resetRequests } from '../data/access-store'
import { resetRows, listRows, saveRows } from '../data/local-store'
import {
  ACCEPTED_STATUS,
  buildPackage,
  confirmFailed,
  confirmReceived,
  createRequest,
  evaluateCandidates,
  findRequest,
  latestPackage,
  listAccessRequests,
  openRequestForArchive,
  packageFileContent,
  parseRetentionPeriod,
  reviewsForReport,
} from '../domain/access'

const ARCHIVE_CODE = 'ARCH-06'
const REPORT_CODE = 'REPO-06'
const V1 = 'V1-原签发件'
const V2 = 'V2-更正签发件'
const PENDING_CODE = 'REPO-060'

function seedRows() {
  resetRows('report')
  resetRows('archive')
  resetRequests()
}

beforeEach(seedRows)

describe('种子数据：ARCH-06 调阅场景', () => {
  it('REPO-06 存在原签发件与更正签发件，且都已受理', () => {
    const reports = listRows('report').filter((r) => String(r['登记编号']) === REPORT_CODE)
    expect(reports).toHaveLength(2)
    const versions = reports.map((r) => String(r['生效版本'])).sort()
    expect(versions).toEqual([V2, V1].sort())
    for (const row of reports) {
      expect(row.status).toBe('已确认')
    }
  })

  it('REPO-060 仍是候审状态，未受理', () => {
    const pending = listRows('report').filter((r) => String(r['登记编号']) === PENDING_CODE)
    expect(pending).toHaveLength(1)
    expect(pending[0].status).not.toBe(ACCEPTED_STATUS)
  })

  it('ARCH-06 档案存在且保管期覆盖两份签发件的完成日期', () => {
    const archive = listRows('archive').find((r) => String(r['档案编号']) === ARCHIVE_CODE)
    expect(archive).toBeDefined()
    const period = parseRetentionPeriod(String(archive['保管期限']))
    expect(period).not.toBeNull()
    for (const row of listRows('report').filter((r) => String(r['登记编号']) === REPORT_CODE)) {
      const date = String(row['完成日期'])
      expect(date >= period.start && date <= period.end).toBe(true)
    }
  })
})

describe('候选取舍 evaluateCandidates', () => {
  it('两份 REPO-06 签发件可发，候审 REPO-060 被排除并说明原因', () => {
    const { eligible, excluded } = evaluateCandidates(ARCHIVE_CODE)
    const codes = eligible.map((r) => `${r['登记编号']}@${r['生效版本']}`)
    expect(codes).toContain(`${REPORT_CODE}@${V1}`)
    expect(codes).toContain(`${REPORT_CODE}@${V2}`)

    const pending = excluded.find((r) => r.reportCode === PENDING_CODE)
    expect(pending).toBeDefined()
    expect(pending.reportStatus).not.toBe(ACCEPTED_STATUS)
    expect(pending.reason).toContain('尚未受理')
  })

  it('不在保管期内的已受理报告被排除', () => {
    const reports = listRows('report')
    const tampered = reports.map((r) => ({ ...r }))
    const v2 = tampered.find((r) => String(r['登记编号']) === REPORT_CODE && String(r['生效版本']) === V2)
    v2['完成日期'] = '2030-01-01'
    saveRows('report', tampered)

    const { eligible, excluded } = evaluateCandidates(ARCHIVE_CODE)
    expect(eligible.some((r) => String(r['生效版本']) === V2)).toBe(false)
    expect(excluded.some((r) => r.version === V2 && r.reason.includes('不在档案保管期'))).toBe(true)
  })
})

describe('调阅申请与报告包', () => {
  it('登记申请后处于申请中，同一档案不能重复开未办结申请', () => {
    const created = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    expect(created.ok).toBe(true)
    expect(created.request.status).toBe('申请中')
    expect(openRequestForArchive(ARCHIVE_CODE)?.requestCode).toBe(created.request.requestCode)

    const duplicate = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人乙', purpose: 'x' })
    expect(duplicate.ok).toBe(false)
  })

  it('报告包只含已受理报告，候审 REPO-060 绝不进入目录', () => {
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    const built = buildPackage(request.requestCode)
    expect(built.ok).toBe(true)
    const manifest = built.package.manifest
    expect(manifest.length).toBe(2)
    for (const item of manifest) {
      expect(item.reportCode).toBe(REPORT_CODE)
      expect(item.reportStatus).toBe(ACCEPTED_STATUS)
    }
    expect(manifest.some((i) => i.reportCode === PENDING_CODE)).toBe(false)
    expect(built.package.exclusions.some((i) => i.reportCode === PENDING_CODE)).toBe(true)

    const stored = findRequest(request.requestCode)
    expect(stored.status).toBe('待收件确认')
  })

  it('下载文件内的报告与目录严格同集合，不会出现目录 REPO-06 却交付别的版本', () => {
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    const built = buildPackage(request.requestCode)
    const file = packageFileContent(built.package)
    expect(file.filename).toContain(ARCHIVE_CODE)
    const payload = JSON.parse(file.content)
    expect(payload.reports).toHaveLength(2)
    const manifestKeys = payload.manifest.map((i) => `${i.reportCode}@${i.version}`).sort()
    const reportKeys = payload.reports.map((r) => `${r['登记编号']}@${r['生效版本']}`).sort()
    expect(reportKeys).toEqual(manifestKeys)
    // 候审件不在包内，只在排除说明中
    expect(payload.reports.some((r) => String(r['登记编号']) === PENDING_CODE)).toBe(false)
    expect(payload.exclusions.some((r) => r.reportCode === PENDING_CODE)).toBe(true)
  })

  it('目录被篡改后下载自检会阻止发出', () => {
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    const built = buildPackage(request.requestCode)
    const tampered = {
      ...built.package,
      manifest: [{ ...built.package.manifest[0], version: 'V9-不存在的版本' }],
    }
    expect(() => packageFileContent(tampered)).toThrow(/不一致/)
  })

  it('没有可发报告时拒绝生成报告包', () => {
    const reports = listRows('report').map((r) =>
      String(r['登记编号']) === REPORT_CODE ? { ...r, status: '草稿', pending: true } : r,
    )
    saveRows('report', reports)
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    const built = buildPackage(request.requestCode)
    expect(built.ok).toBe(false)
  })
})

describe('收件核对与办结', () => {
  function openWithPackage() {
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    const built = buildPackage(request.requestCode)
    return { requestCode: request.requestCode, pkg: built.package }
  }

  it('确认收到原签发件后办结，实际收到版本登记清楚且唯一', () => {
    const { requestCode } = openWithPackage()
    const result = confirmReceived(requestCode, { reportCode: REPORT_CODE, version: V1 })
    expect(result.ok).toBe(true)
    const stored = findRequest(requestCode)
    expect(stored.status).toBe('已办结')
    expect(stored.received.reportCode).toBe(REPORT_CODE)
    expect(stored.received.version).toBe(V1)
    expect(stored.completedAt).not.toBeNull()
    // 同次收件不能把两份都记成已收到：received 只有一份
    expect(Array.isArray(stored.received)).toBe(false)
  })

  it('不能登记报告包目录之外的版本为已收到', () => {
    const { requestCode } = openWithPackage()
    const result = confirmReceived(requestCode, { reportCode: PENDING_CODE, version: 'V1-候审件' })
    expect(result.ok).toBe(false)
    const stored = findRequest(requestCode)
    expect(stored.status).not.toBe('已办结')
    expect(stored.received).toBeNull()
  })

  it('确认失败不产生视同已发成果，申请保持可继续办理', () => {
    const { requestCode } = openWithPackage()
    const failed = confirmFailed(requestCode, '收件人核对失败')
    expect(failed.ok).toBe(true)
    const stored = findRequest(requestCode)
    expect(stored.status).toBe('申请中')
    expect(stored.received).toBeNull()
    expect(stored.completedAt).toBeNull()
    // 原申请仍可继续：能重新生成报告包
    const rebuilt = buildPackage(requestCode)
    expect(rebuilt.ok).toBe(true)
    expect(stored.packages.length).toBe(1)
    expect(findRequest(requestCode).packages.length).toBe(2)
  })

  it('更正件场景：未办结重新打开时可在旧签发件与复核完成的新签发件间核对', () => {
    const { requestCode, pkg } = openWithPackage()
    // 下载期间更正件已在候选中（种子里 V1/V2 都已受理），目录同时列出两个版本
    expect(pkg.manifest.map((i) => i.version).sort()).toEqual([V1, V2].sort())

    // 收件人核对后选择新签发件办结
    const result = confirmReceived(requestCode, { reportCode: REPORT_CODE, version: V2 })
    expect(result.ok).toBe(true)
    const stored = findRequest(requestCode)
    expect(stored.received.version).toBe(V2)

    // 办结后不能再生成新包或重复确认
    expect(buildPackage(requestCode).ok).toBe(false)
    expect(confirmReceived(requestCode, { reportCode: REPORT_CODE, version: V1 }).ok).toBe(false)
  })

  it('已办结的历史接件仍保留当时实际收到的报告版本', () => {
    const first = openWithPackage()
    confirmReceived(first.requestCode, { reportCode: REPORT_CODE, version: V1 })

    // 同一档案再开一次新调阅（前次已办结，允许新开）
    const second = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人乙', purpose: '再次调阅' })
    expect(second.ok).toBe(true)
    buildPackage(second.request.requestCode)
    confirmReceived(second.request.requestCode, { reportCode: REPORT_CODE, version: V2 })

    const history = listAccessRequests().filter((r) => r.archiveCode === ARCHIVE_CODE)
    expect(history).toHaveLength(2)
    const oldOne = history.find((r) => r.requestCode === first.requestCode)
    expect(oldOne.received.version).toBe(V1)
    const newOne = history.find((r) => r.requestCode === second.request.requestCode)
    expect(newOne.received.version).toBe(V2)
  })
})

describe('测绘报告模块的调阅复核', () => {
  it('报告登记可查全部调阅痕迹，失败尝试不会被标成实际收到', () => {
    const { request: created } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    buildPackage(created.requestCode)
    confirmFailed(created.requestCode, '核对失败')
    buildPackage(created.requestCode)
    confirmReceived(created.requestCode, { reportCode: REPORT_CODE, version: V1 })

    const reviews = reviewsForReport(REPORT_CODE)
    // 两次包都发出过 REPO-06
    expect(reviews.length).toBe(2)
    const receivedRows = reviews.filter((r) => r.receivedAt !== null)
    expect(receivedRows).toHaveLength(1)
    expect(receivedRows[0].status).toBe('已办结')
    // 第一次失败尝试保留痕迹但未登记收件
    const failedRow = reviews.find((r) => r.receivedAt === null)
    expect(failedRow).toBeDefined()
    expect(failedRow.delivered).toBe(true)
  })

  it('候审 REPO-060 的复核记录标明未随包发出且永远不会显示已收件', () => {
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    buildPackage(request.requestCode)
    const reviews = reviewsForReport(PENDING_CODE)
    expect(reviews.length).toBe(1)
    expect(reviews[0].delivered).toBe(false)
    expect(reviews[0].receivedAt).toBeNull()
    expect(reviews[0].note).toContain('未随包发出')
  })

  it('按版本复核时只返回对应签发件的记录', () => {
    const { request } = createRequest({ archiveCode: ARCHIVE_CODE, applicant: '收件人甲', purpose: '正式成果调阅' })
    buildPackage(request.requestCode)
    confirmReceived(request.requestCode, { reportCode: REPORT_CODE, version: V2 })
    const v2Reviews = reviewsForReport(REPORT_CODE, V2)
    expect(v2Reviews.every((r) => r.note.includes(V2) || r.status === '已办结')).toBe(true)
    const v1Reviews = reviewsForReport(REPORT_CODE, V1)
    expect(v1Reviews.every((r) => r.receivedAt === null)).toBe(true)
  })
})
