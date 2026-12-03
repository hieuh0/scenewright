/**
 * Prepend the project material's scene prefix so every scene image shares the
 * same style. Idempotent: a prompt that already starts with the prefix is kept.
 */
export function applyScenePrefix(prompt: string, scenePrefix: string | null | undefined): string {
  if (!scenePrefix || prompt.startsWith(scenePrefix)) return prompt;
  return `${scenePrefix} ${prompt}`;
}
