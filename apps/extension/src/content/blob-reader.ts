/**
 * The one place page code may call `fetch`, and only for a `blob:` URL of the
 * Flow page: such a URL names bytes the page already holds in memory (the
 * audio of a voice preview), so reading it sends no request and carries no
 * cookie. Anything else is refused before `fetch` is reached; the constraint
 * scanner allows `fetch` in this file only.
 */
const FLOW_BLOB = /^blob:https:\/\/flow\.google\.com\/[0-9a-zA-Z-]+$/;

export async function readFlowBlob(url: string): Promise<Blob> {
  if (!FLOW_BLOB.test(url)) throw new Error(`Not a blob of the Flow page: ${url.slice(0, 80)}`);
  const response = await fetch(url);
  return response.blob();
}
