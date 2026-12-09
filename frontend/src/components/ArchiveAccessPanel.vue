<template>
  <section class="access-panel" data-testid="archive-access-panel">
    <header class="access-head">
      <h3>报告包调阅登记</h3>
      <p class="page-desc">
        为档案 {{ archiveCode }} 受理正式成果调阅：报告包只含已受理且在保管期内的报告，候审报告只在排除说明中列明。
      </p>
    </header>

    <div v-if="errorMessage" class="error-text" data-testid="access-error">{{ errorMessage }}</div>
    <div v-if="infoMessage" class="info-text" data-testid="access-info">{{ infoMessage }}</div>

    <form v-if="!activeRequest || startingNew" class="access-form" @submit.prevent="submitCreate">
      <label class="create-field">
        <span>收件人（申请人）</span>
        <input v-model="applicant" data-testid="access-applicant" required />
      </label>
      <label class="create-field">
        <span>调阅用途</span>
        <input v-model="purpose" data-testid="access-purpose" placeholder="交付北岭项目保管期内的一份正式成果" />
      </label>
      <button class="btn primary" data-testid="access-create" type="submit">登记调阅申请</button>
      <button v-if="startingNew" class="btn ghost" type="button" @click="cancelNew">返回最近调阅</button>
    </form>

    <div class="candidate-block" data-testid="access-candidates">
      <h4>本次受理候选取舍（{{ candidates.eligible.length }} 份可发 / {{ candidates.excluded.length }} 份排除）</h4>
      <ul class="candidate-list">
        <li v-for="item in candidates.eligible" :key="`${item.id}-ok`" class="candidate-item ok">
          <span data-testid="candidate-ok">{{ item['登记编号'] }}（{{ item['生效版本'] }}）</span>
          <span class="page-desc">完成 {{ item['完成日期'] }} ｜ 状态 {{ item.status }}</span>
        </li>
        <li v-for="item in candidates.excluded" :key="`${item.reportCode}-${item.version}`" class="candidate-item excluded">
          <span data-testid="candidate-excluded">{{ item.reportCode }}（{{ item.version }}）</span>
          <span class="page-desc">{{ item.reason }}</span>
        </li>
      </ul>
    </div>

    <article v-if="activeRequest && !startingNew" class="request-card" data-testid="access-request">
      <header class="request-head">
        <div>
          <strong>{{ activeRequest.requestCode }}</strong>
          <span class="flow-badge" data-testid="access-status">{{ activeRequest.status }}</span>
        </div>
        <div class="page-actions">
          <span class="page-desc">申请人：{{ activeRequest.applicant }} ｜ 用途：{{ activeRequest.purpose }}</span>
          <button
            v-if="activeRequest.status === '已办结'"
            class="btn"
            data-testid="access-new-request"
            type="button"
            @click="startNew"
          >
            发起新调阅
          </button>
        </div>
      </header>

      <div v-if="activeRequest.resultNote" class="result-note" data-testid="access-result-note">
        最近核对结论：{{ activeRequest.resultNote }}
      </div>

      <div class="page-actions">
        <button
          class="btn primary"
          data-testid="access-build"
          type="button"
          :disabled="activeRequest.status === '已办结'"
          @click="build"
        >
          {{ activeRequest.packages.length ? '按当前受理结果重新生成报告包' : '生成报告包' }}
        </button>
        <button
          v-if="currentPackage"
          class="btn"
          data-testid="access-download"
          type="button"
          @click="download"
        >
          下载报告包 {{ currentPackage.packageCode }}
        </button>
      </div>

      <div v-if="currentPackage" class="package-block" data-testid="access-package">
        <h4>报告包目录（{{ currentPackage.manifest.length }} 份，目录与包内报告一一对应）</h4>
        <table class="data-table">
          <thead>
            <tr><th>报告编号</th><th>实际版本</th><th>项目名称</th><th>完成日期</th><th>受理状态</th></tr>
          </thead>
          <tbody>
            <tr v-for="item in currentPackage.manifest" :key="`${item.reportCode}@${item.version}`">
              <td data-testid="manifest-code">{{ item.reportCode }}</td>
              <td data-testid="manifest-version">{{ item.version }}</td>
              <td>{{ item.projectName }}</td>
              <td>{{ item.completionDate }}</td>
              <td>{{ item.reportStatus }}</td>
            </tr>
          </tbody>
        </table>
        <ul v-if="currentPackage.exclusions.length" class="exclusion-list">
          <li v-for="item in currentPackage.exclusions" :key="`ex-${item.reportCode}@${item.version}`" data-testid="package-exclusion">
            {{ item.reportCode }}（{{ item.version }}）未随包发出：{{ item.reason }}
          </li>
        </ul>
      </div>

      <fieldset v-if="activeRequest.status === '待收件确认'" class="confirm-block" data-testid="access-confirm">
        <legend>收件人核对实际收到的版本</legend>
        <label class="create-field">
          <span>实际收到的报告版本</span>
          <select v-model="selectedRef" data-testid="access-received-select">
            <option disabled value="">请选择报告包目录中的版本</option>
            <option
              v-for="item in currentPackage?.manifest ?? []"
              :key="`${item.reportCode}@${item.version}`"
              :value="`${item.reportCode}@${item.version}`"
            >
              {{ item.reportCode }}（{{ item.version }}）
            </option>
          </select>
        </label>
        <div class="page-actions">
          <button class="btn primary" data-testid="access-confirm-ok" type="button" @click="confirmOk">
            确认收到并办结
          </button>
          <button class="btn ghost" data-testid="access-confirm-fail" type="button" @click="confirmFail">
            确认失败（保持申请可继续）
          </button>
        </div>
      </fieldset>

      <div v-if="activeRequest.status === '已办结' && activeRequest.received" class="received-block" data-testid="access-received">
        本次办结实际收到：
        <strong>{{ activeRequest.received.reportCode }}（{{ activeRequest.received.version }}）</strong>
        ，办结时间 {{ formatTime(activeRequest.completedAt) }}
      </div>
    </article>

    <section v-if="history.length" class="history-block">
      <h4>该档案历次调阅登记</h4>
      <table class="data-table">
        <thead>
          <tr><th>申请编号</th><th>状态</th><th>报告包</th><th>实际收到</th><th>办结时间</th></tr>
        </thead>
        <tbody>
          <tr v-for="item in history" :key="item.requestCode" data-testid="access-history-row">
            <td>{{ item.requestCode }}</td>
            <td>{{ item.status }}</td>
            <td>{{ item.packages.map((pkg) => pkg.packageCode).join('、') || '—' }}</td>
            <td>{{ item.received ? `${item.received.reportCode}（${item.received.version}）` : '—' }}</td>
            <td>{{ formatTime(item.completedAt) }}</td>
          </tr>
        </tbody>
      </table>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  buildPackage,
  confirmFailed as confirmFailedAction,
  confirmReceived,
  createRequest,
  evaluateCandidates,
  latestPackage,
  listAccessRequests,
  packageFileContent,
} from '@/domain/access'
import type { AccessPackage, AccessRequest } from '@/data/access-types'
import type { ExcludedReport } from '@/data/access-types'
import type { EntryRow } from '@/data/types'

const props = defineProps<{ archiveCode: string }>()

const applicant = ref('')
const purpose = ref('交付北岭项目保管期内的一份正式成果')
const selectedRef = ref('')
const errorMessage = ref('')
const infoMessage = ref('')
// 本地数据层不是 Vue 响应式对象，显式用 ref 持有每次动作后的快照。
const activeRequest = ref<AccessRequest | null>(null)
const history = ref<AccessRequest[]>([])
const eligibleCandidates = ref<EntryRow[]>([])
const excludedCandidates = ref<ExcludedReport[]>([])
const currentPackage = ref<AccessPackage | null>(null)
// 已办结后发起新调阅时临时显示申请表单。
const startingNew = ref(false)

const candidates = computed(() => ({
  eligible: eligibleCandidates.value,
  excluded: excludedCandidates.value,
}))

function startNew() {
  applicant.value = ''
  errorMessage.value = ''
  infoMessage.value = ''
  startingNew.value = true
}

function cancelNew() {
  startingNew.value = false
}

function formatTime(value: string | null): string {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function reload() {
  const all = listAccessRequests()
  history.value = all.filter((item) => item.archiveCode === props.archiveCode)
  // 未办结优先；没有未办结时保留最近一次申请（含已办结），让办结结果持续可见。
  activeRequest.value =
    all.find((item) => item.archiveCode === props.archiveCode && item.status !== '已办结') ??
    history.value[history.value.length - 1] ??
    null
  const evaluated = evaluateCandidates(props.archiveCode)
  eligibleCandidates.value = evaluated.eligible
  excludedCandidates.value = evaluated.excluded
  currentPackage.value = activeRequest.value ? latestPackage(activeRequest.value) : null
  if (currentPackage.value) {
    const stillThere = currentPackage.value.manifest.some(
      (item) => `${item.reportCode}@${item.version}` === selectedRef.value,
    )
    if (!stillThere) selectedRef.value = ''
  }
}

function submitCreate() {
  errorMessage.value = ''
  const result = createRequest({
    archiveCode: props.archiveCode,
    applicant: applicant.value,
    purpose: purpose.value,
  })
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  infoMessage.value = result.message
  applicant.value = ''
  startingNew.value = false
  reload()
}

function build() {
  if (!activeRequest.value) return
  errorMessage.value = ''
  const result = buildPackage(activeRequest.value.requestCode)
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  infoMessage.value = result.message
  reload()
}

function download() {
  if (!currentPackage.value) return
  errorMessage.value = ''
  try {
    const { filename, content } = packageFileContent(currentPackage.value)
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
    infoMessage.value = `报告包 ${filename} 已下载，请收件人核对目录中的实际版本`
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '报告包下载失败'
  }
}

function confirmOk() {
  if (!activeRequest.value || !selectedRef.value) {
    errorMessage.value = '请先选择实际收到的报告版本'
    return
  }
  const [reportCode, ...versionParts] = selectedRef.value.split('@')
  const result = confirmReceived(activeRequest.value.requestCode, {
    reportCode,
    version: versionParts.join('@'),
  })
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  infoMessage.value = result.message
  selectedRef.value = ''
  reload()
}

function confirmFail() {
  if (!activeRequest.value) return
  const result = confirmFailedAction(
    activeRequest.value.requestCode,
    '收件人核对失败，未登记任何实际收到的报告',
  )
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  infoMessage.value = result.message
  selectedRef.value = ''
  reload()
}

onMounted(reload)
</script>
