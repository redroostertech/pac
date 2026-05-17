import { useEffect, useState, type ReactNode } from 'react';

export type RightPanelTab = 'transcription' | 'chat' | 'agents';

/**
 * Event channel that lets unrelated UI (e.g. the RecordingDetail header's
 * "Run Agent" button) ask the right rail to switch to a specific tab. Mirrors
 * the `NEW_RECORDING_EVENT` pattern in `src/shell/NavBar.tsx`: producers
 * dispatch a `CustomEvent` with a typed `detail`, RightPanel listens and
 * calls `setTab(detail.tab)` if that tab is currently visible. Hidden tabs
 * (see `hideChat` / `hideAgents`) are ignored so we don't strand the user on
 * an invisible pane.
 */
export const SWITCH_RIGHT_TAB_EVENT = 'pac:switch-right-tab';

export interface SwitchRightTabDetail {
  tab: RightPanelTab;
}

const STORAGE_KEY = 'pac.right-panel.tab';
const VALID_TABS: ReadonlySet<RightPanelTab> = new Set<RightPanelTab>([
  'transcription',
  'chat',
  'agents',
]);

function readSavedTab(): RightPanelTab {
  if (typeof window === 'undefined') return 'transcription';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && VALID_TABS.has(saved as RightPanelTab)) return saved as RightPanelTab;
  } catch {
    // localStorage may throw in some Electron contexts (e.g., sandboxed).
  }
  return 'transcription';
}

export interface RightPanelProps {
  transcription: ReactNode;
  chat: ReactNode;
  agents: ReactNode;
  /** When set, hides the chat tab (e.g., the recording row hasn't been created yet). */
  hideChat?: boolean;
  /** When set, hides the agents tab (e.g., live-recording view with no agent runs yet). */
  hideAgents?: boolean;
  /** Optional badge counter / dot to draw attention on the inactive tab. */
  chatBadge?: ReactNode;
  transcriptionBadge?: ReactNode;
  agentsBadge?: ReactNode;
}

/**
 * Three-tab right rail (Transcription | Chat | Agents). All panes mount at
 * the same time so we don't lose the live transcription stream, in-flight
 * chat reply, or agent-runs polling when the user switches tabs. The
 * inactive panes are just hidden via display:none.
 *
 * Active tab persists per-app to localStorage under
 * `pac.right-panel.tab`.
 */
export default function RightPanel({
  transcription,
  chat,
  agents,
  hideChat,
  hideAgents,
  chatBadge,
  transcriptionBadge,
  agentsBadge,
}: RightPanelProps) {
  const [tab, setTab] = useState<RightPanelTab>(() => readSavedTab());

  // If the active tab is being hidden, fall back to transcription.
  useEffect(() => {
    if (hideChat && tab === 'chat') setTab('transcription');
    if (hideAgents && tab === 'agents') setTab('transcription');
  }, [hideChat, hideAgents, tab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, tab);
    } catch {
      // Best-effort persistence — ignore quota / disabled storage.
    }
  }, [tab]);

  // External tab-switch requests. Listens for `SWITCH_RIGHT_TAB_EVENT` and
  // honours the requested tab unless it's currently hidden — switching to a
  // hidden tab would just trigger the hide-fallback effect above and bounce
  // back to transcription, which the user would experience as the button
  // doing nothing.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSwitch = (ev: Event) => {
      const detail = (ev as CustomEvent<SwitchRightTabDetail>).detail;
      if (!detail || !VALID_TABS.has(detail.tab)) return;
      if (detail.tab === 'chat' && hideChat) return;
      if (detail.tab === 'agents' && hideAgents) return;
      setTab(detail.tab);
    };
    window.addEventListener(SWITCH_RIGHT_TAB_EVENT, onSwitch);
    return () => window.removeEventListener(SWITCH_RIGHT_TAB_EVENT, onSwitch);
  }, [hideChat, hideAgents]);

  const tabBtn = (key: RightPanelTab, label: string, badge?: ReactNode) => {
    const active = tab === key;
    return (
      <button
        type="button"
        onClick={() => setTab(key)}
        className={[
          'flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium uppercase tracking-wider border-b-2 transition-colors',
          active
            ? 'border-accent text-fg'
            : 'border-transparent text-fg-muted hover:text-fg',
        ].join(' ')}
        aria-selected={active}
        role="tab"
      >
        {label}
        {badge}
      </button>
    );
  };

  return (
    <aside
      aria-label="Recording side panel"
      className="flex flex-col h-full min-h-0 w-[360px] shrink-0 border-l border-border bg-surface/30"
    >
      <div role="tablist" className="flex shrink-0 border-b border-border/60">
        {tabBtn('transcription', 'Transcription', transcriptionBadge)}
        {!hideChat && tabBtn('chat', 'Chat', chatBadge)}
        {!hideAgents && tabBtn('agents', 'Agents', agentsBadge)}
      </div>
      <div className="flex-1 min-h-0 relative">
        <div
          role="tabpanel"
          aria-hidden={tab !== 'transcription'}
          className="absolute inset-0 flex flex-col min-h-0"
          style={{ display: tab === 'transcription' ? 'flex' : 'none' }}
        >
          {transcription}
        </div>
        {!hideChat && (
          <div
            role="tabpanel"
            aria-hidden={tab !== 'chat'}
            className="absolute inset-0 flex flex-col min-h-0"
            style={{ display: tab === 'chat' ? 'flex' : 'none' }}
          >
            {chat}
          </div>
        )}
        {!hideAgents && (
          <div
            role="tabpanel"
            aria-hidden={tab !== 'agents'}
            className="absolute inset-0 flex flex-col min-h-0 overflow-y-auto"
            style={{ display: tab === 'agents' ? 'flex' : 'none' }}
          >
            {agents}
          </div>
        )}
      </div>
    </aside>
  );
}
