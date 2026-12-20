/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useI18n } from './i18n'
import type { MessageKey } from './i18n'
import { Dialog } from './parts'

type ShortcutKey = string | { key: MessageKey }
type ShortcutRow = { keys: ShortcutKey[]; labelKey: MessageKey }

const GROUPS: { titleKey: MessageKey; items: ShortcutRow[] }[] = [
  {
    titleKey: 'sh_scGroupGlobal',
    items: [
      { keys: ['Ctrl / ⌘', 'K'], labelKey: 'sh_scPalette' },
      { keys: ['Ctrl / ⌘', 'J'], labelKey: 'sh_scAssistant' },
      { keys: ['R'], labelKey: 'sh_scRefresh' },
      { keys: ['['], labelKey: 'sh_scRail' },
      { keys: ['?'], labelKey: 'sh_scHelp' },
      { keys: ['Esc'], labelKey: 'sh_scEsc' },
    ],
  },
  {
    titleKey: 'sh_scGroupNav',
    items: [
      { keys: ['G', 'B'], labelKey: 'sh_scHome' },
      { keys: ['G', 'A'], labelKey: 'sh_scAlerts' },
      { keys: ['G', 'D'], labelKey: 'sh_scDevices' },
      { keys: ['G', 'N'], labelKey: 'sh_scNotif' },
      { keys: ['G', 'V'], labelKey: 'sh_scViews' },
      { keys: ['G', 'E'], labelKey: 'sh_scExplore' },
      { keys: ['G', 'S'], labelKey: 'sh_scSettings' },
    ],
  },
  {
    titleKey: 'sh_scGroupCharts',
    items: [
      { keys: ['Ctrl', { key: 'sh_scWheelKey' }], labelKey: 'sh_scZoomChart' },
      { keys: ['←', '→'], labelKey: 'sh_scScrubChart' },
      { keys: ['Enter / Space'], labelKey: 'sh_scOpenRow' },
    ],
  },
]

export function ShortcutsDialog({ close }: { close: () => void }) {
  const { t } = useI18n()
  return (
    <Dialog title={t('sh_topShortcuts')} close={close}>
      <div className="lm-shortcuts">
        {GROUPS.map((group) => (
          <section key={group.titleKey} className="lm-shortcuts-sec">
            <h3>{t(group.titleKey)}</h3>
            <ul>
              {group.items.map((item) => (
                <li key={item.labelKey}>
                  <span>{t(item.labelKey)}</span>
                  <span className="lm-kbd-seq">
                    {item.keys.map((itemKey) => {
                      const text = typeof itemKey === 'string' ? itemKey : t(itemKey.key)
                      return <kbd key={text}>{text}</kbd>
                    })}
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
