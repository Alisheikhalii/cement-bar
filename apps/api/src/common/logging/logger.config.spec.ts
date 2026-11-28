import { describe, expect, it } from 'vitest';
import { requestPath } from './logger.config';

describe('requestPath (F-02: no PII query strings in access logs)', () => {
  it('keeps the path and drops the query string', () => {
    expect(requestPath('/api/carrier/drivers?q=09120000001&f_plate=12%D8%A8')).toBe('/api/carrier/drivers');
    expect(requestPath('/api/driver/loads')).toBe('/api/driver/loads');
    expect(requestPath('/?')).toBe('/');
    expect(requestPath('')).toBe('');
  });
});
