import type { AccessRequest, ReportRef } from '@/data/access-types'

// 调阅登记独立存放，不与 18 个业务模块的条目存储混用，刷新或重开浏览器都还在。
const STORAGE_KEY = 'survey-field-desk:access-requests'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

const SEED_REQUESTS: AccessRequest[] = []

function readStorage(): AccessRequest[] {
  const fallback = clone(SEED_REQUESTS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as AccessRequest[]
    return Array.isArray(parsed) ? parsed : fallback
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: AccessRequest[] | null = null

export function listRequests(): AccessRequest[] {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function saveRequests(rows: AccessRequest[]): void {
  cache = clone(rows)
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache))
  }
}

export function resetRequests(): AccessRequest[] {
  saveRequests(clone(SEED_REQUESTS))
  return listRequests()
}

export function accessStorageKey(): string {
  return STORAGE_KEY
}

/** 报告在系统中的唯一定位：登记编号 + 生效版本（同号多版时靠版本区分）。 */
export function reportKey(ref: Pick<ReportRef, 'reportCode' | 'version'>): string {
  return `${ref.reportCode}@${ref.version}`
}
