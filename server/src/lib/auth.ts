import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { env } from './env.js';
import type { UserRole } from '../../../shared/types.js';

export interface JwtPayload {
  sub: string; // user id
  email: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: JwtPayload;
  }
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '30d' });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, env.jwtSecret) as JwtPayload;
}

/**
 * preHandler global : exige un Bearer token valide et peuple request.user.
 * Les routes publiques sont déclarées dans PUBLIC_ROUTES (préfixe).
 */
// /auth/register est protégé (admin uniquement) — le premier compte est créé par le seed.
// Seul le callback OAuth est public (Facebook y redirige sans Bearer) ; /accounts/oauth/start
// reste protégé car il lit req.user pour signer le state.
const PUBLIC_PREFIXES = ['/auth/login', '/auth/signup', '/accounts/oauth/callback', '/health'];

export async function authGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (PUBLIC_PREFIXES.some((p) => request.url.startsWith(p))) return;

  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return reply.code(401).send({ error: 'Non authentifié' });
  }
  try {
    request.user = verifyToken(header.slice('Bearer '.length));
  } catch {
    return reply.code(401).send({ error: 'Token invalide ou expiré' });
  }
}

/** Garde un handler aux admins uniquement. */
export function requireAdmin(request: FastifyRequest, reply: FastifyReply): boolean {
  if (request.user?.role !== 'admin') {
    reply.code(403).send({ error: 'Réservé aux administrateurs' });
    return false;
  }
  return true;
}
