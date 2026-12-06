import { useEffect, useLayoutEffect, useRef } from 'react';

type UseVoiceRecordingKeysArgs = {
  /** Active only while the microphone is recording. */
  recording: boolean;
  /** Called when Enter is pressed while recording (stop and submit immediately). */
  onConfirmSend?: () => void;
  /** Called when Escape is pressed while recording (discard without transcribing). */
  onCancel: () => void;
};

/**
 * naru: keyboard completion for voice dictation. Runs in window capture phase so
 * Escape cancels recording ahead of Escape-to-abort-session or dialog dismissal,
 * and Enter stops and sends without touching the mouse.
 */
export function useVoiceRecordingKeys({
  recording,
  onConfirmSend,
  onCancel,
}: UseVoiceRecordingKeysArgs) {
  const sendRef = useRef(onConfirmSend);
  const cancelRef = useRef(onCancel);
  useLayoutEffect(() => {
    sendRef.current = onConfirmSend;
    cancelRef.current = onCancel;
  });

  useEffect(() => {
    if (!recording) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key === 'Escape' || event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current();
        return;
      }
      if ((event.key === 'Enter' || event.code === 'Enter') && sendRef.current) {
        event.preventDefault();
        event.stopPropagation();
        sendRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording]);
}
