import { useEffect, useRef, useState } from 'react';

const carriesFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * naru: lets files dropped anywhere on the chat screen become attachments.
 *
 * The composer's dropzone covers only the composer box, so a drop that lands a
 * little outside it (the message list, the header, the margins) used to do
 * nothing in a browser and, in the desktop app, could navigate the whole tab to
 * the dropped file. This hook listens on `window` while the chat tab is shown:
 * it marks the page as a valid drop target and hands the files to the same gate
 * the composer uses. A drop some other zone already handled (the composer's own
 * dropzone, a modal's) arrives with `defaultPrevented` set and is left alone.
 *
 * It also replaces react-dropzone's document guard (`preventDropOnDocument`,
 * turned off on the composer because it swallowed these drops): while the chat
 * tab is hidden, a file dragged over a spot no zone takes shows the no-drop
 * cursor and a drop there is cancelled, so the browser never opens the file.
 *
 * Returns whether files are being dragged over the window, so the composer can
 * show its "Drop files here" overlay as soon as the drag enters the app.
 */
export function useWindowFileDrop({
  enabled,
  onFiles,
}: {
  enabled: boolean;
  onFiles: (files: File[]) => void;
}): boolean {
  const [active, setActive] = useState(false);
  const onFilesRef = useRef(onFiles);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    onFilesRef.current = onFiles;
  }, [onFiles]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    // dragenter/dragleave fire for every element crossed; count them so moving
    // between children does not flicker the overlay.
    let depth = 0;

    const handleDragEnter = (event: DragEvent) => {
      if (!carriesFiles(event) || !enabledRef.current) return;
      depth += 1;
      setActive(true);
    };

    const handleDragOver = (event: DragEvent) => {
      if (!carriesFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = enabledRef.current ? 'copy' : 'none';
    };

    const handleDragLeave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setActive(false);
    };

    const handleDrop = (event: DragEvent) => {
      depth = 0;
      setActive(false);
      if (!carriesFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      if (!enabledRef.current) return;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) onFilesRef.current(files);
    };

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  return enabled && active;
}
