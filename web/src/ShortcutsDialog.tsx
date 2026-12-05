/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useI18n } from './i18n'
import { Dialog } from './parts'

type ShortcutRow = { keys: string[]; zh: string; en: string }

const GROUPS: { titleZh: string; titleEn: string; items: ShortcutRow[] }[] = [
  {
    titleZh: '全局操作',
    titleEn: 'Global',
    items: [
      { keys: ['Ctrl / ⌘', 'K'], zh: '打开命令面板与全局搜索', en: 'Open command palette & search' },
      { keys: ['Ctrl / ⌘', 'J'], zh: '打开 / 收起波西米亚 AI 助手', en: 'Toggle Bohemia AI assistant' },
      { keys: ['R'], zh: '立即刷新监控数据', en: 'Refresh monitoring data' },
      { keys: ['['], zh: '收起 / 展开侧边栏', en: 'Collapse / expand sidebar' },
      { keys: ['?'], zh: '打开快捷键说明', en: 'Show keyboard shortcuts' },
      { keys: ['Esc'], zh: '关闭当前弹窗、抽屉或大屏', en: 'Close active dialog, drawer, or wallboard' },
    ],
  },
  {
    titleZh: '快速跳转',
    titleEn: 'Navigation',
    items: [
      { keys: ['G', 'B'], zh: '首页 / 主面板', en: 'Home / primary board' },
      { keys: ['G', 'A'], zh: '告警中心', en: 'Alerts' },
      { keys: ['G', 'D'], zh: '设备监控', en: 'Devices' },
      { keys: ['G', 'N'], zh: '通知与弹窗设置', en: 'Notifications & popups' },
      { keys: ['G', 'V'], zh: '自定义视图', en: 'Custom dashboards' },
      { keys: ['G', 'E'], zh: '探索本机端口与服务', en: 'Explore ports & services' },
      { keys: ['G', 'S'], zh: '系统设置', en: 'Settings' },
    ],
  },
  {
    titleZh: '图表与列表',
    titleEn: 'Charts & Lists',
    items: [
      { keys: ['Ctrl', '滚轮'], zh: '缩放时间轴趋势图（双击复位）', en: 'Zoom time-series chart (double-click resets)' },
      { keys: ['←', '→'], zh: '在响应时间曲线上逐点查看', en: 'Scrub latency chart points' },
      { keys: ['Enter / Space'], zh: '打开或展开当前聚焦的服务行', en: 'Open or expand focused service row' },
    ],
  },
]

export function ShortcutsDialog({ close }: { close: () => void }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  return (
    <Dialog title={en ? 'Keyboard shortcuts' : '键盘快捷键'} close={close}>
      <div className="lm-shortcuts">
        {GROUPS.map((group) => (
          <section key={group.titleEn} className="lm-shortcuts-sec">
            <h3>{en ? group.titleEn : group.titleZh}</h3>
            <ul>
              {group.items.map((item) => (
                <li key={item.en}>
                  <span>{en ? item.en : item.zh}</span>
                  <span className="lm-kbd-seq">
                    {item.keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  )
}
