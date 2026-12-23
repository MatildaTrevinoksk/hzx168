<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Search } from '@element-plus/icons-vue'
import { usePresenceStore } from '@/stores/presence'
import type { Conversation } from '@/types'
import { conversationPreview, formatDateTime, formatListTime, initialOf } from '@/utils/chat'
import { deviceTitle } from '@/utils/device'
import { entryHostLabel } from '@/utils/entry'

const presence = usePresenceStore()

const itemsRef = ref<HTMLElement | null>(null)
let savedScroll = 0
let restoring = false

/** 记住滚动位置，数据刷新或选中会话后恢复，避免列表跳回顶部 */
function captureScroll() {
  if (itemsRef.value) savedScroll = itemsRef.value.scrollTop
}

async function restoreScroll() {
  if (restoring) return
  restoring = true
  await nextTick()
  const el = itemsRef.value
  if (el && savedScroll > 0 && Math.abs(el.scrollTop - savedScroll) > 1) {
    el.scrollTop = savedScroll
  }
  restoring = false
}

const props = defineProps<{
  keyword: string
  loading?: boolean
  loadingMore?: boolean
  conversations: Conversation[]
  activeId: number | null
  showAgentMeta?: boolean
  hasMore?: boolean
  endingAll?: boolean
}>()

// 用于 watch 的轻量标识：条数 + 首尾 id，避免深比较
const propsConversationsKey = computed(() => {
  const list = props.conversations
  if (!list.length) return '0'
  return `${list.length}:${list[0]?.id}:${list[list.length - 1]?.id}`
})
const propsLoading = computed(() => Boolean(props.loading))

const emit = defineEmits<{
  'update:keyword': [value: string]
  search: []
  select: [item: Conversation]
  loadMore: []
  remove: [item: Conversation]
  endAll: []
}>()

function onContextMenu(event: MouseEvent, item: Conversation) {
  event.preventDefault()
  emit('remove', item)
}

function onScroll(event: Event) {
  const el = event.target as HTMLElement
  savedScroll = el.scrollTop
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) {
    emit('loadMore')
  }
}

// 会话数组变化（刷新/切换）后恢复滚动位置
watch(
  () => propsConversationsKey.value,
  () => { restoreScroll() },
)

// loading 结束后也要恢复（v-loading 遮罩会重置滚动）
watch(
  () => propsLoading.value,
  (v) => { if (!v) restoreScroll() },
)

onMounted(() => {
  if (itemsRef.value) itemsRef.value.scrollTop = savedScroll
})

function titleOf(item: Conversation) {
  return item.remark.trim() || item.visitorPublicId
}

function regionOf(item: Conversation) {
  return [item.province, item.city].filter((part) => part && part.trim()).join(' ')
}

function metaOf(item: Conversation) {
  return [regionOf(item), deviceTitle(item)].filter(Boolean).join(' · ')
}

function sourceOf(item: Conversation) {
  const host = entryHostLabel(item.entryUrl)
  return host ? `来自 ${host}` : ''
}

function visitorOnline(item: Conversation) {
  return presence.isVisitorOnline(item.id, item.visitorOnline)
}
</script>

<template>
  <div class="list-pane">
    <div class="search">
      <el-input
        :model-value="keyword"
        placeholder="搜索编号、备注或地区"
        clearable
        @update:model-value="emit('update:keyword', String($event))"
        @keyup.enter="emit('search')"
        @clear="emit('search')"
      >
        <template #prefix>
          <el-icon><Search /></el-icon>
        </template>
      </el-input>
      <el-button
        class="end-all"
        size="small"
        type="danger"
        plain
        :loading="endingAll"
        @click="emit('endAll')"
      >全部结束</el-button>
    </div>
    <div ref="itemsRef" class="items" v-loading="loading" @scroll="onScroll">
      <el-empty v-if="!loading && !conversations.length" description="暂无会话" :image-size="72" />
      <button
        v-for="item in conversations"
        :key="item.id"
        type="button"
        class="item"
        :class="{ active: item.id === activeId, closed: Boolean(item.closedAt) }"
        @click="captureScroll(); emit('select', item)"
        @contextmenu="onContextMenu($event, item)"
      >
        <div class="avatar">{{ initialOf(titleOf(item)) }}</div>
        <div class="body">
          <div class="top">
            <div class="name">
              <strong>{{ titleOf(item) }}</strong>
              <span v-if="item.closedAt" class="ended">已结束</span>
              <span class="presence" :class="{ on: visitorOnline(item) }">
                <i></i>{{ visitorOnline(item) ? '在线' : '离线' }}
              </span>
            </div>
            <span class="time">{{ formatListTime(item.lastMessageAt || item.createdAt) }}</span>
          </div>
          <div class="sub">
            <span class="preview">{{ conversationPreview(item) }}</span>
            <el-badge v-if="item.unreadCount > 0" :value="item.unreadCount" :max="99" />
          </div>
          <div v-if="metaOf(item)" class="region">{{ metaOf(item) }}</div>
          <div v-if="sourceOf(item)" class="region">{{ sourceOf(item) }}</div>
          <div v-if="item.reservedAt" class="reserved">预留于 {{ formatDateTime(item.reservedAt) }}</div>
          <div v-if="showAgentMeta && item.ownerType === 'agent'" class="agent">
            客服 · {{ item.agentName || item.agentUsername || '二级客服' }}
          </div>
          <div v-else-if="showAgentMeta && item.ownerType === 'team'" class="agent self">我的会话</div>
        </div>
      </button>
      <div v-if="loadingMore" class="more">加载中…</div>
    </div>
  </div>
</template>

<style scoped>
.list-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: #fff;
  border-right: 1px solid var(--hz-line);
}

.search {
  padding: 12px 12px 10px;
  border-bottom: 1px solid var(--hz-line);
  display: flex;
  align-items: center;
  gap: 8px;
}

.search .el-input {
  flex: 1;
  min-width: 0;
}

.end-all {
  flex: none;
  margin-left: 0;
}

.items {
  flex: 1;
  overflow: auto;
  min-height: 0;
}

.item {
  appearance: none;
  width: 100%;
  border: 0;
  background: transparent;
  display: flex;
  gap: 10px;
  text-align: left;
  padding: 12px;
  cursor: pointer;
  border-bottom: 1px solid #f0f5f3;
}

.item:hover {
  background: #f7fbfa;
}

.item.active {
  background: var(--hz-mint);
}

.avatar {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: #dceeea;
  color: var(--hz-primary-deep);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 14px;
  flex: none;
}

.body {
  flex: 1;
  min-width: 0;
}

.top,
.sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.top strong {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.time,
.preview,
.agent {
  color: var(--hz-muted);
  font-size: 12px;
}

.preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.region,
.reserved {
  margin-top: 4px;
  color: var(--hz-muted);
  font-size: 11px;
}

.reserved {
  color: var(--hz-primary-deep, #0b6e64);
}

.agent {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 1px 8px;
  border-radius: 999px;
  background: #e7f4f1;
  color: var(--hz-primary-deep);
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
}

.agent.self {
  background: #f3f4f6;
  color: var(--hz-muted);
  font-weight: 500;
}

.more {
  text-align: center;
  color: var(--hz-muted);
  font-size: 12px;
  padding: 10px 0 14px;
}

.name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.name strong {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.presence {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  color: #8a9390;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.presence i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c5cdca;
}

.presence.on {
  color: var(--hz-primary-deep);
}

.presence.on i {
  background: #19b26b;
}

.ended {
  flex: none;
  font-size: 11px;
  color: #8a9390;
  background: #eef1f0;
  border-radius: 4px;
  padding: 0 5px;
  line-height: 18px;
}
</style>
