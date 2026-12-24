
import { createRouter, createWebHashHistory, createWebHistory } from 'vue-router'
import { ADMIN_PATH, PRIMARY_ORIGIN, htmlExportConfig, isCustomChatHost } from '@/config'
import { useAgentSessionStore } from '@/stores/agentSession'
import { useSessionStore } from '@/stores/session'
import { getOperatorCode, operatorChatsPath, operatorLoginPath } from '@/utils/operatorMode'

const router = createRouter({
  // 导出的 HTML 文件用 hash 路由，文件放在任意路径/任意平台都能打开，刷新也不会 404
  history: htmlExportConfig() ? createWebHashHistory() : createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'root',
      component: () => import('@/views/cs/VisitorChat.vue'),
      meta: { public: true, hostChat: true },
      beforeEnter: () => {
        if (!isCustomChatHost()) return '/login'
      },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/login/LoginView.vue'),
      meta: { guestOnly: 'user' },
    },
    {
      path: '/register',
      name: 'register',
      component: () => import('@/views/register/RegisterView.vue'),
      meta: { guestOnly: 'user' },
    },
    {
      path: '/c/:slug',
      name: 'visitor-chat',
      component: () => import('@/views/cs/VisitorChat.vue'),
      meta: { public: true },
    },
    {
      path: '/agent/login',
      name: 'agent-login',
      redirect: '/login',
    },
    {
      path: '/agent',
      component: () => import('@/views/agent/AgentLayout.vue'),
      meta: { requiresAgent: true },
      redirect: '/agent/chats',
      children: [
        {
          path: 'chats',
          name: 'agent-chats',
          component: () => import('@/views/agent/AgentInbox.vue'),
        },
        {
          path: 'settings',
          name: 'agent-settings',
          component: () => import('@/views/agent/AgentSettings.vue'),
        },
      ],
    },
    {
      path: '/home',
      component: () => import('@/views/team/TeamLayout.vue'),
      meta: { requiresUser: true },
      redirect: () => (useSessionStore().state.user?.planActive === false ? '/home/plan' : '/home/chats'),
      children: [
        {
          path: 'chats',
          name: 'team-chats',
          component: () => import('@/views/team/TeamInbox.vue'),
        },
        {
          path: 'agents',
          name: 'team-agents',
          component: () => import('@/views/team/TeamAgents.vue'),
        },
        {
          path: 'domains',
          name: 'team-domains',
          component: () => import('@/views/team/TeamDomains.vue'),
        },
        {
          path: 'domain-pool',
          name: 'team-domain-pool',
          component: () => import('@/views/team/TeamPoolDomains.vue'),
        },
        {
          path: 'agent-login',
          name: 'team-agent-login',
          component: () => import('@/views/team/TeamAgentLogins.vue'),
        },
        {
          path: 'hosted-accounts',
          name: 'team-hosted-accounts',
          component: () => import('@/views/team/HostedAccounts.vue'),
        },
        {
          path: 'deploy-links',
          name: 'team-deploy-links',
          component: () => import('@/views/team/DeployLinks.vue'),
        },
        {
          // 入口部署已下线（功能已合并到域名池），旧地址跳回对话页
          path: 'portal',
          redirect: '/home/chats',
        },
        {
          path: 'market',
          redirect: '/home/chats',
        },
        {
          path: 'plan',
          name: 'team-plan',
          component: () => import('@/views/team/PlanBilling.vue'),
        },
        {
          path: 'recharge',
          name: 'team-recharge',
          component: () => import('@/views/team/RechargeView.vue'),
        },
        {
          path: 'wallet',
          redirect: '/home/recharge',
        },
        {
          path: 'my-sites',
          redirect: '/home/chats',
        },
        {
          path: 'wechat-check',
          name: 'team-wechat-check',
          component: () => import('@/views/team/WechatCheck.vue'),
        },
        {
          path: 'settings',
          name: 'team-settings',
          component: () => import('@/views/team/TeamSettings.vue'),
        },
      ],
    },
    {
      path: ADMIN_PATH,
      component: () => import('@/views/admin/AdminRoot.vue'),
      children: [
        {
          path: 'users',
          name: 'admin-users',
          component: () => import('@/views/admin/UserList.vue'),
          meta: { requiresAdmin: true },
        },
        {
          path: 'invites',
          name: 'admin-invites',
          component: () => import('@/views/admin/InviteList.vue'),
          meta: { requiresAdmin: true },
        },
        {
          path: 'deploy',
          name: 'admin-deploy',
          component: () => import('@/views/admin/DeployPlatforms.vue'),
          meta: { requiresAdmin: true },
        },
        {
          path: 'portal',
          redirect: `${ADMIN_PATH}/users`,
        },
        {
          path: 'domain-pool',
          name: 'admin-domain-pool',
          component: () => import('@/views/admin/DomainPool.vue'),
          meta: { requiresAdmin: true },
        },
        {
          path: 'wechat-check',
          name: 'admin-wechat-check',
          component: () => import('@/views/admin/AdminWechatCheck.vue'),
          meta: { requiresAdmin: true },
        },
        {
          path: 'settings',
          name: 'admin-settings',
          component: () => import('@/views/admin/AdminSettings.vue'),
          meta: { requiresAdmin: true },
        },
        {
          path: 'domain-shop',
          redirect: `${ADMIN_PATH}/users`,
        },
      ],
    },
    {
      path: '/hw/:code',
      name: 'hw-login',
      component: () => import('@/views/hw/HwLogin.vue'),
      meta: { public: true },
    },
    {
      path: '/hw/:code/chats',
      component: () => import('@/views/hw/HwLayout.vue'),
      meta: { requiresAgent: true, operator: true },
      children: [
        {
          path: '',
          name: 'hw-chats',
          component: () => import('@/views/agent/AgentInbox.vue'),
        },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/login' },
  ],
})

router.beforeEach((to) => {
  if (isCustomChatHost()) {
    if (to.path === '/' || to.meta.hostChat) return true
    if (to.path.startsWith('/c/')) return true
    window.location.replace(`${PRIMARY_ORIGIN}${to.fullPath}`)
    return false
  }
  const session = useSessionStore()
  const agentSession = useAgentSessionStore()
  if (to.meta.requiresUser && !session.isUser) {
    return { path: '/login' }
  }
  if (to.meta.guestOnly === 'user' && session.isUser) {
    return { path: '/home' }
  }
  if (to.path === '/login' && agentSession.isAgent) {
    return { path: '/agent' }
  }
  if (to.meta.requiresAdmin && !session.isAdmin) {
    return { path: ADMIN_PATH }
  }
  const operatorCode = agentSession.isAgent ? getOperatorCode() : ''
  if (to.meta.requiresAgent && !agentSession.isAgent) {
    const code = String(to.params.code || '')
    return { path: to.meta.operator && code ? operatorLoginPath(code) : '/login' }
  }
  // 从话务地址登录的客服只能待在话务会话页，不能进客服工作台的其他页面
  if (operatorCode && to.path.startsWith('/agent')) {
    return { path: operatorChatsPath(operatorCode) }
  }
  if (operatorCode && to.meta.operator && String(to.params.code || '') !== operatorCode) {
    return { path: operatorChatsPath(operatorCode) }
  }
  if (to.meta.guestOnly === 'agent' && agentSession.isAgent) {
    return { path: '/agent' }
  }
  return true
})

export default router


// 导出的 HTML 客服文件：固定进入该固定链接绑定客服的对话
{
  const exported = htmlExportConfig()
  if (exported) {
    const target = `/c/${encodeURIComponent(exported.slug)}`
    router.isReady().then(() => {
      if (router.currentRoute.value.path !== target) void router.replace(target)
    })
    window.addEventListener('hashchange', () => {
      if (router.currentRoute.value.path !== target) void router.replace(target)
    })
  }
}
