<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { DArrowLeft, DArrowRight, Menu } from '@element-plus/icons-vue'
import type { Component } from 'vue'
import LogoMark from '@/components/LogoMark.vue'
import CsAvatar from '@/components/cs/CsAvatar.vue'

type MenuLeaf = { path: string; label: string; icon?: Component }
type MenuItem = { path?: string; label: string; icon: Component; children?: MenuLeaf[] }

const props = defineProps<{
  menus: MenuItem[]
  /** 话务页：不显示侧栏和菜单按钮，只保留会话内容 */
  hideSidebar?: boolean
  storageKey: string
  displayName: string
  roleLabel: string
  avatarUrl?: string
  avatarThumb?: string
  barName?: string
}>()

const emit = defineEmits<{
  logout: []
}>()

const router = useRouter()
const route = useRoute()
const drawer = ref(false)
const collapsed = ref(localStorage.getItem(props.storageKey) === '1')

// 只作初始展开，不要用会变的 key / computed 去重挂菜单，否则点一级菜单会整栏重绘、又卡又慢
const defaultOpeneds = ['客服与域名', '域名服务', '托管与部署', '套餐与充值']
const active = computed(() => route.path)
const pageTitle = computed(() => {
  const all: { path: string; label: string }[] = []
  for (const item of props.menus) {
    if (item.children?.length) all.push(...item.children)
    else if (item.path) all.push({ path: item.path, label: item.label })
  }
  const current = all.find((x) => route.path === x.path || route.path.startsWith(`${x.path}/`))
  return current?.label ?? props.menus[0]?.label ?? ''
})
const footTip = computed(() => {
  const name = props.displayName.trim()
  return name ? `${name}（${props.roleLabel}）` : props.roleLabel
})
function go(path: string) {
  if (!path || !path.startsWith('/')) return
  drawer.value = false
  router.push(path)
}

function toggleCollapse() {
  collapsed.value = !collapsed.value
  localStorage.setItem(props.storageKey, collapsed.value ? '1' : '0')
}
</script>

<template>
  <div class="layout">
    <aside v-if="!hideSidebar" class="side" :class="{ collapsed }">
      <div class="side-inner">
        <div class="brand">
          <LogoMark compact />
        </div>
        <el-menu :default-active="active" :default-openeds="defaultOpeneds" class="menu" :collapse="false" :collapse-transition="false" :unique-opened="false" @select="go">
          <template v-for="item in menus" :key="item.path || item.label">
            <el-sub-menu v-if="item.children?.length" :index="item.label">
              <template #title>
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
              </template>
              <el-menu-item v-for="c in item.children" :key="c.path" :index="c.path">
                <span class="menu-icon sub">
                  <el-icon v-if="c.icon"><component :is="c.icon" /></el-icon>
                </span>
                <span class="menu-label">{{ c.label }}</span>
              </el-menu-item>
            </el-sub-menu>
            <el-menu-item v-else :index="item.path">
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
          </template>
        </el-menu>
        <div class="side-foot">
          <el-tooltip
            :content="footTip"
            placement="right"
            :disabled="!collapsed"
            :show-after="200"
            :hide-after="0"
          >
            <CsAvatar
              :size="36"
              square
              inverse
              :src="avatarUrl"
              :thumb="avatarThumb"
              :name="displayName"
            />
          </el-tooltip>
          <div class="foot-meta">
            <strong>{{ displayName }}</strong>
            <small>{{ roleLabel }}</small>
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
        <el-button v-if="!hideSidebar" class="menu-btn" text @click="drawer = true">
          <el-icon :size="20"><Menu /></el-icon>
        </el-button>
        <div class="bar-title">{{ pageTitle }}</div>
        <div class="bar-right">
          <span class="admin-name">{{ barName || displayName }}</span>
          <el-button text @click="emit('logout')">退出</el-button>
        </div>
      </header>
      <section class="content">
        <slot><RouterView /></slot>
      </section>
    </div>

    <el-drawer v-if="!hideSidebar" v-model="drawer" direction="ltr" size="240px" :with-header="false" class="side-drawer">
      <div class="side drawer-side">
        <div class="side-inner">
          <div class="brand">
            <LogoMark compact />
          </div>
          <el-menu :default-active="active" :default-openeds="defaultOpeneds" class="menu" :collapse-transition="false" @select="go">
            <template v-for="item in menus" :key="item.path || item.label">
              <el-sub-menu v-if="item.children?.length" :index="item.label">
                <template #title>
                  <span class="menu-icon">
                    <el-icon><component :is="item.icon" /></el-icon>
                  </span>
                  <span class="menu-label">{{ item.label }}</span>
                </template>
                <el-menu-item v-for="c in item.children" :key="c.path" :index="c.path">
                  <span class="menu-icon sub">
                    <el-icon v-if="c.icon"><component :is="c.icon" /></el-icon>
                  </span>
                  <span class="menu-label">{{ c.label }}</span>
                </el-menu-item>
              </el-sub-menu>
              <el-menu-item v-else :index="item.path">
                <span class="menu-icon">
                  <el-icon><component :is="item.icon" /></el-icon>
                </span>
                <span class="menu-label">{{ item.label }}</span>
              </el-menu-item>
            </template>
          </el-menu>
          <div class="side-foot">
            <CsAvatar
              :size="36"
              square
              inverse
              :src="avatarUrl"
              :thumb="avatarThumb"
              :name="displayName"
            />
            <div class="foot-meta">
              <strong>{{ displayName }}</strong>
              <small>{{ roleLabel }}</small>
            </div>
          </div>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.layout {
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  display: flex;
  background: var(--hz-bg);
}

.side {
  --hz-side-ease: cubic-bezier(0.22, 1, 0.36, 1);
  position: relative;
  z-index: 2;
  width: 240px;
  height: 100%;
  min-height: 0;
  flex: none;
  color: #fff;
  display: flex;
  flex-direction: column;
  transition: width 280ms var(--hz-side-ease);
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

/* 一级菜单展开/收起不要走高度动画，避免卡顿 */
.menu :deep(.collapse-transition),
.menu :deep(.el-collapse-transition),
.menu :deep(.horizontal-collapse-transition) {
  transition: none !important;
}
.menu :deep(.el-menu--inline) {
  transition: none !important;
}

/* 分组标题：与菜单项同一套可见样式，避免标题、图标看起来像缺失 */
.menu :deep(.el-sub-menu__title) {
  height: 44px;
  line-height: 44px;
  color: rgba(255, 255, 255, 0.88);
  border-radius: 22px;
  margin: 0 0 6px;
  padding: 0 12px !important;
  display: flex;
  align-items: center;
  gap: 10px;
  overflow: hidden;
}
.menu :deep(.el-sub-menu__title:hover) {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}
.menu :deep(.el-sub-menu.is-opened > .el-sub-menu__title) {
  color: #fff;
}
.menu :deep(.el-sub-menu__title .menu-icon) {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.16);
  flex: none;
}
.menu :deep(.el-sub-menu__icon-arrow) {
  color: rgba(255, 255, 255, 0.8);
}
.side.collapsed :deep(.el-sub-menu__icon-arrow) {
  display: none;
}
.side.collapsed :deep(.el-sub-menu__title) {
  justify-content: center;
  padding: 0 12px !important;
}

/* 子项：缩进 + 更小字号 + 左侧细线 */
.menu :deep(.el-sub-menu .el-menu-item) {
  height: 40px;
  line-height: 40px;
  margin: 1px 8px 1px 16px;
  border-radius: 8px;
  padding-left: 14px !important;
  min-width: 0;
  font-size: 13px;
}

.menu :deep(.el-sub-menu .el-menu-item .menu-icon) {
  width: 18px;
  height: 18px;
  margin-right: 8px;
}

.menu :deep(.el-sub-menu .el-menu-item .el-icon) {
  font-size: 15px;
}

/* 折叠时：只留图标，子项也缩成图标 */
.side.collapsed :deep(.el-sub-menu__title .menu-label) { display: none; }
.side.collapsed :deep(.el-sub-menu .el-menu-item .menu-label) { display: none; }
.side.collapsed :deep(.el-sub-menu .el-menu-item) {
  margin: 1px 8px;
  padding-left: 12px !important;
  justify-content: center;
}
.side.collapsed :deep(.el-sub-menu .el-menu-item .menu-icon) { margin-right: 0; }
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
  min-height: 0;
  height: 100%;
  overflow: hidden;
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
  min-height: 0;
  height: 0;
  overflow: auto;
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
.avatar.has-photo {
  background-size: cover;
  background-position: center;
  color: transparent;
  border: 1px solid rgba(255, 255, 255, 0.18);
}

</style>

<style>
.side-drawer .el-drawer__body {
  padding: 0;
  height: 100%;
}
</style>
