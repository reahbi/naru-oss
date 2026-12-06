// naru (M17, docs/specs/side-view.md): the side view — the session's own browser tabs, live, beside the chat.
export { default as SideViewPanel } from '@/modules/side-view/SideViewPanel';
export { SideViewButton } from '@/modules/side-view/SideViewControls';
export { useDesktopPaneLink, useSideViewShortcut, useSideViewSync } from '@/modules/side-view/useSideView';
export { hasScreen, useSideEntry } from '@/modules/side-view/sideViewStore';
// Registers the memo batch with the composer (its chip and what a send takes along).
import '@/modules/side-view/MemoTrayChip';
