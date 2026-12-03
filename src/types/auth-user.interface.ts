export interface AccessTokenPayload {
  sub: string;
  sid: string;
  orgId: string;
  roles: string[];
  permVer: number;
  jti: string;
  iat: number;
  exp: number;
}

export interface AuthUser {
  userId: string;
  sessionId: string;
  organizationId: string;
  roles: string[];
  permissions: string[];
  requestId: string;
  tokenJti?: string;
  tokenExp?: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      requestId?: string;
    }
  }
}
