import type { TranslationKey } from './en';

/** A partial dictionary: any key it lacks falls back to English. */
export type Dictionary = Partial<Record<TranslationKey, string>>;
