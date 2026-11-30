import { canonicalJson, redact, sha256 } from './crypto';

describe('crypto utils', () => {
  it('produces deterministic canonical JSON', () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe('{"a":1,"b":2}');
  });

  it('hashes values with sha256', () => {
    expect(sha256('cheza')).toHaveLength(64);
    expect(sha256('cheza')).not.toBe(sha256('cheza-back'));
  });

  it('redacts sensitive keys', () => {
    expect(redact({ passwordHash: 'x', safe: 'y' })).toEqual({
      passwordHash: '[REDACTED]',
      safe: 'y',
    });
  });
});
