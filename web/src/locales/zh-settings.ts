/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { EagerSettingsMessageKey } from './zh-core-eager'

export const zhSettings = {
  // CloudSettings
  st_cloudCompanionTag: '手机伴侣',
  st_cloudCompanionSub: '移动伴侣端 · 查看同步设备与面板',

  // StorageSettings
  st_storageErrLoad: '读取存储信息失败',
  st_storageErrCompact: '压缩存储空间失败',
  st_storageErrExtract: '提取历史归档失败',
  st_storageErrStartMigrate: '启动迁移失败',
  st_storageArchiveTargetPlaceholder: '例如：web-api',
  st_storageArchiveColTime: '时间',
  st_storageArchiveShowFirst50: '仅显示前 50 条',
  st_storageArchiveShowAll: '展开全部 {count} 条记录',

  // Shared
  st_sending: '正在发送…',
  st_resendCooldown: '{seconds} 秒后可重发',
  st_listSep: '、',

  // CardPreview
  st_cardPreviewAtAll: '@所有人',
  st_cardPreviewAtMember: '@指定成员',
  st_cardPreviewInvalidLink: '无效链接',
  st_cardPreviewNoImage: '暂无预览',
  st_cardPreviewImage: '[图片：{alt}]',
  st_cardPreviewTooDeep: '预览层级过深，请在飞书中查看。',
  st_cardPreviewBtnDisabledTitle: '预览中不执行按钮操作',
  st_cardPreviewBtnFallback: '按钮',
  st_cardPreviewExpand: '展开内容',
  st_cardPreviewUnknownTag: '未知组件',
  st_cardPreviewUnsupported: '暂不预览此组件：{tag}',
  st_cardPreviewDisclaimer: '以飞书实际显示为准；预览中的按钮不执行操作。',

  // FeishuTrial
  st_feishuErrTestSend: '测试发送失败',
  st_feishuTrialTitle: '发送到测试群',
  st_feishuTrialLead:
    '使用当前未保存的模板；不会保存模板或启用通知渠道。卡片带有测试标记，请在飞书中查看实际效果。',
  st_feishuTrialMethod: '发送方式',
  st_feishuTrialAppOption: '应用：{id}',
  st_feishuTrialHookOption: '自定义机器人：{name}',
  st_feishuTrialGroup: '测试群',
  st_feishuTrialLoadingGroups: '正在读取群…',
  st_feishuTrialNoGroups: '尚未发现群',
  st_feishuUnnamedGroup: '未命名的群',
  st_feishuTrialStateNote: '试发状态：{state}。可选择专门的测试群。',
  st_feishuTrialHookNote: '向已保存的自定义机器人发送触发测试卡片。',
  st_feishuTrialSendDraft: '发送当前草稿',
  st_feishuTrialEmptyTitle: '先接入飞书或配置自定义机器人',
  st_feishuTrialSetupLink: '在新页面接入飞书 ↗',

  // AccessDialog & tokenCommand

  // LicenseGate

  // LicenseConsole
  st_licNeverExpires: '不过期',
  st_licStateActive: '有效',
  st_licStateRevoked: '已收回',
  st_licStateExpired: '已过期',
  st_licThisIsAdminTitle: '这台电脑是管理员设备',
  st_licThisIsAdminHint: '不用内测密钥。管理员设备可以有好几台，都列在下面。',
  st_licThisNotAdminTitle: '这台电脑还不是管理员设备',
  st_licThisNotAdminHint: '你自己的电脑设为管理员设备后不用内测密钥，可以设好几台。',
  st_licSetAdminBtn: '设为管理员设备',
  st_licOpFailed: '操作失败',
  st_licConsoleTitle: '内测管理',
  st_licSignedIn: '已登录',
  st_licAutoLoginMsg: '已识别白名单管理员账号，正在免密验证…',
  st_licLoginIntro:
    '只有管理员可以进入。登录后可以生成内测密钥、收回访问，这一次登录在这个窗口里有效 12 小时。',
  st_licAdminPassword: '管理员密码',
  st_licSigningIn: '正在登录…',
  st_licSignInBtn: '登录',
  st_licNewKeyTitle: '新建内测密钥',
  st_licRecipientLabel: '发给谁',
  st_licRecipientPlaceholder: '例如：小王的笔记本',
  st_licValidityLabel: '有效期',
  st_licDaysOption: '{days} 天',
  st_licMaxDevicesLabel: '能用几台电脑',
  st_licDevicesOption: '{count} 台',
  st_licUnlimited: '不限',
  st_licGenerating: '正在生成…',
  st_licGenerateBtn: '生成密钥',
  st_licFreshKeyPrefix: '给「{label}」的密钥，',
  st_licFreshKeyOnce: '只显示这一次',
  st_licFreshKeyColon: '：',
  st_licSectionKeysAria: '内测密钥',
  st_licAllKeysTitle: '全部密钥',
  st_licNoKeys: '还没有密钥。',
  st_licExpiresPrefix: '到期 {time}',
  st_licDevicesCount: '电脑 {used}{max}',
  st_licCreatedAt: '创建于 {time}',
  st_licCollapseBtn: '收起',
  st_licDevicesBtn: '电脑',
  st_licExtend7d: '延长 7 天',
  st_licRestoreBtn: '恢复',
  st_licRevokeBtn: '收回',
  st_licLastSeen: '最近 {time}',
  st_licRemoveThisDevice: '移除这台',
  st_licNoKeyDevices: '还没有电脑用这个密钥。',
  st_licAdminDevicesTitle: '管理员设备',
  st_licNoAdminDevices: '还没有管理员设备。',
  st_licHereTag: '这台',
  st_licAdoptedAt: '设为管理员 {time}',
  st_licRemoveHereTitle: '移除后这台电脑要输入内测密钥才能继续用',
  st_licRemoveOtherTitle: '它下一次核对时失效',
  st_licConfirmRemoveHere: '确认移除这台',
  st_licConfirmRemove: '确认移除',
  st_licRemoveBtn: '移除',

  // CardActionsSettings
  st_caStateDisabled: '未授权',
  st_caStateWaiting: '等待监控器加载',
  st_caStateConnecting: '正在连接',
  st_caStateConnected: '已连接',
  st_caStateReconnecting: '正在重连',
  st_caStateError: '连接或签名密钥不可用，请检查应用和网络',
  st_caStateDisconnected: '连接中断',
  st_caStateStopped: '已停止',
  st_caStateUnknown: '状态未知',
  st_caErrLoad: '卡片动作状态读取失败',
  st_caErrSave: '卡片动作授权保存失败',
  st_caTitle: '飞书卡片操作',
  st_caDesc:
    '启用后，此通知群原消息的收件人可以直接确认对应告警，或将同一主机、目标和规则实例静音 1 小时。其他告警组不受影响，确认后恢复仍会通知。',
  st_caSetupHint:
    '先在自己的飞书应用后台将卡片回传交互配置为长连接接收，并订阅 card.action.trigger。同一应用只连接一台监控器；连接成功后产生的新触发卡片才带操作按钮。',
  st_caGroupLabel: '通知群',
  st_caGroupAria: '卡片操作通知群',
  st_caAuthorizedPrefix: '已授权 · ',
  st_caLoadingStatus: '正在读取授权状态…',
  st_caSaving: '正在保存…',
  st_caRevokeBtn: '撤销卡片操作',
  st_caEnableBtn: '启用卡片操作',
  st_caRefreshBtn: '刷新连接状态',
  st_caReadOnlyWhat: '开关卡片操作',
  st_caEmptyTitle: '先接入飞书应用通知群',

  // FeishuInspection
  st_feishuErrStatus: '飞书状态读取失败',
  st_feishuStepOk: '已完成',
  st_feishuStepError: '出错',
  st_feishuStepAction: '需要你操作',
  st_feishuStepChecking: '检查中',
  st_feishuCredsFailed: '应用凭证检查未通过，请先检查应用凭据；后续步骤尚未完成。',
  st_feishuAutoCheckHint: '每 5 秒自动检查；离开本页停止。',
  st_feishuNeedTokenHint: '更换为可配置或管理员访问令牌后检查。',
  st_feishuCheckingBtn: '正在检查…',
  st_feishuRecheckBtn: '重新检查',
  st_feishuStep2Title: '2. 检查机器人能力',
  st_feishuBotEnabledPrefix: '机器人已启用：',
  st_feishuAppBotFallback: '应用机器人',
  st_feishuBotGuide1: '打开开发者后台，进入自己的应用。',
  st_feishuBotGuide2: '在“应用能力 → 添加应用能力”中选择“机器人”并启用。',
  st_feishuEnableBotLink: '开启机器人 ↗',
  st_feishuStep3Title: '3. 开通权限',
  st_feishuPermSendCard: '发送告警卡片',
  st_feishuPermReadChat: '读取机器人所在的群',
  st_feishuPermExtra: '飞书接口要求的附加权限',
  st_feishuPermReadChatDesc: '自动发现告警群，无需手动查找群的信息。',
  st_feishuPermGranted: '已开通',
  st_feishuPermMissing: '未开通',
  st_feishuPermGuide1: '打开权限页面，开通列出的应用身份权限。',
  st_feishuPermGuide2: '在“版本管理与发布”创建并发布新版本；企业要求审批时等待管理员审批。',
  st_feishuPermGuide3: '返回本页，开通结果会自动刷新。',
  st_feishuGrantPermLink: '一键开通权限 ↗',
  st_feishuOpenConsoleLink: '打开开发者后台 ↗',
  st_feishuStep4Title: '4. 发现告警群',
  st_feishuChatGuide1: '在飞书里打开接收告警的群。',
  st_feishuChatGuide2: '进入“设置 → 群机器人 → 添加机器人”。',
  st_feishuChatGuide3: '搜索“{bot}”并添加。',
  st_feishuChatNotFoundHint: '搜不到时，检查应用已发布、本人在应用可用范围内、机器人能力已启用。',
  st_feishuMembersUnknown: '人数未知',
  st_feishuMembersCount: '{count} 人',
  st_feishuNewChatBadge: '新发现',
  st_feishuChatsLoadErr: '群列表读取失败',
  st_feishuChatsEmpty: '尚未发现机器人所在的群',
  st_feishuChatsEmptyNote: '加入后会自动出现在这里。',
  st_feishuTechDetails: '技术详情',

  // FeishuSetup
  st_feishuHumanTitle: '需要你配合的操作',
  st_feishuHumanStep1:
    '首次接入时，在飞书开发者后台创建企业自建应用并启用机器人；应用密钥只在本机安全表单填写，不发给 Agent。已有凭证时跳过。',
  st_feishuHumanStep2:
    '按 Agent 给出的官方链接开通缺少的权限，完成需要本人的发布或审批；Agent 会继续核验结果。',
  st_feishuHumanStep3: '把机器人添加到接收告警的群，并把准确的群名称告诉 Agent。',
  st_feishuHumanStep4:
    '收到测试卡片后回复 Agent“已收到”；确认收件后由 Agent 保存通知渠道并关联已确认的规则。',
  st_feishuOpenFeishuConsole: '打开飞书开发者后台 ↗',
  st_feishuHumanFooter:
    '首次保存应用凭据需要本机管理员访问权限。Agent 不索取或读出 App Secret，也不会替你确认已收到消息。',
  st_feishuManualCollapse: '收起手动接入',
  st_feishuManualExpand: '手动填写凭证或手动接入（可选）',
  st_feishuErrSaveApp: '应用保存失败',
  st_feishuStep1Title: '1. 填写应用凭据',
  st_feishuUseExistingApp: '使用已接入的应用',
  st_feishuAppAria: '应用',
  st_feishuAddAnotherApp: '接入另一个应用',
  st_feishuAppGuide1: '在飞书开发者后台创建企业自建应用。',
  st_feishuAppGuide2: '在“凭证与基础信息”复制应用的 App ID 和 App Secret。',
  st_feishuPlatformLabel: '平台',
  st_feishuPlatformFeishu: '飞书',
  st_feishuSecretNote: '凭据加密保存在监控器电脑上；提交后清空此处的 Secret。',
  st_feishuVerifyingBtn: '正在验证…',
  st_feishuVerifySaveBtn: '验证并保存应用',
  st_feishuReadOnlyCreds: '保存飞书应用凭据',
  st_feishuCliHintPrefix: '也可以在这台电脑的 PowerShell 里运行 ',
  st_feishuCliHintSuffix: '，按提示完成。',
  st_feishuCredsSavedMsg: '应用凭据已加密保存，接下来检查机器人、权限和群。',
  st_feishuReadOnlyInspect: '检查和配置飞书应用',
  st_feishuStep5Title: '5. 发送测试并确认收件',
  st_feishuPickGroupEmptyTitle: '先在上一步勾选接收告警的群',
  st_feishuPickGroupEmptyNote: '可以选择多个群，各自设置模板和告警范围。',
  st_feishuFinishPrevSteps: '完成前面的应用、权限和选群步骤后继续',
  st_feishuErrSaveGroup: '群保存失败',
  st_feishuGroupSettingsAria: '{name}的通知设置',
  st_feishuGoToRules: '去规则通知设置中添加',
  st_feishuViewChannels: '查看通知渠道',
  st_feishuContinueEdit: '继续修改',
  st_feishuDefaultTemplate: '默认卡片模板',
  st_feishuAlertScope: '告警范围',
  st_feishuPolicyKeep: '保留已有筛选条件',
  st_feishuPolicyAll: '全部告警',
  st_feishuPolicyCritical: '只要严重告警',
  st_feishuPolicyWarning: '严重和警告',
  st_feishuAttachRulesLegend: '把这个群加入哪些规则',
  st_feishuNoRulesNote: '尚无规则。保存后可在规则通知设置里添加。',
  st_feishuIncompatibleRules: '所选规则的级别不在告警范围内，请取消勾选：{rules}。',
  st_feishuSendTestCardBtn: '发送测试卡片',
  st_feishuReceivedQuestion: '群里收到了吗？',
  st_feishuReceivedSaveBtn: '收到了，保存',
  st_feishuNotReceivedBtn: '没收到',
  st_feishuMissedTitle: '尚未保存这个群。请依次检查：',
  st_feishuMissed1: '选中的群是否正确，是否已把机器人加入这个群。',
  st_feishuMissed2: '开发者后台是否启用了机器人能力。',
  st_feishuMissed3: '应用是否已发布，权限是否已生效。',
  st_feishuMissedFooter: '倒计时结束后可重新发送。',

  // templates.ts
  st_tplSevResolved: '恢复',
  st_tplFieldHost: '主机',
  st_tplFieldTarget: '目标',
  st_tplFieldStartedAt: '开始时间',
  st_tplFieldDuration: '持续时长',
  st_tplFieldValue: '当前值',
  st_tplColorBlue: '蓝色',
  st_tplColorWathet: '浅蓝',
  st_tplColorTurquoise: '青色',
  st_tplColorGreen: '绿色',
  st_tplColorYellow: '黄色',
  st_tplColorOrange: '橙色',
  st_tplColorRed: '红色',
  st_tplColorCarmine: '洋红',
  st_tplColorViolet: '紫罗兰',
  st_tplColorPurple: '紫色',
  st_tplColorIndigo: '靛蓝',
  st_tplColorGrey: '灰色',
  st_tplVarSummary: '告警摘要',
  st_tplVarId: '告警编号',
  st_tplVarState: '触发或恢复',
  st_tplVarStartedAt: '开始时间',
  st_tplVarResolvedAt: '恢复时间',
  st_tplVarDuration: '持续时长',
  st_tplVarRuleName: '规则名称',
  st_tplVarTargetName: '目标名称',
  st_tplVarTargetTags: '目标标签列表',
  st_tplVarHostName: '主机名称',
  st_tplVarValue: '当前值',
  st_tplVarSeverityIcon: '级别图标',
  st_tplVarSeverityText: '级别文字',
  st_tplVarDashboardUrl: '面板地址',
  st_tplVarProcesses: '进程列表',
  st_tplVarEvents: '故障前后事件，最多 5 条',
  st_tplVarLogTail: '日志末尾',
  st_tplVarDiagnosis: '诊断建议',
  st_tplVarAlerts: '汇总告警列表',
  st_tplRawResolvedTitle: '已恢复：{rule}',
  st_tplRawResolvedBody: '{target}，持续 {duration}',
  st_tplRuleNotFound: '规则已不存在，请刷新后重试',

  // TemplateLibrary
  st_tplLibTitle: '卡片模板',
  st_tplLibRefresh: '刷新模板',
  st_tplLibNew: '新建模板',
  st_tplLibLoading: '正在读取模板',
  st_tplLibEmpty: '尚无卡片模板',
  st_tplErrPreview: '预览读取失败',
  st_tplBadgePreset: '预设模板',
  st_tplBadgeCustom: '自定义模板',
  st_tplCustomizeBtn: '基于此模板自定义',
  st_tplEditBtn: '编辑模板',
  st_tplPreviewResolvedLabel: '{name} · 恢复预览',
  st_tplPreviewFiringLabel: '{name} · 触发预览',
  st_tplPreviewLoading: '正在读取触发和恢复预览',
  st_tplRuleSaved: '已更新该规则的卡片模板。',
  st_tplRuleSaveErr: '规则模板保存失败',
  st_tplRuleTemplatesTitle: '规则的卡片模板',
  st_tplReadOnlyTag: '只能查看',
  st_tplRuleSelectAria: '{name}的卡片模板',
  st_tplFollowGroupDefault: '跟随群默认模板',
  st_tplRulesLoading: '正在读取规则',
  st_tplRulesEmpty: '尚无告警规则',
  st_tplRuleNotifSaved: '规则的通知渠道已更新。',
  st_tplRuleNotifSaveErr: '规则通知保存失败',
  st_tplBreadNotif: '通知',
  st_tplRuleNotifTitle: '规则通知设置',
  st_tplRuleNotifLead: '选择每条规则的通知渠道；不修改规则的触发条件。',
  st_tplChannelsTitle: '通知渠道',
  st_tplReadOnlyRuleTpl: '保存规则的卡片模板',
  st_tplRuleScopeHint: '渠道的告警范围必须包含这条规则的级别，否则保存会提示错误。',
  st_tplSaveChannelsBtn: '保存通知渠道',

  // TemplateEditor
  st_tplCustomSuffix: '{name}自定义',
  st_tplErrRawType: '卡片 JSON 必须是对象或 JSON 模板字符串',
  st_tplErrJsonSyntax: 'JSON 语法错误：{error}',
  st_tplErrJsonInvalid: 'JSON 格式无效',
  st_tplErrPreviewValidate: '预览校验失败',
  st_tplErrInvalidId: '请填写由小写字母、数字或连字符组成的自定义模板代号',
  st_tplSavedNotice: '模板已校验并保存。',
  st_tplErrSave: '模板保存失败',
  st_tplEditorCrumb: '模板编辑',
  st_tplEditorTitleCustom: '自定义卡片模板',
  st_tplEditorTitleEdit: '编辑卡片模板',
  st_tplEditorLead: '先预览触发和恢复效果，再保存或试发。',
  st_tplBackToNotif: '返回通知',
  st_tplReadOnlySave: '保存和试发模板（草稿和预览照常可用）',
  st_tplSettingsTitle: '模板设置',
  st_tplNameLabel: '模板名称',
  st_tplIdLabel: '模板代号',
  st_tplIdPlaceholder: '例如 oncall',
  st_tplIdHint: '只用小写字母、数字和连字符；预设模板另存为自定义模板。',
  st_tplModeAria: '编辑模式',
  st_tplModeBasic: '基础模式',
  st_tplModeRaw: '高级模式',
  st_tplModeHint: '两种模式分别保留本页草稿，只保存当前模式的内容。',
  st_tplRawLabel: '卡片 JSON',
  st_tplCardkitLink: '去飞书卡片搭建工具设计 ↗',
  st_tplRawHint: '可粘贴完整卡片对象，或包含 firing、resolved 的两个状态对象。这里只编辑 raw 内容。',
  st_tplVarsSummary: '模板变量与用法',
  st_tplVarsDesc:
    '文字变量使用双花括号；时间已格式化。列表可用 join，range 仅支持 Alerts、Processes、Target.Tags，不能嵌套。',
  st_tplSavingBtn: '正在校验并保存…',
  st_tplSaveBtn: '校验并保存模板',
  st_tplLivePreview: '实时预览',
  st_tplPreviewStateAria: '预览状态',
  st_tplPreviewValidating: '正在后端校验预览…',
  st_tplCurrentPreviewAria: '当前模板预览',
  st_tplPreviewFixFields: '修正字段后显示预览',
  st_tplPreviewWaiting: '等待模板内容',
  st_tplBasePreset: '基础预设',
  st_tplPresetStandard: '标准',
  st_tplPresetCompact: '简洁',
  st_tplPresetDetailed: '排查',
  st_tplPresetDigest: '汇总',
  st_tplTitleLabel: '标题',
  st_tplTitlePlaceholder: '沿用预设标题',
  st_tplColorsLegend: '标题颜色',
  st_tplCompactNoColor: '简洁卡片没有标题栏，不使用标题颜色。',
  st_tplFieldsLegend: '内置字段与顺序',
  st_tplFieldsHint: '标准和排查卡片显示这些字段；简洁和汇总沿用各自布局。',
  st_tplMoveUp: '上移{field}',
  st_tplMoveDown: '下移{field}',
  st_tplExtraFieldsLegend: '附加字段',
  st_tplExtraFieldName: '字段名称',
  st_tplExtraFieldValue: '字段内容',
  st_tplRemoveExtraFieldAria: '移除附加字段{index}',
  st_tplRemoveBtn: '移除',
  st_tplAddExtraField: '添加附加字段',
  st_tplMentionLegend: '提醒谁',
  st_tplMentionWhen: '{state}时',
  st_tplMentionNone: '不提醒成员',
  st_tplMentionAll: '所有人',
  st_tplMentionUsers: '指定成员',
  st_tplMemberIdLabel: '成员标识',
  st_tplMemberIdPlaceholder: '多个成员以逗号分隔',
  st_tplButtonsLegend: '按钮',
  st_tplButtonTextLabel: '按钮文字',
  st_tplButtonUrlLabel: '跳转地址',
  st_tplRemoveButtonAria: '移除按钮{index}',
  st_tplAddButton: '添加按钮',
  st_tplNoteLabel: '底部备注',

  // Notifications
  st_notifKindFeishuApp: '飞书应用',
  st_notifKindFeishuWebhook: '飞书自定义机器人',
  st_notifKindWebhook: '通用 Webhook',
  st_notifKindToast: 'Windows 通知',
  st_notifKindToastAndroid: 'Android 系统通知',
  st_notifKindFeishuPersonal: '飞书个人通知',
  st_notifTestAction: '发送测试通知',
  st_notifTestSent: '测试通知已发送到 {name}',
  st_notifLeadAndroid: '管理 Android 系统通知防打扰、全局暂停、免打扰时段、静音规则、发送记录与飞书渠道。',
  st_notifLeadDesktop: '管理桌面弹窗防打扰、全局暂停、免打扰时段、静音规则、发送记录与飞书渠道。',
  st_notifConnectFeishuBtn: '接入飞书',
  st_notifToastPanelAndroid: 'Android 系统通知与防打扰',
  st_notifToastPanelDesktop: 'Windows 桌面弹窗与防打扰',
  st_notifToastPanelExtra: '单通道合并 · 声音冷却',
  st_notifColChannel: '渠道',
  st_notifColType: '类型',
  st_notifColStatus: '状态',
  st_notifColDefaultTpl: '默认模板',
  st_notifColFilter: '筛选条件',
  st_notifColTest: '测试',
  st_notifEnabled: '已启用',
  st_notifDisabled: '已停用',
  st_notifNoCard: '不使用卡片',
  st_notifFilterSeverity: '级别',
  st_notifFilterTags: '标签',
  st_notifFilterCollectors: '主机',
  st_notifFilterEntry: '{key}：{values}',
  st_notifFilterSep: '；',
  st_notifFilterAll: '全部接收',
  st_notifSendingShort: '发送中…',
  st_notifSendTestShort: '发测试',
  st_notifChannelsEmpty: '还没有设置通知渠道',
  st_notifViewFeishuSetup: '查看飞书接入步骤',
  st_notifAppKeychainHint: '{platform} · 凭据通过密钥库管理',
  st_notifAppsEmpty: '还没有接入飞书应用',
  st_notifManageRuleChannels: '管理规则通知渠道',

  // NotificationBell

  // NotificationControls
  st_ncBatch0s: '不合并（立即逐条弹出）',
  st_ncBatch4s: '4 秒（推荐 · 自动合并突发）',
  st_ncBatch10s: '10 秒（合并短时波动）',
  st_ncBatch30s: '30 秒（大幅减少弹窗）',
  st_ncBatch1m: '1 分钟（安静摘要模式）',
  st_ncCooldown0s: '无冷却（每条都响）',
  st_ncCooldown30s: '30 秒内最多响一次',
  st_ncCooldown1m: '1 分钟内最多响一次（推荐）',
  st_ncCooldown3m: '3 分钟内最多响一次',
  st_ncCooldown5m: '5 分钟内最多响一次',
  st_ncCooldown10m: '10 分钟内最多响一次',
  st_ncSoundAuto: '智能（仅严重/警告响铃，恢复静音）',
  st_ncSoundSilent: '始终静音（只显示卡片，不响铃）',
  st_ncSoundAlways: '每次响铃（仍受声音冷却保护）',
  st_ncGatePause: '暂停告警通知',
  st_ncGlobalPausedToast: '已全局暂停通知（{label}）',
  st_ncGlobalPausedSub: '监控状态仍会正常记录',
  st_ncGateResume: '恢复告警通知',
  st_ncGlobalResumedToast: '已恢复全部告警通知',
  st_ncPausedTitle: '全部告警通知已暂停（免打扰）',
  st_ncUnpausedTitle: '全局暂停 / 一键免打扰',
  st_ncPausedSummary: '至 {time} 自动恢复 · {remaining}',
  st_ncPausedSuppressed: ' · 已暂缓 {count} 条通知',
  st_ncPausedReason: ' · 原因：{reason}',
  st_ncUnpausedHint: '临时维护、开会或专注工作时一键安静；监控检测和历史记录不受影响。',
  st_ncResumingBtn: '正在恢复…',
  st_ncResumeNowBtn: '立即恢复通知',
  st_ncDurUntil9am: '至今晚/明早 09:00',
  st_ncPauseDurBtn: '暂停 {label}',
  st_ncCustomLabel: '自定义',
  st_ncCustomDurPlaceholder: '如 2h',
  st_ncCustomDurAria: '自定义暂停时长',
  st_ncPauseReasonPlaceholder: '原因（选填）',
  st_ncPauseReasonAria: '暂停原因',
  st_ncPauseBtn: '暂停',
  st_ncQuietSameTimeWarn: '免打扰开始与结束时间不能相同',
  st_ncGateSaveAndroid: '保存系统通知设置',
  st_ncGateSaveDesktop: '保存桌面弹窗设置',
  st_ncSavedAndroid: '系统通知设置已保存',
  st_ncSavedDesktop: '桌面弹窗设置已保存',
  st_ncSavedSummary: '合并窗口 {batch} · 声音冷却 {cooldown}',
  st_ncDisabledAndroid: '已停用本机系统通知',
  st_ncDisabledDesktop: '已停用本机桌面弹窗',
  st_ncSaveFailed: '保存失败',
  st_ncSaveFirstAndroid: '请先点击“保存设置”启用本机系统通知渠道',
  st_ncSaveFirstDesktop: '请先点击“保存设置”启用本机桌面弹窗渠道',
  st_ncGateTestDesktop: '发送测试弹窗',
  st_ncTestSentAndroid: '测试通知已发出',
  st_ncTestSentDesktop: '测试弹窗已发出',
  st_ncTestSentHintAndroid: '请留意手机顶部系统通知栏',
  st_ncTestSentHintDesktop: '请留意电脑右下角 Windows 通知',
  st_ncTestFailedAndroid: '发送测试通知失败',
  st_ncTestFailedDesktop: '发送测试弹窗失败',
  st_ncPrevBatchTitle: '4 条告警变更（2 严重 · 1 警告 · 1 恢复）',
  st_ncPrevBatchLine1: 'Web API · HTTP 探测超时 (5002ms)',
  st_ncPrevBatchLine2: 'PostgreSQL · 端口 5432 无响应 · 另外 2 条…',
  st_ncPrevBatchAttr: '{host} · 合并窗口 {batch} · 14:32',
  st_ncPrevResolvedTitle: '已恢复 · Web API',
  st_ncPrevResolvedLine1: 'HTTP 200 OK · 响应 28ms',
  st_ncPrevResolvedLine2: '本次异常持续 3 分钟 · 5 分钟后自动收起',
  st_ncPrevResolvedAttr: '{host} · 静默通知 · 14:35',
  st_ncPrevViewDetails: '查看详情',
  st_ncPrevCritTitle: '严重 · Web API 无响应',
  st_ncPrevCritLine1: 'HTTP 探测连续失败 3 次（当前超时 5002ms）',
  st_ncPrevCritLine2: '目标地址 http://127.0.0.1:8080/health',
  st_ncPrevViewDiag: '查看诊断',
  st_ncEnableAndroid: '启用 Android 系统通知',
  st_ncEnableDesktop: '启用本机 Windows 桌面弹窗',
  st_ncEnableHintAndroid: '关闭后不再推送本机系统通知栏提醒，告警仍可在应用内通知中心查看。',
  st_ncEnableHintDesktop: '关闭后不再在本机右下角弹出，全屏游戏/演示模式下会自动静默收入通知中心。',
  st_ncNotConfiguredAndroid: '（当前未配置通知渠道，保存后自动创建）',
  st_ncNotConfiguredDesktop: '（当前未配置弹窗渠道，保存后自动创建）',
  st_ncSoundPolicyLabel: '提示音策略',
  st_ncSoundPolicyHint: '避免每次恢复或小波动都响铃打扰',
  st_ncBatchLabel: '突发合并窗口',
  st_ncBatchHint: '窗口内多条告警自动合为 1 张摘要卡片；瞬时抖动自动抵消',
  st_ncCooldownLabel: '提示音冷却时间',
  st_ncCooldownHintAndroid: '冷却期内后续通知自动静音，绝不连续叮咚轰炸',
  st_ncCooldownHintDesktop: '冷却期内后续弹窗自动静音，绝不连续叮咚轰炸',
  st_ncResolvedAndroid: '服务恢复时发送提醒',
  st_ncResolvedDesktop: '服务恢复时发送弹窗',
  st_ncResolvedHintAndroid: '默认静默推送并自动替换同告警的旧通知，避免恢复提醒频繁打扰。',
  st_ncResolvedHintDesktop: '默认静默推送并在 5 分钟后自动从通知中心收起，同时替换同告警的旧弹窗。',
  st_ncQuietTitle: '夜间免打扰时段（Quiet Hours）',
  st_ncQuietHint: '按本机 24 小时制时间生效，支持跨午夜（如 23:00 至 08:00）',
  st_ncQuietToggleAria: '启用夜间免打扰时段',
  st_ncQuietStart: '开始时间',
  st_ncQuietEnd: '结束时间',
  st_ncQuietBehavior: '免打扰行为',
  st_ncQuietModeSilent: '静默收入通知中心（不响铃）',
  st_ncQuietModeSuppress: '直接跳过（仅记入日志）',
  st_ncQuietAllowCritical: '严重（critical）告警例外提醒',
  st_ncPreviewTitleAndroid: 'Android 通知卡片实时预览',
  st_ncPreviewTitleDesktop: 'Windows 桌面弹窗实时预览',
  st_ncPreviewSampleAria: '弹窗预览样例',
  st_ncSampleCritical: '严重告警',
  st_ncSampleBatch: '合并摘要',
  st_ncSampleResolved: '恢复提醒',
  st_ncPreviewAudible: '轻响（冷却 {cooldown}）',
  st_ncPreviewSilentCard: '静音卡片',
  st_ncPreviewQuietBadge: '免打扰 {start}–{end}',
  st_ncSaveBtnAndroid: '保存通知设置',
  st_ncSaveBtnDesktop: '保存弹窗设置',
  st_ncSavedBtn: '已保存',
  st_ncEnableSaveAndroid: '启用并保存系统通知',
  st_ncEnableSaveDesktop: '启用并保存桌面弹窗',
  st_ncTestBtnAndroid: '发送测试通知',
  st_ncTestBtnDesktop: '发送测试弹窗',
  st_ncRevertBtn: '还原未保存修改',
  st_ncParen: '（{text}）',
  st_ncHistAria: '通知发送记录',
  st_ncHistTitle: '最近发送记录',
  st_ncHistFilterAria: '记录状态筛选',
  st_ncHistFilterAll: '全部',
  st_ncHistEmpty: '暂无符合条件的通知发送记录。',
  st_ncHistColAlert: '告警',
  st_ncHistColResult: '结果',

  // AndroidSettings
  st_andErrInvalidHost: '请输入有效的内网或 Tailscale 地址，例如 100.64.0.10:7444',
  st_andErrSwitchHost: '切换远程主机失败，请检查地址后重试',
  st_andDialogTitle: '连接模式与主机切换',
  st_andBuiltInTitle: '本机内置引擎 + 云同步（推荐）',
  st_andBuiltInDesc:
    '在手机本机运行完整 lgmon 引擎，4G/5G/Wi-Fi 下随时登录云同步查看全部电脑与服务器，并远程调用波西米亚。',
  st_andSwitchLocalBtn: '切回本机',
  st_andActiveBadge: '当前使用',
  st_andDirectLabel: '直连局域网 / Tailscale 电脑端 lgmon',
  st_andDirectPlaceholder: '100.64.0.10:7444 或 http://192.168.1.10:7444',
  st_andAliasLabel: '备注名称（选填）',
  st_andAliasPlaceholder: '例如：家里台式机',
  st_andConnectBtn: '连接远程主机',
  st_andSavedHostsTitle: '已保存的远程主机',
  st_andConnectedBadge: '已连接',
  st_andRemoveHostAria: '删除主机',
  st_andGroupTitle: 'Android 客户端',
  st_andGroupNote: '控制手机端内置引擎、远程电脑直连、后台保活服务、系统通知权限与 APK 应用内更新。',
  st_andConnModeTitle: '连接模式',
  st_andConnModeRemote: '直连远程主机：{host}',
  st_andConnModeLocal: '本机内置 lgmon 引擎 · {model}',
  st_andSwitchHostBtn: '切换主机',
  st_andLocalMonTitle: '手机本机监控模式',
  st_andLocalMonOn: '已开启：侧边栏将显示手机本机卡片，可在手机上创建本地面板与监控探测。',
  st_andLocalMonOff: '默认关闭（伴侣模式）：专注查看同步的电脑与服务器，不在侧边栏显示空的手机看板。',
  st_andBgTitle: '后台监控保活服务',
  st_andBgHint: '开启前台常驻状态通知，避免系统清理后台进程，确保告警通知与云同步持续在线。',
  st_andNotifPermTitle: 'Android 系统通知权限',
  st_andNotifPermOn: '已开启：告警将按严重级别弹出系统通知，点击直达诊断页。',
  st_andNotifPermOff: '尚未授予通知权限，开启后可即时接收服务异常与恢复提醒。',
  st_andNotifChannelBtn: '通知频道设置',
  st_andNotifEnableBtn: '开启通知权限',
  st_andApkUpdateTitle: 'Android 客户端更新',
  st_andApkRemoteHint: '当前为直连远程主机模式，切回本机内置引擎后可检查并安装 Android 客户端更新。',
  st_andApkDownloading: '正在下载安装包 {pct}%…',
  st_andApkVerifying: '正在核对 SHA-256 校验值…',
  st_andApkPermRequired: '请在系统设置中允许 lgmon 安装未知应用，授权返回后将自动继续安装。',
  st_andApkReady: '安装包已下载并校验完成，点击即可立即安装。',
  st_andApkInstalling: '已拉起系统安装界面…',
  st_andApkError: '更新失败，请重试',
  st_andApkChecking: '正在向 GitHub Releases 检查新版本…',
  st_andApkCheckError: '检查更新失败，请稍后重试',
  st_andApkNewVersion: '发现新版本 v{version}（SHA-256 自动校验）',
  st_andApkUpToDate: '已是最新版本 · v{version}',
  st_andApkCurrentVer: '当前版本 v{version}',
  st_andSwitchToLocalBtn: '切回本机',
  st_andApkContinueBtn: '继续安装',
  st_andApkInstallNowBtn: '立即安装',
  st_andApkDownloadBtn: '下载并安装',
  st_andApkCheckingBtn: '检查中…',
  st_andApkCheckBtn: '检查更新',
  st_andRestartTitle: '重启本机内置引擎',
  st_andRestartBusyHint: '正在重启手机端内置 lgmon 引擎，请稍候…',
  st_andRestartHint: '重新拉起内置 Go 引擎并刷新网络/DNS，所有配置与数据均会保留。',
  st_andRestartingBtn: '重启中…',
  st_andRestartBtn: '重启引擎',
  st_andCacheTitle: '清理界面缓存',
  st_andCacheDoneHint: '界面静态缓存已清理，登录态与监控数据不受影响。',
  st_andCacheHint: '清理 WebView 临时缓存，不影响云同步登录态与本地数据。',
  st_andCacheBtn: '清理缓存',

  // prompts.ts
  st_prDefaultBoardName: '我的服务',
  st_prSetupTitle: '## 0. 接入 lgmon（已经能调用 lgmon 的 MCP 工具就跳过）',
  st_prSetupLeadAll:
    '没有接入、或当前工具集缺少这个任务要用的工具时，你自己在这台电脑的 PowerShell 里运行（不要让我手动运行）：',
  st_prSetupLeadEssential: '没有接入时，你自己在这台电脑的 PowerShell 里运行（不要让我手动运行）：',
  st_prSetupRules:
    '- 需要管理员时会弹出 Windows 授权窗口，由我确认一次；我取消就停下并说明原因，不要反复弹窗。\n' +
    '- 只在内存里读取返回的 JSON；令牌不要出现在聊天、截图、日志、命令行参数或仓库里。\n' +
    '- 能动态连接 MCP 就用返回的配置（令牌通过子进程环境变量传）；不能时用返回的 http 地址和 Authorization 请求头直接发 MCP 请求（initialize、tools/list、tools/call），不要让我重开会话。\n' +
    '- 已经接入就复用，不重复创建令牌。',
  st_prExKeyword: '关键词',
  st_prExOrdersApi: '订单接口',
  st_prExBoardId: '<面板 id>',
  st_prExServiceDesc: '一两句话：做什么、谁在用',
  st_prExParentId: '<主服务 id>',
  st_prExAlertId: '<告警 id>',
  st_prExExtTarget: '那台的服务ID',
  st_prExExtDevice: '那台的设备ID',
  st_prExSvcDepTarget: '对方服务ID',
  st_prExSvcDepDevice: '对方设备ID',
  st_prExSvcDepNote: '说明',
  st_prExDepSiteDesc: '客服每天用的前端',
  st_prExEditTail: '…只传要改的字段',
  st_prAddDiscover:
    '- 找对象：`explore {portsArg}`（也可以是 services、processes、tasks，带 `{qArg}` 缩小范围），结果里的 `suggest` 原样用作参数。不要让我自己查端口或进程名。',
  st_prAddConfirm:
    '- 跟我确认名字和面板后，一次调用建好监控、告警和通知：`add_monitor {example}`。port、process、service、url、task 只给一个。',
  st_prAddParent: '- 附属部分（隧道、网关、数据库、计划任务）也用 add_monitor，加 `"parent":"{parentId}"`。',
  st_prAddEntry:
    '- 我说了怎么访问它（内网 IP、域名、带端口的网址）就同时写 `"entry":"http://10.0.0.5:8080"`；端口服务写同事能打开的地址，不写 127.0.0.1。',
  st_prRulesBlock:
    '## 规则\n' +
    '- 出错时先读 error.message，它会说缺什么、怎么改；ID 用 list_boards、list_monitors 查，不要猜。\n' +
    '- 不要写密钥、令牌和密码；不确定的地方先问我，不要试探着改配置。',
  st_prSecCheck: '## 1. 先看现状',
  st_prSecAsk: '## 2. 问我',
  st_prSecHow: '## {num}. 做法',
  st_prSecDone: '## 完成时',
  st_prAskWhatToMonitor:
    '问我想监控哪些服务（网站、端口、Windows 服务、进程或计划任务），以及它们有没有附属的部分（例如隧道、网关、数据库）。',
  st_prBoardIntro: '请用 lgmon 帮我往面板「{name}」（board: {id}）里加服务。',
  st_prBoardCheck: '调用 `start_here`，再用 `get_board {arg}` 看面板里已经有什么。',
  st_prBoardDone: '把面板地址发给我。',
  st_prFirstBoardCreate:
    '还没有面板时用 `create_board` 建一个，name 使用 {name}{descPart}，不用让我自己建；之后用它的 id 作为 board。',
  st_prFirstBoardDescPart: '，description 使用 {desc}',
  st_prFirstIntroTask: '请用 lgmon 帮我：{task}',
  st_prFirstIntroDefault: '请用 lgmon 帮我监控这台电脑上的服务。',
  st_prFirstCheck: '调用 `start_here`。{board}',
  st_prFirstDoneTask: '告诉我结果和面板地址。',
  st_prFirstDoneDefault: '把面板地址发给我，再问我要不要把告警发到手机（飞书）。',
  st_prStartIntro: '请用 lgmon 帮我照看这台电脑上的服务。',
  st_prStartCheck: '调用 `start_here`，告诉我现在有没有异常（有就先说是哪个服务、从什么时候开始）。',
  st_prStartAskTitle: '## 2. 问我这次要做什么',
  st_prStartAskBody:
    '加服务、改告警、把告警发到飞书、梳理依赖关系、写服务文档，或者查某个服务出过什么问题。',
  st_prStartInvestigate:
    '- 查问题：`get_monitor {idArg}` 看 24 小时、30 天和事件，`list_alerts {allArg}` 看告警记录。',
  st_prStartDone: '告诉我结果和面板地址。',
  st_prFeishuIntro: '请用 lgmon 的完整 MCP 工具帮我接入飞书告警通知。',
  st_prFeishuSec1: '## 1. 先问我两件事',
  st_prFeishuSec1Body:
    '告警要发到哪个飞书群，以及哪些服务或告警规则要发过去（我没想好时默认全部）。不要让我去查群 ID。',
  st_prFeishuSec2: '## 2. 应用凭证',
  st_prFeishuHasApps: '已在本机保存凭证的应用 ID：{apps}；优先复用，多个应用无法唯一确定时先问我。',
  st_prFeishuNoApps:
    '还没有已保存凭证的应用。先指导我创建自建应用、启用机器人，并在本机安全表单保存应用凭证；等我完成，不要向聊天索取 App Secret，也不要读取密钥库。',
  st_prFeishuHow:
    '- 先调用 `start_here`，再读 `get_config(notifiers)` 和 `get_config(rules)`，保留已有渠道、筛选条件和规则。\n' +
    '- 用 `feishu_check` 检查机器人、权限和接入状态；需要我开通权限、发布版本、审批或把机器人拉进群时，只给出必要操作和官方链接，由我完成，你继续检查结果。\n' +
    '- 用 `feishu_list_chats` 找到我指定的群；群未指定、有重名或机器人不在群内时先问我，不要猜、建群或改群成员。\n' +
    '- 我授权你向我指定的群调用 `feishu_test_chat` 发接入测试卡片（同一目的地十秒一次，不要绕过）。发送成功不等于收到；等我回复已收到，才 `feishu_save_chat` 保存渠道，并在 rules 里追加到我确认过的规则，不删除或覆盖原通知。',
  st_prFeishuDone:
    '重新读取配置核对群渠道和规则关联，告诉我已完成的、需要我配合的，以及通知页面地址。应用密钥只在本机输入，不经聊天、截图、日志或仓库。',
  st_prChildIntro: '请用 lgmon 帮我给「{name}」（id: {id}）添加子服务。',
  st_prChildCheck: '`get_monitor {arg}` 看它现在的情况。',
  st_prChildAsk: '它有哪些附属的部分要一起看（例如给它做外网穿透的隧道、网关、数据库、计划任务）。',
  st_prChildParentLine: '- 每个子服务都传 `"parent":"{id}"`。',
  st_prChildDone: '告诉我加了哪些子服务。',
  st_prChangeIntro: '请用 lgmon 帮我修改监控「{name}」（id: {id}）。',
  st_prChangeCheck:
    '`get_monitor {arg}`，用一两句话告诉我它在检查什么、异常多久才告警、通知到哪里，再问我想怎么改。',
  st_prChangeEditMeta:
    '- 名字、说明、角色、访问入口、挂在哪个服务下、依赖：`edit_monitor {editArg}`；depends 是整体替换，先读出已有的再合并。',
  st_prChangeEditProbe:
    '- 检查方式、告警等待时间（for）、严重程度、通知：`add_monitor` 传同一个 `"id":"{id}"` 更新。',
  st_prChangeDone: '告诉我改了什么。',
  st_prDepIntro: '请用 lgmon 帮我把面板「{name}」（board: {id}）的依赖关系图画完整、画准确。',
  st_prDepGoal:
    '目标：第一次看的人从图上就能看懂请求从哪里进来、经过谁、数据落在哪、谁在后台按时跑，以及谁坏了会连累谁。',
  st_prDepSec1Title: '## 1. 收集事实（只读，不改任何东西）',
  st_prDepSec1Body:
    '- `get_board {boardArg}` 看这个面板的服务和子服务；`list_monitors` 看全部服务（依赖可以跨面板）。\n' +
    '- 对每个服务查清它实际连了谁，证据按这个顺序找：\n' +
    '  1. 进程命令行和配置文件里的连接串、上游地址（数据库 DSN、API base URL、nginx/caddy 的 upstream、cloudflared 的 ingress）。\n' +
    '  2. 网络连接：`explore {portsArg}` 看谁在监听；需要时只读地运行 `Get-NetTCPConnection -State Established` 对照进程，看谁连向谁的端口。\n' +
    '  3. 计划任务和守护程序：`explore {tasksArg}` 看谁按时启动谁。\n' +
    '  4. 已有文档：`get_monitor_doc {docArg}`。\n' +
    '- 找不到证据的关系不要猜，列为“待确认”问我。',
  st_prDepSec2To5:
    '## 2. 选对关系（写在使用的一方：A 的 depends 里写 B，表示 A 用到 B）\n' +
    '| relation | 什么时候用 | 例子 |\n' +
    '|---|---|---|\n' +
    '| calls | A 调用 B 的接口 | 前端 → 后端 API |\n' +
    '| data / reads / writes | A 读写 / 只读 / 只写 B 的数据 | API → 订单库（data）；报表 → 只读库（reads） |\n' +
    '| via | A 经由 B 才能被访问或出网 | 网站 → cloudflared 隧道；服务 → 网关 |\n' +
    '| forwards | A 把请求转发给 B（A 是网关或反向代理） | nginx → 应用 |\n' +
    '| runs | A 由 B 启动或按时触发 | 采集脚本 → 计划任务 |\n' +
    '| sends / consumes | A 往 B 发消息 / A 从 B 取消息 | 下单 → 队列（sends）；worker → 队列（consumes） |\n' +
    '| auth | A 的登录走 B | 应用 → 统一登录 |\n' +
    '| syncs | A 和 B 双向同步 | 两地的文件同步 |\n' +
    '| replicates / backup | A 复制到 / 备份到 B | 主库 → 从库；数据库 → NAS |\n' +
    '| fallback | A 出故障时切换到 B | 主接口 → 备用接口 |\n' +
    '| monitors | A 检查 B | 健康检查脚本 → 网站 |\n' +
    '| uses | 以上都不贴切 | |\n' +
    '- B 坏了 A 还能部分工作的，加 `"optional": true`。\n' +
    '- `note` 写一句具体内容：库名或表、端口、队列名、域名，例如 `"订单库 orders，5432"`。\n' +
    '- 只为一个服务存在的附属部分（它专用的隧道、数据库）用 `parent` 挂成子服务；被多个服务共用的不要挂，用 depends 连。\n' +
    '- 面板外的第三方依赖（云接口、短信服务）可以 `add_monitor` 成 `"role":"external"` 的服务再连上。\n' +
    '- 用到我另一台电脑（同一个 lgmon 云账号）上的服务时，不要在这台重复加监控：`list_external_services` 找到它，在 depends 里写 `{extDepObj}`。它会显示在面板的「外部依赖」区，不参与本机告警。\n' +
    '\n' +
    '## 3. 先给我看\n' +
    '列一张表：使用方 → 被使用方、relation、optional、note、证据来源，以及每个服务打算写的 role 和 description。等我确认或修改。\n' +
    '\n' +
    '## 4. 写入（每个服务一次调用）\n' +
    '`edit_monitor {editExObj}`\n' +
    '- depends 是整体替换：先 `get_monitor` 读出已有的依赖，合并后再写，不要丢掉原来的。\n' +
    '- role 只能是 web、api、app、database、cache、queue、storage、tunnel、gateway、worker、scheduler、ai、mcp、external。\n' +
    '- 值得记下部署、启动和排障的服务，用 `put_monitor_doc` 写一篇短文档，用 [[服务ID]] 引用其他服务，放一个 ```deps 代码块画它的上下游。\n' +
    '\n' +
    '## 5. 核对\n' +
    '再 `get_board` 一遍：每个服务都有 role 和 description，没有孤立的服务（真的独立就说明为什么）。我可以在关系图右上角点“Markdown”把整张图复制给你核对。',
  st_prDepRuleExtra: '- 只改说明、角色、依赖和文档；不改监控方式、告警和通知。',
  st_prDepDone: '告诉我改了哪些服务，以及面板“关系”视图的地址。',
  st_prDocIntro: '请用 lgmon 帮我给服务「{name}」（id: {id}）写一篇文档。',
  st_prDocCheck: '`get_monitor {arg}` 和 `get_monitor_doc {arg}` 看它的情况和已有文档。',
  st_prDocSec2Title: '## 2. 查清楚',
  st_prDocSec2Body:
    '在这台电脑上查清它是什么、部署在哪、怎么启动和停止、依赖哪些服务、出问题先查什么；查不到的问我。',
  st_prDocSec3Title: '## 3. 写',
  st_prDocSec3Body:
    '`put_monitor_doc {putArg}`，Markdown 结构：\n' +
    '- 开头一段话说清它是做什么的；然后 `## 概览`、`## 依赖`、`## 启动与停止`、`## 排障`。\n' +
    '- 提到其他服务写 [[服务ID]]；在“依赖”里放一个 ```deps 代码块画上下游。\n' +
    '- 需要提醒的写成 `> [!NOTE]` 或 `> **注意** …`；命令放进代码块。\n' +
    '- 还没有说明的话，用 `edit_monitor` 补一句 description。',
  st_prDocDone: '告诉我写好了，以及服务页面地址。',
  st_prEditDocIntro: '请用 lgmon 帮我修改服务「{name}」（id: {id}）的已有文档。',
  st_prEditDocSec1Title: '## 1. 先读现有文档',
  st_prEditDocSec1Body: '先调用 `get_monitor {arg}` 和 `get_monitor_doc {arg}`，完整读出当前文档内容。',
  st_prEditDocSec2Title: '## 2. 问我要改什么',
  st_prEditDocSec2Body:
    '用一两句话概括文档现在有哪些章节，再问我想补充、修正或删改哪部分（如果我让你按本机现状同步，就只读核实部署目录、启动命令、端口和依赖后再改）。',
  st_prEditDocSec3Title: '## 3. 谨慎修改并保存',
  st_prEditDocSec3Body:
    '- 保留原有的有效说明、排障经验、`[[服务ID]]` 链接和 ```deps 依赖块，不要整篇重写丢掉旧内容。\n' +
    '- 用 `put_monitor_doc {putArg}` 保存。',
  st_prEditDocDone: '告诉我改了文档里的哪些部分。',
  st_prSvcDepIntro: '请用 lgmon 帮我修改服务「{name}」（id: {id}）的依赖关系。',
  st_prSvcDepSec1Title: '## 1. 先看现有依赖',
  st_prSvcDepSec1Body:
    '调用 `get_monitor {arg}` 和 `list_monitors`（若涉及我另一台电脑的服务，再调用 `list_external_services`）。',
  st_prSvcDepSec2Title: '## 2. 问我要怎么改',
  st_prSvcDepSec2Body: '先列出它当前的上下游关系，再问我要新增、修改还是删除哪些依赖连接。',
  st_prSvcDepSec3Title: '## 3. 合并写入',
  st_prSvcDepSec3Body:
    '- `edit_monitor` 的 `depends` 是整体替换：务必保留原有未改动的依赖，合并后再写。\n' +
    '- 关联同账号另一台电脑的服务时写 `{extArg}`。\n' +
    '- 如果要改「用到它的服务」，去修改那个上游服务的 `depends`（目标指向 `{id}`）。',
  st_prSvcDepRuleExtra: '- 只改依赖关系、角色或简介；不改探测方式、告警和通知。',
  st_prSvcDepDone: '告诉我更新后的上下游关系。',
  st_prDocsIntroBoard: '请用 lgmon 帮我给面板「{name}」（board: {id}）里的服务写文档或修改已有文档。',
  st_prDocsIntroAll: '请用 lgmon 帮我给服务写文档或修改已有文档。',
  st_prDocsCheckBoard: '调用 `get_board {arg}` 查看面板里的服务以及哪些已有文档（`hasDoc`）。',
  st_prDocsCheckAll: '调用 `start_here` 和 `list_monitors` 查看所有服务以及哪些已有文档（`hasDoc`）。',
  st_prDocsCheckAsk: '问我要给哪个（或哪几个）服务写文档、还是修改哪篇已有文档。',
  st_prDocsSec2Title: '## 2. 查清楚并写入',
  st_prDocsSec2Body:
    '- 先调用 `get_monitor {idArg}` 和 `get_monitor_doc {idArg}` 读出已有文档，修改时保留原有的有效内容。\n' +
    '- 在这台电脑上只读地核实部署目录、启动/停止命令、端口和依赖关系；查不到的先问我。\n' +
    '- 用 `put_monitor_doc {putArg}` 保存：建议包含 `## 概览`、`## 依赖`（用 `[[服务ID]]` 引用服务并放 ```deps 代码块）、`## 启动与停止`、`## 排障`；提醒项用 `> [!NOTE]` / `> [!WARNING]`。',
  st_prDocsDone: '列出写好或修改过的服务文档，以及对应的服务页面地址。',
  st_prEditSvcIntroBoard: '请用 lgmon 帮我修改面板「{name}」（board: {id}）里已有的服务或添加子服务。',
  st_prEditSvcIntroAll: '请用 lgmon 帮我修改已有的服务或添加子服务。',
  st_prEditSvcCheckBoard:
    '调用 `get_board {arg}`，问我想改哪个服务（改名、简介、角色、访问地址、挂载子服务）或删哪个服务。',
  st_prEditSvcCheckAll: '调用 `start_here` 和 `list_monitors`，问我想改哪个服务或给哪个主服务挂子服务。',
  st_prEditSvcHow:
    '- 改名称、说明、角色、访问入口、parent、依赖：`edit_monitor {editArg}`（改 depends 前先读已有依赖合并）。\n' +
    '- 挂载子服务（隧道、网关、数据库、计划任务）：`add_monitor` 并传 `"parent":"{parentId}"`。\n' +
    '- 删除服务前必须先向我确认，再调用 `remove_monitor`。',
  st_prEditSvcDone: '告诉我修改了哪些服务。',
  st_prLanIntro: '请用 lgmon 帮我配置内网共享，或申请查看同事的监控面板。',
  st_prLanCheck:
    '调用 `lan_status`、`lan_requests` 和 `lan_grants`，告诉我当前内网可见与内网只读网页是否开启、有哪些申请或授权，再问我这次想做什么。',
  st_prLanHow:
    '- 开启/关闭内网可见或内网浏览器只读访问：`lan_configure {visArg}` 或 `{webArg}`。\n' +
    '- 发现附近同事：`lan_discover`；申请查看面板：`lan_request`（把 6 位配对码发给我核对）。\n' +
    '- 同意申请或撤销授权前必须经我明确同意，再调用 `lan_approve` / `lan_revoke`。',
  st_prDiagIntro: '请用 lgmon 帮我查清楚服务为什么出问题。',
  st_prDiagCheck: '`start_here`；`list_alerts {allArg}` 看最近的告警；问我是哪个服务（我没说就挑正在异常的那个）。',
  st_prDiagSec2Title: '## 2. 查',
  st_prDiagSec2Body:
    '- `get_monitor {idArg}`：24 小时和 30 天的状态、事件、子服务，找出第一次异常的时间。\n' +
    '- 进程或服务退出的告警：`get_alert_events {alertArg}` 看前后 60 秒的系统事件。\n' +
    '- 在这台电脑上只读地看日志、端口和进程，说明根因；依赖关系图里它用到的服务也一起看。',
  st_prDiagSec3Title: '## 3. 告诉我',
  st_prDiagSec3Body: '发生了什么、从什么时候开始、根因的证据、建议怎么修。需要重启或改配置时先问我，不要自己动手。',
  st_prAlertIntro: '请用 lgmon 帮我调整告警。',
  st_prAlertCheck: '`start_here` 和 `list_monitors`，用一两句话告诉我每个服务现在异常多久告警、通知到哪里。',
  st_prAlertAsk: '哪些服务太吵或太迟钝、要发到哪里、什么时间不想被打扰。',
  st_prAlertHow:
    '- 等待时间、严重程度、通知渠道：`add_monitor` 传同一个 id 和要改的 `for`、`severity`、`notify`。\n' +
    '- 维护期间不想收通知：`silence`。\n' +
    '- 改之前先 `test_rule` 试一下会不会触发。',
  st_prAlertDone: '列出改了哪些规则。',
  st_prSkillIntro:
    '请把下面这份 lgmon 操作手册保存为你的 skill，以后处理 lgmon 的事都按它来：Claude Code 保存为 `%USERPROFILE%\\.claude\\skills\\lgmon\\SKILL.md`；Codex 等其他 Agent 放进它的全局规则或记忆文件。保存后告诉我位置。',
  st_prSkillDesc:
    '操作这台 Windows 电脑上的 lgmon 服务监控（MCP 工具）：加服务、看状态和告警、写依赖关系和服务文档、调告警和飞书通知、内网共享。用户提到 lgmon、监控、服务挂了、告警、依赖关系图或服务文档时使用。',
  st_prSkillHeading: '# lgmon 操作手册',
  st_prSkillOverview:
    'lgmon 只有三层：面板 → 服务 → 子服务（主服务和子服务各按自身探测判定状态）。所有操作都用 lgmon 的 MCP 工具完成；每次开始先调用一次 `start_here`，不用先读长文档。',
  st_prSkillConnectTitle: '## 接入（已经能调用 lgmon 的 MCP 工具就跳过）',
  st_prSkillConnectFallback: '## 接入\n在 lgmon 的“接入 Agent”页面复制接入命令，在这台电脑上运行。',
  st_prSkillAddTitle: '## 加服务',
  st_prSkillRest:
    '## 改服务\n' +
    '- 名字、说明、角色、访问入口、parent、依赖：`edit_monitor {editArg}`。\n' +
    '- 检查方式、告警等待（for）、严重程度、通知：`add_monitor` 传同一个 id。\n' +
    '- 删除：`remove_monitor`（有子服务时要 `"children":true`，先问用户）。\n' +
    '\n' +
    '## 依赖关系（关系图）\n' +
    '- 写在使用的一方：`edit_monitor {depArg}`；depends 整体替换，先读后合并。\n' +
    '- relation：calls 调用接口、data/reads/writes 读写数据、via 经由隧道或网关、forwards 网关转发给、runs 由它启动、sends/consumes 消息、auth 登录、syncs 同步、replicates/backup 复制备份、fallback 故障切换、monitors 检查、uses 其他。\n' +
    '- 先查证据（配置里的连接串、Get-NetTCPConnection、计划任务），列表给用户确认后再写。\n' +
    '\n' +
    '## 文档\n' +
    '`get_monitor_doc` 读、`put_monitor_doc {putArg}` 整篇替换；## 分节，[[服务ID]] 引用服务，```deps 代码块画上下游，`> **注意**` 写提醒。\n' +
    '\n' +
    '## 看状态和查问题\n' +
    '`list_monitors` / `get_board` 看全部；`get_monitor` 看单个的 24 小时、30 天和事件；`list_alerts {allArg}` 看告警历史；`get_alert_events` 看进程退出前后的系统事件。\n' +
    '\n' +
    '## 内网\n' +
    '`lan_discover` 找同事的面板，`lan_request` 申请（把配对码告诉用户核对），`lan_requests` 看申请，`lan_grants` 看谁能看我的面板，`lan_remote_board`、`lan_remote_monitor`、`lan_remote_doc` 只读查看别人的；`profile` / `profile_update` 是本机的昵称和头像。同意申请、撤销授权都要用户明确同意。\n' +
    '\n' +
    '## 少走弯路\n' +
    '- 出错先读 error.message；ID 用 list_boards、list_monitors 查，不要猜。\n' +
    '- 一次 add_monitor 就建好规则和通知，不需要再写 targets/rules。\n' +
    '- 不让用户自己查端口、进程名或群 ID；不确定先问。\n' +
    '- 令牌、密钥不要出现在聊天、日志和命令行参数里。',
  st_prChoiceStartTitle: '照看服务',
  st_prChoiceStartLead: '看看现在有没有异常，再问你这次要做什么。',
  st_prChoiceFirstTitle: '加第一个服务',
  st_prChoiceFirstLead: '接入 lgmon，然后问你想监控什么。',
  st_prChoiceAddTitle: '加服务',
  st_prChoiceAddLead: '在这台电脑上找到服务，跟你确认后加进面板。',
  st_prChoiceEditTitle: '改服务 / 加子服务',
  st_prChoiceEditLead: '修改服务名称、简介、访问地址，或挂载隧道、数据库、计划任务等子服务。',
  st_prChoiceDocsTitle: '写文档 / 改文档',
  st_prChoiceDocsLead: '核实部署、启停与排障步骤，为服务撰写新文档或更新已有文档。',
  st_prChoiceRelTitle: '梳理依赖关系',
  st_prChoiceRelLead: '查清谁调用谁、读写哪个库、经由哪条隧道，把关系图画完整。',
  st_prChoiceDiagTitle: '查问题',
  st_prChoiceDiagLead: '找出服务出问题的时间和根因。',
  st_prChoiceAlertTitle: '调整告警',
  st_prChoiceAlertLead: '改告警的等待时间、通知去向和静音。',
  st_prChoiceFeishuTitle: '告警发到飞书',
  st_prChoiceFeishuLead: '接入飞书机器人，把告警发到指定的群。',
  st_prChoiceLanTitle: '内网共享与同事面板',
  st_prChoiceLanLead: '开启内网共享或只读网页，发现附近同事并申请查看面板。',
  st_prChoiceSkillTitle: '安装 lgmon skill',
  st_prChoiceSkillLead: '让 Agent 记住这份操作手册，以后不用再试探，改得更快。',
} as const

export type LazySettingsMessageKey = keyof typeof zhSettings
export type SettingsMessageKey = LazySettingsMessageKey | EagerSettingsMessageKey
