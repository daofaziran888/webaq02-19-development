<template>
  <section class="access-panel" data-testid="report-access-panel">
    <header class="access-head">
      <h3>调阅复核记录</h3>
      <p class="page-desc">
        复核报告 {{ reportCode }}<template v-if="version">（{{ version }}）</template>
        在各档案调阅中的受理与实际收件情况：确认失败的尝试不会出现「视同已发」的成果。
      </p>
    </header>

    <table v-if="reviews.length" class="data-table">
      <thead>
        <tr>
          <th>调阅申请</th>
          <th>档案编号</th>
          <th>调阅状态</th>
          <th>报告包</th>
          <th>是否随包发出</th>
          <th>实际收件时间</th>
          <th>说明</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in reviews" :key="`${item.requestCode}-${item.packageCode}`" data-testid="report-review-row">
          <td>{{ item.requestCode }}</td>
          <td>{{ item.archiveCode }}</td>
          <td>{{ item.status }}</td>
          <td>{{ item.packageCode }}</td>
          <td data-testid="review-delivered">{{ item.delivered ? '是' : '否' }}</td>
          <td data-testid="review-received-at">{{ item.receivedAt ? formatTime(item.receivedAt) : '—' }}</td>
          <td>{{ item.note }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="empty-state" data-testid="report-review-empty">
      该报告暂无调阅记录
    </p>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

import { reviewsForReport } from '@/domain/access'
import type { ReportAccessReview } from '@/data/access-types'

const props = defineProps<{ reportCode: string; version?: string }>()

// 本地数据层非响应式，挂载时显式读取一次快照。
const reviews = ref<ReportAccessReview[]>([])

function formatTime(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

onMounted(() => {
  reviews.value = reviewsForReport(props.reportCode, props.version)
})
</script>
