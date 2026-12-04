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

/** The prompt as Flow shows it once each mention became a chip: the name without its `@`. */
export function promptAsShown(prompt: string, names: readonly string[]): string {
  return splitMentions(prompt, names)
    .map((part) => ('mention' in part ? part.mention : part.text))
    .join('');
}
