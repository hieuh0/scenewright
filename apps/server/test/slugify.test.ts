import { describe, expect, it } from 'vitest';
import { slugify } from '../src/prompts/slugify.js';

describe('slugify', () => {
  it.each([
    ['Chiến dịch giải cứu F-15E', 'chien_dich_giai_cuu_f_15e'],
    ['A Day in My Life (Realistic)', 'a_day_in_my_life_realistic'],
    ["Pippip's Fish Market", 'pippip_s_fish_market'],
    ['Đà Nẵng', 'da_nang'],
    ['  __Captain   Mira__ ', 'captain_mira'],
    ['ねこ', ''],
  ])('%s -> %s', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });
});
