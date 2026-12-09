/**
 * 档案报告调阅领域逻辑
 *
 * 一次「成果归档」的正式调阅对应一个 AccessRequest：
 * 1. 申请中：收件人提出调阅，尚未生成报告包；
 * 2. 待收件确认：已生成报告包，收件人核对实际收到的版本；
 * 3. 已办结：收件人确认成功，登记本次实际收到的唯一报告版本。
 *
 * 关键不变量：
 * - 候审（非「已确认」）报告一律不进包，只在清单的排除说明里出现；
 * - 报告包目录（manifest）与包内报告一一对应，目录写 REPO-06 就只能交付 REPO-06 的某个版本；
 * - 同一次调阅最多登记一份「实际收到」的报告；确认失败不产生视同已发的成果；
 * - 未办结可重新打开申请、按当下数据重新生成包（例如更正件发布后改取新版本）。
 */
import { listRequests, reportKey, saveRequests } from '@/data/access-store'
import type {
  AccessPackage,
  AccessRequest,
  BuiltPackage,
  DeliveredReport,
  ExcludedReport,
  ReceiptResult,
  ReportAccessReview,
  ReportRef,
} from '@/data/access-types'
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export const MODULE = 'access'
export const ENTITY = '档案调阅'
export const REQUEST_PREFIX = 'ACCS'
export const PACKAGE_PREFIX = 'PKG'

/** 已受理、可作为正式成果调阅的报告状态。 */
export const ACCEPTED_STATUS = '已确认'
export const REQUEST_STATUS_ORDER = ['申请中', '待收件确认', '已办结'] as const

/* ------------------------------------------------------------------ */
/* 档案保管期解析与候选报告筛选                                       */
/* ------------------------------------------------------------------ */

/** 保管期限支持「起 至 止」区间写法，也兼容单个截止日期。 */
export function parseRetentionPeriod(period: string): { start: string; end: string } | null {
  const text = period.trim()
  if (!text) return null
  const rangeMatch = text.match(/(\d{4}-\d{2}-\d{2})\s*(?:至|~|-{1,2}|到)\s*(\d{4}-\d{2}-\d{2})/)
  if (rangeMatch) {
    return { start: rangeMatch[1], end: rangeMatch[2] }
  }
  const single = text.match(/(\d{4}-\d{2}-\d{2})/)
  if (single) {
    // 单日保管期视为自该日起有效，无更早边界
    return { start: single[1], end: single[1] }
  }
  return null
}

function findArchive(archiveCode: string): EntryRow | null {
  const rows = listRows('archive')
  return rows.find((row) => String(row['档案编号']) === archiveCode) ?? null
}

/** 候选取舍：项目一致、已受理、完成日期落在档案保管期内；其余在排除说明中交代去向。 */
export function evaluateCandidates(archiveCode: string): {
  eligible: EntryRow[]
  excluded: ExcludedReport[]
  archive: EntryRow | null
} {
  const archive = findArchive(archiveCode)
  const projectName = archive ? String(archive['项目名称'] ?? '') : ''
  const period = archive ? parseRetentionPeriod(String(archive['保管期限'] ?? '')) : null

  const eligible: EntryRow[] = []
  const excluded: ExcludedReport[] = []

  for (const row of listRows('report')) {
    const code = String(row['登记编号'] ?? '')
    const version = String(row['生效版本'] ?? '')
    const rowProject = String(row['项目名称'] ?? '')
    const status = String(row.status ?? '')

    if (projectName && rowProject !== projectName) {
      excluded.push({
        reportCode: code,
        version,
        projectName: rowProject,
        reportStatus: status,
        reason: '不属于本档案对应的项目成果',
      })
      continue
    }
    if (status !== ACCEPTED_STATUS) {
      // REPO-060 候审报告命中这里：不会随包发出，只留排除说明。
      excluded.push({
        reportCode: code,
        version,
        projectName: rowProject,
        reportStatus: status,
        reason: `报告状态为「${status}」，尚未受理，不能作为正式成果调阅`,
      })
      continue
    }
    const completionDate = String(row['完成日期'] ?? '')
    if (period && completionDate && (completionDate < period.start || completionDate > period.end)) {
      excluded.push({
        reportCode: code,
        version,
        projectName: rowProject,
        reportStatus: status,
        reason: `完成日期 ${completionDate} 不在档案保管期 ${period.start} 至 ${period.end} 内`,
      })
      continue
    }
    eligible.push(row)
  }

  return { eligible, excluded, archive }
}

/* ------------------------------------------------------------------ */
/* 申请登记                                                           */
/* ------------------------------------------------------------------ */

export function listAccessRequests(): AccessRequest[] {
  return listRequests()
}

export function findRequest(requestCode: string): AccessRequest | null {
  return listRequests().find((item) => item.requestCode === requestCode) ?? null
}

/** 同一档案同时只允许一条未办结申请，避免重复接件。 */
export function openRequestForArchive(archiveCode: string): AccessRequest | null {
  return (
    listRequests().find(
      (item) => item.archiveCode === archiveCode && item.status !== '已办结',
    ) ?? null
  )
}

export function createRequest(input: {
  archiveCode: string
  applicant: string
  purpose: string
}): ReceiptResult {
  const archiveCode = input.archiveCode.trim()
  const applicant = input.applicant.trim()
  const purpose = input.purpose.trim()
  if (!archiveCode) return { ok: false, message: '缺少档案编号', request: null }
  if (!applicant) return { ok: false, message: '缺少收件人（申请人）', request: null }

  const archive = findArchive(archiveCode)
  if (!archive) {
    return { ok: false, message: `没有找到档案编号为 ${archiveCode} 的成果归档`, request: null }
  }
  if (openRequestForArchive(archiveCode)) {
    return { ok: false, message: `档案 ${archiveCode} 已有未办结调阅，请在原申请上继续办理`, request: null }
  }

  const rows = listRequests()
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const request: AccessRequest = {
    id,
    requestCode: `${REQUEST_PREFIX}-${String(id).padStart(4, '0')}`,
    archiveCode,
    projectName: String(archive['项目名称'] ?? ''),
    applicant,
    purpose: purpose || '正式成果调阅',
    appliedAt: new Date().toISOString(),
    status: '申请中',
    packages: [],
    received: null,
    receivedPackageCode: null,
    resultNote: '',
    completedAt: null,
  }
  saveRequests([...rows, request])
  return { ok: true, message: `调阅申请 ${request.requestCode} 已登记，等待生成报告包`, request }
}

/* ------------------------------------------------------------------ */
/* 报告包生成与下载快照                                               */
/* ------------------------------------------------------------------ */

function nextPackageCode(): string {
  const count = listRequests().reduce((sum, item) => sum + item.packages.length, 0)
  return `${PACKAGE_PREFIX}-${String(count + 1).padStart(4, '0')}`
}

/**
 * 按当前数据重新生成报告包：
 * - 未办结申请才能重新生成；
 * - 目录只放当前仍有效的已受理报告，候选取舍结果同步写入排除说明；
 * - 每个目录条目都能在包内 reports 中找到同编号同版本的完整报告，反之亦然。
 */
export function buildPackage(requestCode: string): BuiltPackage {
  const rows = listRequests()
  const index = rows.findIndex((item) => item.requestCode === requestCode)
  if (index < 0) {
    return { ok: false, message: `没有找到调阅申请 ${requestCode}`, package: null }
  }
  const request = rows[index]
  if (request.status === '已办结') {
    return { ok: false, message: '该次调阅已办结，不能再生成新报告包', package: null }
  }

  const { eligible, excluded } = evaluateCandidates(request.archiveCode)
  if (eligible.length === 0) {
    return {
      ok: false,
      message: `档案 ${request.archiveCode} 当前没有可正式调阅的已受理报告，无法生成报告包`,
      package: null,
    }
  }

  const manifest: DeliveredReport[] = eligible.map((row) => ({
    reportCode: String(row['登记编号'] ?? ''),
    version: String(row['生效版本'] ?? ''),
    projectName: String(row['项目名称'] ?? ''),
    completionDate: String(row['完成日期'] ?? ''),
    submitUnit: String(row['提交单位'] ?? ''),
    reportStatus: String(row.status ?? ''),
    reportRowId: Number(row.id),
  }))

  const accessPackage: AccessPackage = {
    packageCode: nextPackageCode(),
    archiveCode: request.archiveCode,
    projectName: request.projectName,
    requestCode: request.requestCode,
    generatedAt: new Date().toISOString(),
    manifest,
    exclusions: excluded,
  }

  const updated: AccessRequest = {
    ...request,
    status: '待收件确认',
    packages: [...request.packages, accessPackage],
    // 保留确认失败的结论说明，让失败尝试在重新生成包后仍可追溯。
    resultNote: request.resultNote,
  }
  const next = [...rows]
  next[index] = updated
  saveRequests(next)
  return {
    ok: true,
    message: `报告包 ${accessPackage.packageCode} 已生成，目录含 ${manifest.length} 份报告，收件人可核对确认`,
    package: accessPackage,
  }
}

/** 最近一次生成、代表本次受理实际传送内容的报告包。 */
export function latestPackage(request: AccessRequest): AccessPackage | null {
  return request.packages.length ? request.packages[request.packages.length - 1] : null
}

/** 报告包下载文件内容：目录、包内报告全文与排除说明保持同一份快照。 */
export function packageFileContent(accessPackage: AccessPackage): { filename: string; content: string } {
  // 从当前报告表回填包内报告全文；包内 reports 与 manifest 严格同集合。
  const reports = listRows('report').filter((row) =>
    accessPackage.manifest.some(
      (item) =>
        String(row['登记编号']) === item.reportCode &&
        String(row['生效版本']) === item.version,
    ),
  )

  // 不变量自检：目录与包内报告必须一一对应，防止目录与实物版本不一致。
  const manifestKeys = new Set(accessPackage.manifest.map((item) => reportKey(item)))
  const reportKeys = new Set(
    reports.map((row) => reportKey({ reportCode: String(row['登记编号']), version: String(row['生效版本']) })),
  )
  if (manifestKeys.size !== reportKeys.size || [...manifestKeys].some((key) => !reportKeys.has(key))) {
    throw new Error('报告包目录与包内报告不一致，已阻止下载')
  }

  const payload = {
    packageCode: accessPackage.packageCode,
    requestCode: accessPackage.requestCode,
    archiveCode: accessPackage.archiveCode,
    projectName: accessPackage.projectName,
    generatedAt: accessPackage.generatedAt,
    manifest: accessPackage.manifest,
    reports: reports.map((row) => ({ ...row })),
    exclusions: accessPackage.exclusions,
  }
  return {
    filename: `${accessPackage.archiveCode}-${accessPackage.packageCode}.json`,
    content: JSON.stringify(payload, null, 2),
  }
}

/* ------------------------------------------------------------------ */
/* 收件核对与办结登记                                                 */
/* ------------------------------------------------------------------ */

function confirmReceipt(
  requestCode: string,
  received: ReportRef | null,
  note: string,
): ReceiptResult {
  const rows = listRequests()
  const index = rows.findIndex((item) => item.requestCode === requestCode)
  if (index < 0) {
    return { ok: false, message: `没有找到调阅申请 ${requestCode}`, request: null }
  }
  const request = rows[index]
  if (request.status === '已办结') {
    return { ok: false, message: '该次调阅已办结，不能重复确认', request: null }
  }
  const accessPackage = latestPackage(request)
  if (!accessPackage) {
    return { ok: false, message: '尚未生成报告包，无法核对收件', request: null }
  }

  let updated: AccessRequest
  if (received) {
    const matched = accessPackage.manifest.find(
      (item) => item.reportCode === received.reportCode && item.version === received.version,
    )
    if (!matched) {
      return {
        ok: false,
        message: `报告 ${received.reportCode}（${received.version}）不在本次报告包目录内，不能登记为已收到`,
        request: null,
      }
    }
    updated = {
      ...request,
      status: '已办结',
      received: { ...matched },
      receivedPackageCode: accessPackage.packageCode,
      resultNote: note || `收件人确认收到 ${matched.reportCode}（${matched.version}）`,
      completedAt: new Date().toISOString(),
    }
  } else {
    // 确认失败：申请保持可继续办理，绝不留下视同已发的报告成果。
    updated = {
      ...request,
      status: '申请中',
      received: null,
      receivedPackageCode: null,
      resultNote: note || '收件人确认失败，本次传送未登记为已收到，可重新生成报告包',
      completedAt: null,
    }
  }

  const next = [...rows]
  next[index] = updated
  saveRequests(next)
  return {
    ok: true,
    message: updated.status === '已办结' ? '收件核对成功，本次调阅已办结' : '已记录确认失败，原申请可继续办理',
    request: updated,
  }
}

export function confirmReceived(requestCode: string, received: ReportRef, note?: string): ReceiptResult {
  return confirmReceipt(requestCode, received, note?.trim() ?? '')
}

export function confirmFailed(requestCode: string, note?: string): ReceiptResult {
  return confirmReceipt(requestCode, null, note?.trim() ?? '')
}

/* ------------------------------------------------------------------ */
/* 测绘报告模块的复核视图                                             */
/* ------------------------------------------------------------------ */

/** 报告登记中可查的全部调阅痕迹：成功、待确认、失败尝试都能区分。 */
export function reviewsForReport(reportCode: string, version?: string): ReportAccessReview[] {
  const reviews: ReportAccessReview[] = []
  for (const request of listRequests()) {
    for (const accessPackage of request.packages) {
      const delivered = accessPackage.manifest.some(
        (item) =>
          item.reportCode === reportCode &&
          (version === undefined || item.version === version),
      )
      const excluded = accessPackage.exclusions.find(
        (item) =>
          item.reportCode === reportCode &&
          (version === undefined || item.version === version),
      )
      if (!delivered && !excluded) continue
      const isReceived =
        request.received !== null &&
        request.receivedPackageCode === accessPackage.packageCode &&
        request.received.reportCode === reportCode &&
        (version === undefined || request.received.version === version)
      reviews.push({
        requestCode: request.requestCode,
        archiveCode: request.archiveCode,
        status: request.status,
        packageCode: accessPackage.packageCode,
        generatedAt: accessPackage.generatedAt,
        delivered,
        receivedAt: isReceived ? request.completedAt : null,
        note: isReceived
          ? request.resultNote
          : delivered
            ? `已随包发出，当前${request.status}，尚未登记为实际收到`
            : `未随包发出：${excluded?.reason ?? ''}`,
      })
    }
  }
  return reviews
}
