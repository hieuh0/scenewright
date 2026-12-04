import { describe, expect, it } from 'vitest';
import { mentionedNames, promptAsShown, splitMentions } from '../src/flow/mentions.js';

describe('character mentions in a prompt', () => {
  it('splits at @name for known characters only, longest name first, at word ends', () => {
    expect(splitMentions('@Mai Anh greets @Mai and @Bimbo, mail a@b.c', ['Mai', 'Mai Anh', 'Bim'])).toEqual([
      { mention: 'Mai Anh' },
      { text: ' greets ' },
      { mention: 'Mai' },
      { text: ' and @Bimbo, mail a@b.c' },
    ]);
    expect(splitMentions('No mentions here', ['Mai'])).toEqual([{ text: 'No mentions here' }]);
    expect(splitMentions('@Mai', [])).toEqual([{ text: '@Mai' }]);
  });

  it('lists mentioned names once and shows the prompt as Flow does', () => {
    expect(mentionedNames('@Bim runs, @Mai laughs, @Bim jumps', ['Mai', 'Bim'])).toEqual(['Bim', 'Mai']);
    expect(promptAsShown('@Mai says: "Hi @Bim!"', ['Mai', 'Bim'])).toBe('Mai says: "Hi Bim!"');
  });
});
