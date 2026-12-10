/** A prompt cut at its `@<name>` mentions of Flow characters. */
export type PromptPart = { text: string } | { mention: string };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Split a prompt at `@<name>` for the given character names (longest first,
 * so "@Mai Anh" wins over "@Mai"); a name must end at a word boundary.
 * Other `@` signs stay text.
 */
export function splitMentions(prompt: string, names: readonly string[]): PromptPart[] {
  const sorted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return [{ text: prompt }];
  const pattern = new RegExp(`@(${sorted.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  const parts: PromptPart[] = [];
  let last = 0;
  for (const match of prompt.matchAll(pattern)) {
    if (match.index > last) parts.push({ text: prompt.slice(last, match.index) });
    parts.push({ mention: match[1] as string });
    last = match.index + match[0].length;
  }
  if (last < prompt.length) parts.push({ text: prompt.slice(last) });
  return parts;
}

/** The names a prompt mentions, in order of first mention. */
export function mentionedNames(prompt: string, names: readonly string[]): string[] {
  return [...new Set(splitMentions(prompt, names).flatMap((part) => ('mention' in part ? [part.mention] : [])))];
}

/**
 * Drop the `@` that starts a word (`@Mai` -> `Mai`; `me@example.com` stays):
 * an `@` typed into a Flow prompt box opens its asset picker, so text that is
 * not a mention must not carry one.
 */
export function withoutMentionSigns(text: string): string {
  return text.replace(/(^|[^\p{L}\p{N}_.])@(?=[\p{L}\p{N}])/gu, '$1');
}

/** The prompt as typed and shown: each mention as its name, every other word-start `@` dropped. */
export function promptAsShown(prompt: string, names: readonly string[]): string {
  return splitMentions(prompt, names)
    .map((part) => ('mention' in part ? part.mention : withoutMentionSigns(part.text)))
    .join('');
}

/**
 * Every form a prompt with mentions may take in Flow: as written, as shown
 * (each mention as its name), and as shown with the space Flow puts after a
 * mention chip ("@Bao's hands" shows "Bao 's hands", seen 10/12). A space that
 * follows a mention collapses into Flow's, so only text such as "'s" or "."
 * right after a mention tells the last two apart.
 */
export function promptForms(prompt: string, names: readonly string[]): string[] {
  const parts = splitMentions(prompt, names);
  const spaced = parts.map((part) => ('mention' in part ? `${part.mention} ` : withoutMentionSigns(part.text))).join('');
  return [...new Set([prompt, promptAsShown(prompt, names), spaced])];
}
