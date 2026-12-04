import { normalizePhone } from './phone.util';

describe('normalizePhone', () => {
  it.each([
    ['0712345678', '254712345678'],
    ['0712 345 678', '254712345678'],
    ['+254 712-345-678', '254712345678'],
    ['254712345678', '254712345678'],
    ['00254712345678', '254712345678'],
    ['712345678', '254712345678'],
    ['0110123456', '254110123456'],
    [712345678, '254712345678'],
    ['+255712345678', '255712345678'],
  ])('reads %s as %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each([['hello'], [''], ['12345'], ['2547123'], [null], [undefined]])(
    'rejects %s',
    (input) => {
      expect(normalizePhone(input)).toBeNull();
    },
  );
});
