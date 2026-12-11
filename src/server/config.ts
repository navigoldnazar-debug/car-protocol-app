// All settings come from environment variables (see README).
function env(name: string, def = ''): string {
  return (process.env[name] ?? def).trim();
}

export const config = {
  port: Number(env('PORT', '3000')),
  databaseUrl: env('DATABASE_URL', 'postgres://cp:cp@localhost:5432/cp'),
  // STORAGE: "s3" (production) or "local" (development, files on disk)
  storage: env('STORAGE', 's3') as 's3' | 'local',
  localDir: env('LOCAL_STORAGE_DIR', './uploads-local'),
  s3: {
    endpoint: env('S3_ENDPOINT'),
    region: env('S3_REGION', 'auto'),
    bucket: env('S3_BUCKET'),
    accessKeyId: env('S3_ACCESS_KEY_ID'),
    secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: env('S3_FORCE_PATH_STYLE', 'false') === 'true',
  },
  // MAIL_PROVIDER: "resend", "sendgrid" or "log" (development: only writes to the log)
  mailProvider: env('MAIL_PROVIDER', 'resend') as 'resend' | 'sendgrid' | 'log',
  mailApiKey: env('MAIL_API_KEY'),
  mailFrom: env('MAIL_FROM'),
  companyName: env('COMPANY_NAME', 'Car Protocol'),
  // Optional: enables the «Let AI check the photos» button
  anthropicApiKey: env('ANTHROPIC_API_KEY'),
  aiModel: env('AI_MODEL', 'claude-opus-5-5'),
  cookieSecure: env('COOKIE_SECURE', process.env.NODE_ENV === 'production' ? 'true' : 'false') === 'true',
};
