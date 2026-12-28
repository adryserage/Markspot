// What the extension and the page's script (page-hook.ts) compute alike from the key that only they have.
// Pure, tested in tests/unit/read-grant.test.ts. Used in a page that may have replaced any function of the
// browser: only numbers, lists written here and their indexes, never a method, a spread or a destructuring.

/** What a token is for: an event that the script really kept, or the reading of its response. */
export const EXISTS = 1;
export const READS = 2;

/**
 * Four numbers that only someone with the key can compute for this purpose, this event and this reading
 * (a ChaCha20 block). Seeing some of them tells nothing about the others. Alone in its function: the
 * tests give its text to a page.
 */
export function readToken(key: ArrayLike<number>, purpose: number, id: number, reading: number): [number, number, number, number] {
  const start = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574, key[0]! | 0, key[1]! | 0, key[2]! | 0, key[3]! | 0, key[4]! | 0, key[5]! | 0, key[6]! | 0, key[7]! | 0, purpose | 0, id | 0, reading | 0, 0];
  const x = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 16; i++) x[i] = start[i]!;
  const add = (a: number, b: number): void => {
    x[a] = (x[a]! + x[b]!) | 0;
  };
  const mix = (d: number, a: number, bits: number): void => {
    const mixed = x[d]! ^ x[a]!;
    x[d] = (mixed << bits) | (mixed >>> (32 - bits));
  };
  const quarter = (a: number, b: number, c: number, d: number): void => {
    add(a, b);
    mix(d, a, 16);
    add(c, d);
    mix(b, c, 12);
    add(a, b);
    mix(d, a, 8);
    add(c, d);
    mix(b, c, 7);
  };
  for (let round = 0; round < 10; round++) {
    quarter(0, 4, 8, 12);
    quarter(1, 5, 9, 13);
    quarter(2, 6, 10, 14);
    quarter(3, 7, 11, 15);
    quarter(0, 5, 10, 15);
    quarter(1, 6, 11, 12);
    quarter(2, 7, 8, 13);
    quarter(3, 4, 9, 14);
  }
  return [(x[0]! + start[0]!) >>> 0, (x[1]! + start[1]!) >>> 0, (x[2]! + start[2]!) >>> 0, (x[3]! + start[3]!) >>> 0];
}
