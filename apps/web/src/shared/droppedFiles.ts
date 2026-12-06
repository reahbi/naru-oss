/**
 * naru: reads the files of a drop or a file-picker change without the File
 * System Access API.
 *
 * react-dropzone's default reader (file-selector) prefers
 * `DataTransferItem.getAsFileSystemHandle()` in Chromium. Inside the naru
 * desktop app that path needs Electron's `fileSystem` permission, which the app
 * does not grant, so `getFile()` rejects with NotAllowedError and the drop is
 * dropped without a word: the overlay shows, the cursor says copy, and nothing
 * attaches. `DataTransfer.files` needs no permission and holds the same files.
 */
export async function filesFromDropEvent(event: unknown): Promise<File[]> {
  if (Array.isArray(event)) {
    // Only reached when a dropzone opts into the File System Access picker.
    return Promise.all(event.map((handle: FileSystemFileHandle) => handle.getFile()));
  }
  const dataTransfer = (event as DragEvent | null)?.dataTransfer;
  if (dataTransfer) {
    return Array.from(dataTransfer.files ?? []);
  }
  const target = (event as Event | null)?.target as HTMLInputElement | null;
  return target?.files ? Array.from(target.files) : [];
}
