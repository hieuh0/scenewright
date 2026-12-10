import { describe, expect, it } from 'vitest';
import { mentionedNames, promptAsShown, splitMentions, promptForms, withoutMentionSigns } from '../src/mentions.js';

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

  it('drops a word-start @ that is no mention, keeping email addresses', () => {
    expect(promptAsShown('@Mai meets @Captain Mira (mail a@b.c)', ['Mai'])).toBe('Mai meets Captain Mira (mail a@b.c)');
    expect(withoutMentionSigns('@x y@z @@w')).toBe('x y@z @w');
  });

  it("lists the forms Flow may show, with the space it puts after a mention chip", () => {
    expect(promptForms("@Bao's hands and @Linh.", ['Bao', 'Linh'])).toEqual([
      "@Bao's hands and @Linh.",
      "Bao's hands and Linh.",
      "Bao 's hands and Linh .",
    ]);
    expect(promptForms('No mentions here', ['Bao'])).toEqual(['No mentions here']);
  });
});
