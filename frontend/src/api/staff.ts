import * as agentApi from '@/api/agent'
import * as teamApi from '@/api/team'
import type { StaffChatApi } from '@/types'

export const teamStaffApi: StaffChatApi = {
  listConversations: teamApi.listConversations,
  getConversation: teamApi.getConversation,
  listMessages: teamApi.listMessages,
  sendMessage: teamApi.sendMessage,
  recallMessage: teamApi.recallMessage,
  updateRemark: teamApi.updateRemark,
  upload: teamApi.upload,
  listIpBlacklist: teamApi.listIpBlacklist,
  addIpBlacklist: teamApi.addIpBlacklist,
  removeIpBlacklist: teamApi.removeIpBlacklist,
  closeConversation: teamApi.closeConversation,
  reopenConversation: teamApi.reopenConversation,
  hideConversation: teamApi.hideConversation,
  endAllConversations: teamApi.endAllConversations,
}

export const agentStaffApi: StaffChatApi = {
  listConversations: agentApi.listConversations,
  getConversation: agentApi.getConversation,
  listMessages: agentApi.listMessages,
  sendMessage: agentApi.sendMessage,
  recallMessage: agentApi.recallMessage,
  updateRemark: agentApi.updateRemark,
  upload: agentApi.upload,
  listIpBlacklist: agentApi.listIpBlacklist,
  addIpBlacklist: agentApi.addIpBlacklist,
  removeIpBlacklist: agentApi.removeIpBlacklist,
  closeConversation: agentApi.closeConversation,
  reopenConversation: agentApi.reopenConversation,
  hideConversation: agentApi.hideConversation,
  endAllConversations: agentApi.endAllConversations,
}
