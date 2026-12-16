// naru (M17, docs/specs/side-view.md): the side view — the session's own browser tabs, live, beside the chat.
export { default as SideViewPanel } from '@/modules/side-view/SideViewPanel';
export { SideViewButton } from '@/modules/side-view/SideViewControls';
// naru (specs/computer-screen.md §10): the header's [원격] button — a computer's whole screen, one press.
export { RemoteScreenButton } from '@/modules/side-view/RemoteScreenButton';
export { useDesktopPaneLink, useSideViewShortcut, useSideViewSync } from '@/modules/side-view/useSideView';
export { hasScreen, useSideEntry } from '@/modules/side-view/sideViewStore';
// naru (specs/computer-screen.md §9): one computer's screen sharing — its state and the [켜기] button.
export { default as ScreenShareRow } from '@/modules/side-view/ScreenShareRow';
export { canTurnOnScreen, readScreenStatus } from '@/modules/side-view/computerScreen';
// Registers the memo batch with the composer (its chip and what a send takes along).
import '@/modules/side-view/MemoTrayChip';
