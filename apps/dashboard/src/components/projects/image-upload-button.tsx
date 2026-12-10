import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { UPLOAD_IMAGE_TYPES } from '../../api/resources';
import { Button } from '../ui/button';

interface Props {
  children: ReactNode;
  /** Called with the picked image; the button stays busy until it settles. */
  onFile: (file: File) => Promise<void>;
  /** Called instead of `onFile` when the picked file is not a PNG, JPEG or WebP image. */
  onWrongType: (file: File) => void;
  variant?: ComponentProps<typeof Button>['variant'];
  disabled?: boolean;
  title?: string;
  className?: string;
}

/** A button that opens the file picker for one PNG, JPEG or WebP image. */
export default function ImageUploadButton({ children, onFile, onWrongType, variant = 'outline', disabled, title, className }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function pick(file: File | undefined) {
    if (input.current) input.current.value = ''; // picking the same file again still fires change
    if (!file) return;
    if (!(UPLOAD_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      onWrongType(file);
      return;
    }
    setBusy(true);
    try {
      await onFile(file);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <input ref={input} type="file" accept={UPLOAD_IMAGE_TYPES.join(',')} className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
      <Button variant={variant} size="sm" className={className} disabled={disabled || busy} title={title} onClick={() => input.current?.click()}>
        {children}
      </Button>
    </>
  );
}
