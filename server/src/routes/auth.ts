import type { FastifyInstance } from 'fastify';
import { query } from '../db/pool.js';
import { hashPassword, requireAdmin, signToken, verifyPassword } from '../lib/auth.js';
import { mapUser } from '../lib/mappers.js';
import type { AuthResponse } from '../../../shared/types.js';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // POST /auth/login
  app.post<{ Body: { email?: string; password?: string } }>('/auth/login', async (req, reply) => {
    const { email, password } = req.body ?? {};
    if (!email || !password) return reply.code(400).send({ error: 'Email et mot de passe requis' });

    const { rows } = await query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    const row = rows[0];
    if (!row || !(await verifyPassword(password, row.password_hash as string))) {
      return reply.code(401).send({ error: 'Identifiants invalides' });
    }
    const user = mapUser(row);
    const token = signToken({ sub: user.id, email: user.email, role: user.role });
    return { token, user } satisfies AuthResponse;
  });

  // POST /auth/signup — inscription publique (crée un membre et connecte directement)
  app.post<{ Body: { email?: string; password?: string; displayName?: string } }>(
    '/auth/signup',
    async (req, reply) => {
      const { email, password, displayName } = req.body ?? {};
      if (!email || !password || !displayName) {
        return reply.code(400).send({ error: 'email, password et displayName requis' });
      }
      if (password.length < 8) {
        return reply.code(400).send({ error: 'Le mot de passe doit faire au moins 8 caractères' });
      }
      const hash = await hashPassword(password);
      try {
        const { rows } = await query(
          `INSERT INTO users (email, password_hash, display_name, role)
           VALUES ($1, $2, $3, 'member') RETURNING *`,
          [email.toLowerCase(), hash, displayName],
        );
        const user = mapUser(rows[0]);
        const token = signToken({ sub: user.id, email: user.email, role: user.role });
        return reply.code(201).send({ token, user } satisfies AuthResponse);
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          return reply.code(409).send({ error: 'Cet email existe déjà' });
        }
        throw err;
      }
    },
  );

  // GET /auth/me
  app.get('/auth/me', async (req, reply) => {
    const { rows } = await query('SELECT * FROM users WHERE id = $1', [req.user!.sub]);
    if (!rows[0]) return reply.code(404).send({ error: 'Utilisateur introuvable' });
    return mapUser(rows[0]);
  });

  // POST /auth/register — admin uniquement (inviter un membre du groupe)
  app.post<{ Body: { email?: string; password?: string; displayName?: string; role?: string } }>(
    '/auth/register',
    async (req, reply) => {
      if (!requireAdmin(req, reply)) return;
      const { email, password, displayName, role } = req.body ?? {};
      if (!email || !password || !displayName) {
        return reply.code(400).send({ error: 'email, password et displayName requis' });
      }
      const safeRole = role === 'admin' ? 'admin' : 'member';
      const hash = await hashPassword(password);
      try {
        const { rows } = await query(
          `INSERT INTO users (email, password_hash, display_name, role)
           VALUES ($1, $2, $3, $4) RETURNING *`,
          [email.toLowerCase(), hash, displayName, safeRole],
        );
        return reply.code(201).send(mapUser(rows[0]));
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          return reply.code(409).send({ error: 'Cet email existe déjà' });
        }
        throw err;
      }
    },
  );

  // GET /auth/users — liste des membres (admin)
  app.get('/auth/users', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const { rows } = await query('SELECT * FROM users ORDER BY created_at');
    return rows.map(mapUser);
  });
}
