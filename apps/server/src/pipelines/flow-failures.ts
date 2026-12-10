import type { JobErrorCode } from '@scenewright/shared';

export type SafetyCode = Extract<JobErrorCode, 'UNSAFE_GENERATION' | 'MINOR_INPUT_IMAGE'>;

// Flow's UI wording for these failures still needs a live check; the RPC
// reason codes are matched too in case the UI shows them verbatim.
const MINOR_PATTERN = /MINOR_INPUT_IMAGE|\bminors?\b|\bchild(ren)?\b|under\s?-?age/i;
const UNSAFE_PATTERN = /UNSAFE_GENERATION|polic(y|ies)|unsafe|safety|violat|guidelines|(could ?n['’]?t|can['’]?t|cannot|unable to) generate/i;

/** Map Flow's failure text on a result card to a safety code, or null. */
/** Flow's anti-abuse notice, shown since 08/12 also as the failure of one generation. */
const UNUSUAL_ACTIVITY_PATTERN = /unusual activity|hoạt động bất thường|异常活动/i;

/** Does this failure text carry Flow's "unusual activity" warning? Then the whole queue must stop. */
export function isUnusualActivity(text: string | null | undefined): boolean {
  return !!text && UNUSUAL_ACTIVITY_PATTERN.test(text);
}

export function classifyFlowFailure(text: string | null | undefined): SafetyCode | null {
  if (!text) return null;
  if (MINOR_PATTERN.test(text)) return 'MINOR_INPUT_IMAGE';
  if (UNSAFE_PATTERN.test(text)) return 'UNSAFE_GENERATION';
  return null;
}

/**
 * How to fix the prompt, from Flow Kit's fk-gen-refs and fk-create-project
 * skills. A safety rejection is never retried as is: the same prompt fails
 * again, and repeated rejected submits look like abuse.
 */
export function promptFixGuidance(code: SafetyCode, target: 'entity' | 'scene'): string {
  if (code === 'MINOR_INPUT_IMAGE') {
    return (
      'Fix the prompt before generating again: remove every mention of children, kids, babies or young people ' +
      '(including "carrying child" or "with children") and describe adults only. If a reference image shows a minor, ' +
      'regenerate that reference first.'
    );
  }
  if (target === 'entity') {
    return (
      'Fix only this entity, then generate again: (1) rewrite image_prompt as a left-side three-quarter profile ' +
      'instead of front-facing; (2) if that is rejected too, rewrite it as a full back view. Keep clothing, hair and ' +
      'build so the character stays recognisable, remove real-person names and violent words.'
    );
  }
  return (
    'Fix only this scene, prompt and references together, then generate again: (1) change the camera angle to a ' +
    'side or back view; (2) remove character names from the prompt text but keep character_names; (3) as a last ' +
    'resort set character_names to [] so no reference image is attached. Replace violent words (attack, explosion, ' +
    'kill) with neutral ones.'
  );
}
