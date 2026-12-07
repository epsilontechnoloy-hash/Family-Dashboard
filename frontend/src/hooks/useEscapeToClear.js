import { useEffect, useRef } from 'react';

// Escape clears an open row editor wherever focus is. The Save button goes
// disabled while it saves, which drops focus to the page, so a handler on the
// row itself never hears the key.
export default function useEscapeToClear(editor, onCancel) {
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    if (!editor) return;
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel.current();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editor]);
}
