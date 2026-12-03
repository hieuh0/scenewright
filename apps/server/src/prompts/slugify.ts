/**
 * Directory- and lookup-safe slug: strip diacritics, lowercase, collapse every
 * run of non-alphanumerics into `_`. "Chiến dịch F-15E" -> "chien_dich_f_15e".
 */
export function slugify(text: string): string {
  return text
    .replace(/Đ/g, 'D')
    .replace(/đ/g, 'd') // D-stroke has no NFKD decomposition
    .normalize('NFKD')
    .replace(/[^\p{ASCII}]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}
