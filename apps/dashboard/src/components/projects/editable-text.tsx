import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from '../../i18n/use-translation';

interface EditableTextProps {
  value: string;
  onSave: (newValue: string) => void;
  multiline?: boolean;
  className?: string;
}

const FIELD_STYLE = { background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--accent)' };

export default function EditableText({ value, onSave, multiline = false, className = '' }: EditableTextProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  useEffect(() => {
    if (editing) (multiline ? areaRef.current : inputRef.current)?.focus();
  }, [editing, multiline]);

  function save() {
    setEditing(false);
    if (draft !== value) onSave(draft);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      setDraft(value);
      setEditing(false);
    } else if (e.key === 'Enter' && (!multiline || !e.shiftKey)) {
      // Shift+Enter adds a newline in multiline mode; Enter alone saves.
      e.preventDefault();
      save();
    }
  }

  if (!editing) {
    return (
      <span className={`cursor-pointer hover:opacity-70 transition-opacity ${className}`} onClick={() => setEditing(true)} title={t('editableText.clickToEdit')}>
        {value || <span style={{ color: 'var(--muted)' }}>{t('editableText.empty')}</span>}
      </span>
    );
  }

  if (multiline) {
    return (
      <textarea
        ref={areaRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={onKeyDown}
        rows={4}
        className={`w-full rounded px-2 py-1 text-xs resize-y outline-none ${className}`}
        style={FIELD_STYLE}
      />
    );
  }

  return (
    <input
      ref={inputRef}
      type="text"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={onKeyDown}
      className={`w-full rounded px-2 py-1 text-xs outline-none ${className}`}
      style={FIELD_STYLE}
    />
  );
}
