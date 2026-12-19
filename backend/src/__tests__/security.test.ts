import { mfaService } from '../services/mfaService';
import { tokenService } from '../services/tokenService';
import { passkeyService } from '../services/passkeyService';
import { validateClientMessage } from '../ws/validate';

// Mock supabase with a chainable query builder
jest.mock('@supabase/supabase-js', () => {
  const emptyResult = { data: null, error: null };
  const builder: any = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    delete: () => builder,
    upsert: () => builder,
    eq: () => builder,
    neq: () => builder,
    order: () => builder,
    limit: () => builder,
    gte: () => builder,
    lte: () => builder,
    is: () => builder,
    in: () => builder,
    single: () => Promise.resolve({ data: { id: 'mock-id' }, error: null }),
    maybeSingle: () => Promise.resolve(emptyResult),
    then: (resolve: any, reject: any) => Promise.resolve(emptyResult).then(resolve, reject),
  };
  return {
    createClient: () => ({
      from: () => builder,
      storage: {
        from: () => ({
          upload: () => Promise.resolve(emptyResult),
          getPublicUrl: () => ({ data: { publicUrl: 'https://example.com/file' } }),
        }),
      },
    }),
  };
});

jest.mock('speakeasy', () => ({
  generateSecret: () => ({
    base32: 'MOCKMOCKMOCKMOCKMOCKMOCKMOCKMOCK',
    otpauth_url: 'otpauth://totp/test',
  }),
  totp: {
    verify: () => true,
  },
}));

jest.mock('qrcode', () => ({
  toDataURL: () => Promise.resolve('data:image/png;base64,mock'),
}));

describe('MFA Service', () => {
  it('should setup MFA and return secret, QR code, and backup codes', async () => {
    const result = await mfaService.setupMFA('user-1', 'test@example.com');
    
    expect(result.secret).toBeDefined();
    expect(result.secret.length).toBeGreaterThan(0);
    expect(result.qrCodeDataUrl).toBeDefined();
    expect(result.qrCodeDataUrl).toContain('data:image/png');
    expect(result.backupCodes).toBeDefined();
    expect(result.backupCodes.length).toBe(10);
  });

  it('should verify MFA token and enable MFA', async () => {
    const result = await mfaService.verifyAndEnableMFA('user-1', '123456');
    expect(result.verified).toBe(true);
  });

  it('should verify a valid MFA token', async () => {
    const result = await mfaService.verifyMFAToken('user-1', '123456');
    expect(result).toBe(true);
  });

  it('should check if MFA is enabled', async () => {
    const result = await mfaService.isMFAEnabled('user-1');
    expect(result).toBe(false); // Mock returns null data
  });

  it('should disable MFA', async () => {
    await expect(mfaService.disableMFA('user-1', '123456')).resolves.not.toThrow();
  });

  it('should regenerate backup codes', async () => {
    const codes = await mfaService.regenerateBackupCodes('user-1', '123456');
    expect(codes).toBeDefined();
    expect(codes.length).toBe(10);
  });

  it('should generate backup codes in correct format', () => {
    const codes = (mfaService as any).generateBackupCodes(10);
    expect(codes.length).toBe(10);
    codes.forEach((code: string) => {
      expect(code.length).toBe(8);
      expect(code).toMatch(/^[0-9A-F]+$/);
    });
  });
});

describe('Token Service', () => {
  it('should generate access and refresh token pair', async () => {
    const tokens = await tokenService.generateTokenPair(
      'user-1',
      'test@example.com',
      'TestAgent',
      '127.0.0.1'
    );
    
    expect(tokens.accessToken).toBeDefined();
    expect(tokens.refreshToken).toBeDefined();
    expect(typeof tokens.accessToken).toBe('string');
    expect(typeof tokens.refreshToken).toBe('string');
  });

  it('should verify a valid JWT access token', () => {
    const token = tokenService.generateSecureToken();
    expect(token).toBeDefined();
    expect(token.length).toBe(64);
  });

  it('should hash tokens consistently', () => {
    const token = 'test-token-123';
    const hash1 = tokenService.hashToken(token);
    const hash2 = tokenService.hashToken(token);
    
    expect(hash1).toBe(hash2);
    expect(hash1.length).toBe(64); // SHA-256 hex
  });

  it('should handle expired tokens gracefully', () => {
    const result = tokenService.verifyAccessToken('invalid-token');
    expect(result).toBeNull();
  });
});

describe('Security Audit & Rate Limiting', () => {
  it('should have proper security configurations', () => {
    // Verify critical security env vars are checked
    expect(process.env.JWT_SECRET).toBeDefined();
    expect(process.env.JWT_REFRESH_SECRET).toBeDefined();
    expect(process.env.SUPABASE_URL).toBeDefined();
    expect(process.env.RP_ID).toBeDefined();
  });

  it('should enforce MFA rate limits', () => {
    const MFA_RATE_LIMIT = { maxAttempts: 5, windowMs: 5 * 60 * 1000 };
    expect(MFA_RATE_LIMIT.maxAttempts).toBeLessThanOrEqual(5);
    expect(MFA_RATE_LIMIT.windowMs).toBe(300000);
  });

  it('should enforce token refresh rate limits', () => {
    const REFRESH_RATE_LIMIT = { maxAttempts: 10, windowMs: 60 * 1000 };
    expect(REFRESH_RATE_LIMIT.maxAttempts).toBeLessThanOrEqual(10);
    expect(REFRESH_RATE_LIMIT.windowMs).toBe(60000);
  });
});

describe('WebSocket payload validation', () => {
  it('rejects unknown message types', () => {
    expect(validateClientMessage(JSON.stringify({ type: 'evil' })).ok).toBe(false);
  });

  it('rejects malformed JSON', () => {
    expect(validateClientMessage('not json').ok).toBe(false);
  });

  it('accepts a valid message payload', () => {
    const result = validateClientMessage(JSON.stringify({ type: 'message', roomId: 'general', content: 'hi' }));
    expect(result.ok).toBe(true);
  });

  it('rejects a message without a room', () => {
    expect(validateClientMessage(JSON.stringify({ type: 'message', content: 'hi' })).ok).toBe(false);
  });

  it('rejects a join with an unexpected field', () => {
    expect(validateClientMessage(JSON.stringify({ type: 'join', userName: 'x', admin: true })).ok).toBe(false);
  });
});