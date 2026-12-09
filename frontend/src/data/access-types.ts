/** 一份测绘报告的可核对定位：编号 + 版本唯一定位一条已受理报告。 */
export type ReportRef = {
  reportCode: string
  version: string
}

/** 报告包里实际传送的一份报告及其核对信息。 */
export type DeliveredReport = ReportRef & {
  projectName: string
  completionDate: string
  submitUnit: string
  reportStatus: string
  reportRowId: number
}

/** 被排除在报告包外、仅在清单中说明原因的候选项（例如候审报告）。 */
export type ExcludedReport = ReportRef & {
  projectName: string
  reportStatus: string
  reason: string
}

/** 一次报告包下载生成的快照：目录与包内报告一一对应。 */
export type AccessPackage = {
  packageCode: string
  archiveCode: string
  projectName: string
  requestCode: string
  generatedAt: string
  /** 目录条目：只有真正随包发出的报告才会出现在这里。 */
  manifest: DeliveredReport[]
  /** 仅作说明的候选项，不在目录内，也不会被登记为已收到。 */
  exclusions: ExcludedReport[]
}

/** 同一次档案调阅的受理与确认登记。 */
export type AccessRequest = {
  id: number
  requestCode: string
  archiveCode: string
  projectName: string
  applicant: string
  purpose: string
  appliedAt: string
  status: '申请中' | '待收件确认' | '已办结'
  /** 每次下载生成一个报告包；确认前可因更正件发布重新生成。 */
  packages: AccessPackage[]
  /** 本次办结实际收到的报告；未办结或确认失败时为 null。 */
  received: DeliveredReport | null
  /** 办结时核对的报告包编号：收件时间只登记在实际核对的那个包上。 */
  receivedPackageCode: string | null
  /** 最近一次收件核对结论说明。 */
  resultNote: string
  completedAt: string | null
}

/** 报告包构建结果。 */
export type BuiltPackage = {
  ok: boolean
  message: string
  package: AccessPackage | null
}

/** 收件核对结果。 */
export type ReceiptResult = {
  ok: boolean
  message: string
  request: AccessRequest | null
}

/** 测绘报告模块里展示的一条调阅复核记录。 */
export type ReportAccessReview = {
  requestCode: string
  archiveCode: string
  status: AccessRequest['status']
  packageCode: string
  generatedAt: string
  delivered: boolean
  receivedAt: string | null
  note: string
}
