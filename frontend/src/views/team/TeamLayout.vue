<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { Cellphone, ChatDotRound, Collection, CreditCard, Goods, Key, Link, Lock, Search, Setting, Share, TopRight, User, Wallet } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import WorkbenchLayout from '@/components/cs/WorkbenchLayout.vue'
import { useSessionStore } from '@/stores/session'
import { useChatSocket } from '@/composables/useChatSocket'
import { usePresenceStore } from '@/stores/presence'
import { armNotifySound } from '@/utils/notifySound'
import { useTeamStore } from '@/stores/team'

const router = useRouter()
const route = useRoute()
const session = useSessionStore()
const team = useTeamStore()
const presence = usePresenceStore()

const planActive = computed(() => {
  if (team.profile?.planActive !== undefined) return Boolean(team.profile.planActive)
  if (session.state.user?.planActive !== undefined) return Boolean(session.state.user.planActive)
  return true
})

useChatSocket({
  token: () => session.state.token,
  conversationId: () => null,
  enabled: () => Boolean(session.state.token) && planActive.value,
  onPresence: (payload) => presence.apply(payload),
})

const menus = computed(() => {
  const items: any[] = []

  // 免费档同样显示正常一级团队的全部导航；未开通的页面由锁定提示引导开通
  items.push({ path: '/home/chats', label: '对话', icon: ChatDotRound })

  // 客服与域名
  const group1: any[] = []
  if (team.showAgentsNav || !planActive.value) group1.push({ path: '/home/agents', label: '客服管理', icon: User })
  group1.push({ path: '/home/domains', label: '固定链接', icon: Link })
  group1.push({ path: '/home/domain-pool', label: '域名池', icon: Collection })
  group1.push({ path: '/home/agent-login', label: '话务页登录地址', icon: Key })
  if (group1.length) items.push({ label: '客服与域名', icon: User, children: group1 })

  // 域名服务（免费档也可使用微信域名检测）
  const group2: any[] = [
    { path: '/home/wechat-check', label: '微信域名检测', icon: Search },
  ]
  items.push({ label: '域名服务', icon: Goods, children: group2 })

  // 托管与部署
  const onDeployPage =
    route.path.startsWith('/home/hosted-accounts') || route.path.startsWith('/home/deploy-links')
  if (team.showDeployNav || onDeployPage || !planActive.value) {
    items.push({
      label: '托管与部署',
      icon: Share,
      children: [
        { path: '/home/hosted-accounts', label: '托管账号', icon: Cellphone },
        { path: '/home/deploy-links', label: '部署链接', icon: Share },
      ],
    })
  }

  // 套餐与充值：两个二级导航
  items.push({
    label: '套餐与充值',
    icon: CreditCard,
    children: [
      { path: '/home/plan', label: '套餐', icon: Goods },
      { path: '/home/recharge', label: '充值', icon: Wallet },
    ],
  })

  items.push({ path: '/home/settings', label: '设置', icon: Setting })
  return items
})

const PAID_ONLY_PATHS = [
  '/home/chats',
  '/home/agents',
  '/home/domains',
  '/home/domain-pool',
  '/home/agent-login',
  '/home/hosted-accounts',
  '/home/deploy-links',
]

const PAID_PAGE_NAMES: Record<string, string> = {
  '/home/chats': '对话',
  '/home/agents': '客服管理',
  '/home/domains': '固定链接',
  '/home/domain-pool': '域名池',
  '/home/agent-login': '话务页登录地址',
  '/home/hosted-accounts': '托管账号',
  '/home/deploy-links': '部署链接',
}

const planLocked = computed(
  () =>
    !planActive.value &&
    PAID_ONLY_PATHS.some((p) => route.path === p || route.path.startsWith(p + '/')),
)

const lockedPageName = computed(() => {
  const hit = PAID_ONLY_PATHS.find((p) => route.path === p || route.path.startsWith(p + '/'))
  return hit ? PAID_PAGE_NAMES[hit] : '该功能'
})

const displayName = computed(
  () => team.profile?.nickname || session.state.user?.username || '',
)

const roleLabel = computed(() => (planActive.value ? '一级团队' : '一级团队（免费档）'))

async function logout() {
  await session.logoutUser()
  ElMessage.success('已退出登录')
  await router.replace('/login')
}

async function hydratePaidData() {
  // 免费档也加载导航状态，保证侧栏与正常一级团队一致
  await Promise.allSettled([team.loadAgents(), team.loadDeployNav()])
}

watch(planActive, (active) => {
  if (active) void hydratePaidData()
})

onMounted(async () => {
  armNotifySound()
  try {
    await team.loadProfile()
    if (team.profile) {
      session.updateUser({
        planCode: team.profile.planCode,
        planName: team.profile.planName,
        planActive: team.profile.planActive,
        planPermanent: team.profile.planPermanent,
        planExpiresAt: team.profile.planExpiresAt,
        seatQuota: team.profile.seatQuota,
      })
    }
  } catch {
    // ignore
  }
  await hydratePaidData()
})
</script>

<template>
  <WorkbenchLayout
    v-if="!planLocked"
    :menus="menus"
    storage-key="hzx-team-sidebar-collapsed"
    :display-name="displayName"
    :role-label="roleLabel"
    :avatar-url="team.profile?.avatar"
    :avatar-thumb="team.profile?.avatarThumb || team.profile?.csAvatarThumb"
    :bar-name="session.state.user?.username"
    @logout="logout"
  />
  <WorkbenchLayout
    v-else
    :menus="menus"
    storage-key="hzx-team-sidebar-collapsed"
    :display-name="displayName"
    :role-label="roleLabel"
    :avatar-url="team.profile?.avatar"
    :avatar-thumb="team.profile?.avatarThumb || team.profile?.csAvatarThumb"
    :bar-name="session.state.user?.username"
    @logout="logout"
  >
    <div class="lock-wrap">
      <div class="lock-card">
        <div class="lock-icon"><el-icon :size="34"><Lock /></el-icon></div>
        <h2>「{{ lockedPageName }}」功能尚未开通</h2>
        <p class="lock-desc">
          当前账号为<strong>一级团队（免费档）</strong>，{{ lockedPageName }}功能需要开通
          <strong>一级团队套餐（2666 USDT / 月）</strong>后才能使用。
        </p>
        <ul class="lock-feats">
          <li>无限制使用对话 · 无限制坐席</li>
          <li>防洪域名池 · 三层轮询</li>
          <li>独立话务页（支持网页电话互打）</li>
        </ul>
        <p class="lock-free">免费档可继续使用「微信域名检测」。</p>
        <div class="lock-actions">
          <el-button type="primary" size="large" @click="router.push('/home/plan')">立即开通套餐</el-button>
          <el-button size="large" :icon="TopRight" @click="router.push('/home/recharge')">前往充值</el-button>
        </div>
      </div>
    </div>
  </WorkbenchLayout>
</template>

<style scoped>
.lock-wrap {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 12px;
}

.lock-card {
  width: 100%;
  max-width: 520px;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 18px;
  padding: 36px 32px 30px;
  text-align: center;
  box-shadow: 0 18px 40px rgba(15, 23, 42, 0.08);
}

.lock-icon {
  width: 72px;
  height: 72px;
  margin: 0 auto 16px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #2563eb;
  background: linear-gradient(135deg, #eff6ff, #dbeafe);
}

.lock-card h2 {
  margin: 0 0 10px;
  font-size: 21px;
  color: #0f172a;
}

.lock-desc {
  margin: 0 0 16px;
  color: #475569;
  font-size: 14px;
  line-height: 1.7;
}

.lock-feats {
  list-style: none;
  margin: 0 0 12px;
  padding: 12px 16px;
  border-radius: 12px;
  background: #f8fafc;
  color: #334155;
  font-size: 13px;
  line-height: 1.9;
}

.lock-free {
  margin: 0 0 20px;
  font-size: 13px;
  color: #16a34a;
}

.lock-actions {
  display: flex;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
}
</style>
