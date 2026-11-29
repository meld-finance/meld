import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Platform, type View } from 'react-native';

function hasDraggedFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return !!types && Array.from(types).includes('Files');
}

/** Tracks web file drag-and-drop over a React Native View and reports dropped File objects. */
export function useWebFileDrop(
  targetRef: RefObject<ComponentRef<typeof View> | null>,
  enabled: boolean,
  onFiles: (files: File[]) => void,
): boolean {
  const [dragging, setDragging] = useState(false);
  const depthRef = useRef(0);
  const onFilesRef = useRef(onFiles);

  useEffect(() => {
    onFilesRef.current = onFiles;
  }, [onFiles]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const el = targetRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;

    const reset = () => {
      depthRef.current = 0;
      setDragging(false);
    };
    const onDragEnter = (e: DragEvent) => {
      if (!enabled || !hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depthRef.current += 1;
      setDragging(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!enabled || !hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasDraggedFiles(e)) return;
      e.stopPropagation();
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      reset();
      if (!enabled || !hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) onFilesRef.current(files);
    };

    el.addEventListener('dragenter', onDragEnter);
    el.addEventListener('dragover', onDragOver);
    el.addEventListener('dragleave', onDragLeave);
    el.addEventListener('drop', onDrop);
    window.addEventListener('dragend', reset);
    return () => {
      depthRef.current = 0;
      el.removeEventListener('dragenter', onDragEnter);
      el.removeEventListener('dragover', onDragOver);
      el.removeEventListener('dragleave', onDragLeave);
      el.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', reset);
    };
  }, [enabled, targetRef]);

  return enabled && dragging;
}
