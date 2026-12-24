
<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Connection, DArrowLeft, DArrowRight, Link, Menu, Search, Setting, Ticket, UserFilled } from '@element-plus/icons-vue'
import LogoMark from '@/components/LogoMark.vue'
import { ADMIN_PATH } from '@/config'
import { useSessionStore } from '@/stores/session'

const SIDEBAR_KEY = 'hzx-admin-sidebar-collapsed'
const router = useRouter()
const route = useRoute()
const session = useSessionStore()
const drawer = ref(false)
const collapsed = ref(localStorage.getItem(SIDEBAR_KEY) === '1')

const menus = [
  { path: `${ADMIN_PATH}/users`, label: '用户管理', icon: UserFilled },
  { path: `${ADMIN_PATH}/invites`, label: '邀请码', icon: Ticket },
  { path: `${ADMIN_PATH}/deploy`, label: '部署接口', icon: Connection },
  { path: `${ADMIN_PATH}/domain-pool`, label: '域名池', icon: Link },
  { path: `${ADMIN_PATH}/wechat-check`, label: '微信域名检测', icon: Search },
  { path: `${ADMIN_PATH}/settings`, label: '设置', icon: Setting },
]

const active = computed(() => route.path)
const pageTitle = computed(() => {
  const current = menus.find((item) => route.path === item.path || route.path.startsWith(`${item.path}/`))
  return current?.label ?? '用户管理'
})
const adminName = computed(() => session.state.user?.username ?? '')
const adminInitial = computed(() => {
  const name = adminName.value.trim()
  return name ? name.slice(0, 1).toUpperCase() : '管'
})

function go(path: string) {
  drawer.value = false
  router.push(path)
}

function toggleCollapse() {
  collapsed.value = !collapsed.value
  localStorage.setItem(SIDEBAR_KEY, collapsed.value ? '1' : '0')
}

async function logout() {
  await session.logoutAdmin()
  ElMessage.success('已退出后台')
  router.replace(ADMIN_PATH)
}
</script>

<template>
  <div class="layout">
    <aside class="side" :class="{ collapsed }">
      <div class="side-inner">
        <div class="brand">
          <LogoMark compact />
        </div>
        <el-menu :default-active="active" class="menu" @select="go">
          <el-menu-item v-for="item in menus" :key="item.path" :index="item.path">
            <el-tooltip
              :content="item.label"
              placement="right"
              :disabled="!collapsed"
              :show-after="200"
              :hide-after="0"
            >
              <span class="menu-icon">
                <el-icon><component :is="item.icon" /></el-icon>
              </span>
            </el-tooltip>
            <span class="menu-label">{{ item.label }}</span>
          </el-menu-item>
        </el-menu>
        <div class="side-foot">
          <el-tooltip
            :content="adminName ? `${adminName}（超级管理员）` : '超级管理员'"
            placement="right"
            :disabled="!collapsed"
            :show-after="200"
            :hide-after="0"
          >
            <div class="avatar" aria-hidden="true">{{ adminInitial }}</div>
          </el-tooltip>
          <div class="foot-meta">
            <strong>{{ adminName }}</strong>
            <small>超级管理员</small>
          </div>
        </div>
      </div>
      <el-button
        class="fold-btn"
        circle
        :aria-label="collapsed ? '展开侧栏' : '收起侧栏'"
        @click="toggleCollapse"
      >
        <el-icon :size="14">
          <DArrowRight v-if="collapsed" />
          <DArrowLeft v-else />
        </el-icon>
      </el-button>
    </aside>

    <div class="main">
      <header class="bar">
        <el-button class="menu-btn" text @click="drawer = true">
          <el-icon :size="20"><Menu /></el-icon>
        </el-button>
        <div class="bar-title">{{ pageTitle }}</div>
        <div class="bar-right">
          <span class="admin-name">{{ session.state.user?.username }}</span>
          <el-button text @click="logout">退出</el-button>
        </div>
      </header>
      <section class="content">
        <RouterView />
      </section>
    </div>

    <el-drawer v-model="drawer" direction="ltr" size="240px" :with-header="false" class="side-drawer">
      <div class="side drawer-side">
        <div class="side-inner">
          <div class="brand">
            <LogoMark compact />
          </div>
          <el-menu :default-active="active" class="menu" @select="go">
            <el-menu-item v-for="item in menus" :key="item.path" :index="item.path">
              <span class="menu-icon">
                <el-icon><component :is="item.icon" /></el-icon>
              </span>
              <span class="menu-label">{{ item.label }}</span>
            </el-menu-item>
          </el-menu>
          <div class="side-foot">
            <div class="avatar" aria-hidden="true">{{ adminInitial }}</div>
            <div class="foot-meta">
              <strong>{{ adminName }}</strong>
              <small>超级管理员</small>
            </div>
          </div>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.layout {
  min-height: 100vh;
  display: flex;
  background: var(--hz-bg);
}

.side {
  --hz-side-ease: cubic-bezier(0.22, 1, 0.36, 1);
  position: relative;
  z-index: 2;
  width: 240px;
  min-height: 0;
  flex: none;
  color: #fff;
  display: flex;
  flex-direction: column;
  transition: width 280ms var(--hz-side-ease);
}

.side:not(.drawer-side) {
  position: sticky;
  top: 0;
  height: 100vh;
  height: 100dvh;
  align-self: flex-start;
}

.side.collapsed {
  width: 72px;
}

.side-inner {
  --flower: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='4' fill='white'/%3E%3Cg fill='none' stroke='white' stroke-width='1.8'%3E%3Cellipse cx='16' cy='9.5' rx='3.2' ry='5'/%3E%3Cellipse cx='16' cy='22.5' rx='3.2' ry='5'/%3E%3Cellipse cx='9.5' cy='16' rx='5' ry='3.2'/%3E%3Cellipse cx='22.5' cy='16' rx='5' ry='3.2'/%3E%3C/g%3E%3C/svg%3E");
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #1aa394 0%, #0d8074 48%, #07574f 100%);
}

.side-inner::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  opacity: 0.18;
  background-image: var(--flower), var(--flower);
  background-repeat: repeat, no-repeat;
  background-position: 18px 28px, 50% 68%;
  background-size: 72px 72px, 200px 200px;
}

.side-inner > * {
  position: relative;
  z-index: 1;
}

.brand {
  height: 64px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  box-sizing: border-box;
  flex: none;
}

.brand :deep(.logo) {
  min-width: 0;
}

.brand :deep(.logo-text strong),
.brand :deep(.logo-mark) {
  color: #e8f7f4;
}

.brand :deep(.logo-text small) {
  color: rgba(232, 247, 244, 0.78);
}

.brand :deep(.logo-mark) {
  background: rgba(255, 255, 255, 0.14);
  flex: none;
}

.brand :deep(.logo-text) {
  overflow: hidden;
  max-width: 140px;
  max-height: 40px;
  opacity: 1;
  transition:
    opacity 280ms var(--hz-side-ease),
    max-width 280ms var(--hz-side-ease),
    max-height 280ms var(--hz-side-ease);
}

.collapsed .brand :deep(.logo-text) {
  opacity: 0;
  max-width: 0;
  max-height: 0;
}

.menu {
  border-right: none;
  background: transparent;
  padding: 8px 12px 16px;
  flex: 1 1 0%;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.32) transparent;
  --el-menu-bg-color: transparent;
  --el-menu-hover-bg-color: transparent;
  --el-menu-active-color: #0b6e64;
}

.menu::-webkit-scrollbar {
  width: 6px;
}

.menu::-webkit-scrollbar-track {
  background: transparent;
}

.menu::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.28);
  border-radius: 3px;
}

.menu::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.45);
}

.menu :deep(.el-menu-item) {
  height: 44px;
  line-height: 44px;
  color: rgba(255, 255, 255, 0.88);
  border-radius: 22px;
  margin-bottom: 6px;
  padding: 0 12px !important;
  display: flex;
  align-items: center;
  gap: 10px;
  overflow: hidden;
}

.menu :deep(.el-menu-item:hover) {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.menu :deep(.el-menu-item.is-active) {
  background: #e8f7f4;
  color: #0b6e64;
  font-weight: 600;
}

.menu-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.16);
  flex: none;
}

.menu :deep(.el-menu-item.is-active) .menu-icon {
  background: rgba(11, 110, 100, 0.14);
  color: #0b6e64;
}

.menu-label {
  overflow: hidden;
  white-space: nowrap;
  min-width: 0;
  max-width: 140px;
  opacity: 1;
  transition:
    opacity 280ms var(--hz-side-ease),
    max-width 280ms var(--hz-side-ease);
}

.collapsed .menu-label {
  opacity: 0;
  max-width: 0;
}

.side-foot {
  margin-top: auto;
  flex: none;
  padding: 14px 16px 18px;
  display: flex;
  align-items: center;
  gap: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.12) 100%);
  overflow: hidden;
}

.avatar {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  background: rgba(255, 255, 255, 0.16);
  color: #e8f7f4;
  font-weight: 700;
  font-size: 14px;
}

.foot-meta {
  min-width: 0;
  max-width: 140px;
  display: flex;
  flex-direction: column;
  line-height: 1.2;
  overflow: hidden;
  opacity: 1;
  transition:
    opacity 280ms var(--hz-side-ease),
    max-width 280ms var(--hz-side-ease);
}

.foot-meta strong {
  font-size: 13px;
  font-weight: 650;
  color: #e8f7f4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.foot-meta small {
  margin-top: 3px;
  font-size: 11px;
  color: rgba(232, 247, 244, 0.75);
  overflow: hidden;
  white-space: nowrap;
}

.collapsed .foot-meta {
  opacity: 0;
  max-width: 0;
}

.fold-btn {
  position: absolute;
  top: 32px;
  right: 0;
  z-index: 3;
  width: 28px;
  height: 28px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transform: translate(50%, -50%);
  border: 1px solid var(--hz-line);
  background: #fff;
  color: var(--hz-primary-deep);
  box-shadow: 0 4px 12px rgba(11, 110, 100, 0.16);
}

.fold-btn:hover,
.fold-btn:focus {
  background: #fff;
  color: var(--hz-primary);
  border-color: var(--hz-primary);
}

.drawer-side {
  height: 100%;
  width: 100%;
}

.drawer-side .side-inner {
  height: 100%;
  min-height: 0;
}

.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.bar {
  height: 64px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24px;
  background: #fff;
  border-bottom: 1px solid var(--hz-line);
  gap: 12px;
}

.menu-btn {
  display: none;
}

.bar-title {
  font-weight: 600;
  font-size: 16px;
  flex: 1;
  min-width: 0;
}

.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.admin-name {
  color: var(--hz-muted);
  font-size: 14px;
}

.content {
  padding: 24px;
  flex: 1;
}

@media (max-width: 800px) {
  .side:not(.drawer-side) {
    display: none;
  }

  .menu-btn {
    display: inline-flex;
  }

  .bar {
    padding: 0 12px;
  }

  .bar-title {
    font-size: 15px;
  }

  .content {
    padding: 16px 12px;
  }
}
</style>

<style>
.side-drawer .el-drawer__body {
  padding: 0;
  height: 100%;
}
</style>

