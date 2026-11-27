import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

// The repo-root .env is gitignored. It is the only place the API key lives.
const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);

const EnvSchema = z.object({
  // Optional in M1: the server must start without it.
  OPENAI_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3000)),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  // Fail fast, and print only which variables are wrong, never their values.
  const fields = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  console.error(`Invalid environment:\n  ${fields.join('\n  ')}`);
  process.exit(1);
}

export const env = parsed.data;
export const aiEnabled = env.OPENAI_API_KEY !== undefined;
