import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { migrate } from '../db/migrate.js';
import { pool, query } from '../db/pool.js';
import { hashPassword } from '../lib/auth.js';

// Crée le premier compte admin de manière interactive.
// Usage : npm run seed   (ou : EMAIL=.. PASSWORD=.. NAME=.. npm run seed)

async function main(): Promise<void> {
  await migrate();

  let email = process.env.EMAIL;
  let password = process.env.PASSWORD;
  let name = process.env.NAME;

  if (!email || !password || !name) {
    const rl = createInterface({ input: stdin, output: stdout });
    email ??= await rl.question('Email admin : ');
    name ??= await rl.question('Nom affiché : ');
    password ??= await rl.question('Mot de passe : ');
    rl.close();
  }

  const hash = await hashPassword(password!);
  await query(
    `INSERT INTO users (email, password_hash, display_name, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'`,
    [email!.toLowerCase(), hash, name!],
  );
  console.log(`Compte admin prêt : ${email}`);
}

main()
  .then(() => pool.end())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
