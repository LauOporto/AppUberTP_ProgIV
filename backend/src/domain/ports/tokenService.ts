import { UserRole } from '../users/user.js';

export interface TokenPayload {
  userId: string;
  email: string;
  role: UserRole;
}

export interface GeneratedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

/** Emisión y verificación de tokens. `verify*` lanza si el token es inválido o venció. */
export interface TokenService {
  generateTokens(payload: TokenPayload): GeneratedTokens;
  verifyAccessToken(token: string): TokenPayload;
  verifyRefreshToken(token: string): TokenPayload;
}
