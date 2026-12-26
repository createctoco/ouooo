import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import localeData from '../src/i18n/locales.json' with { type: 'json' };

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stateRoot = join(root, '.ouooo-control');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxCommand = process.platform === 'win32' ? 'npx.cmd' : 'npx';
let databaseId = process.env.OUOOO_D1_DATABASE_ID;
let sessionNamespaceId = process.env.OUOOO_SESSION_KV_ID;
const requested = process.argv.slice(2);
const localeNames = requested.length ? requested : Object.keys(localeData.locales);
const publishedLocales = Object.keys(localeData.locales).join(',');
const manageRoutes = process.env.OUOOO_MANAGE_ROUTES !== '0';

for (const locale of localeNames) {
  if (!localeData.locales[locale]) throw new Error(`Unsupported locale: ${locale}`);
}

function invocation(command, args) {
  if (process.platform !== 'win32' || !command.endsWith('.cmd')) return { command, args };
  return {
    command: process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
    args: ['/d', '/s', '/c', command, ...args],
  };
}

function run(command, args, environment) {
  return new Promise((resolvePromise, rejectPromise) => {
    const call = invocation(command, args);
    const child = spawn(call.command, call.args, {
      cwd: root,
      env: { ...process.env, ...environment },
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', rejectPromise);
    child.on('close', (code) =>
      code === 0 ? resolvePromise() : rejectPromise(new Error(`${command} exited with code ${code}.`))
    );
  });
}

function runWithRetry(command, args, environment, { label, attempts = 3, baseDelayMs = 5_000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const attemptStep = async (attempt) => {
      try {
        await run(command, args, environment);
        resolvePromise();
      } catch (error) {
        if (attempt >= attempts) {
          rejectPromise(error);
          return;
        }
        const delay = baseDelayMs * 2 ** (attempt - 1) + Math.random() * 500;
        process.stdout.write(
          `[OUOOO] ${label} attempt ${attempt}/${attempts} failed; retrying in ${Math.round(delay / 1000)}s.\n`
        );
        setTimeout(() => attemptStep(attempt + 1), delay);
      }
    };
    attemptStep(1);
  });
}

function capture(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const call = invocation(command, args);
    const child = spawn(call.command, call.args, {
      cwd: root,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', WRANGLER_LOG_PATH: join(stateRoot, 'wrangler.log') },
      shell: false,
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk.toString()));
    child.stderr.on('data', (chunk) => (output += chunk.toString()));
    child.on('error', rejectPromise);
    child.on('close', (code) =>
      code === 0 ? resolvePromise(output) : rejectPromise(new Error(`${command} exited with code ${code}: ${output}`))
    );
  });
}

await mkdir(stateRoot, { recursive: true });
if (!databaseId) {
  const output = await capture(npxCommand, ['wrangler', 'd1', 'list', '--json']);
  const databases = JSON.parse(output.slice(output.indexOf('[')));
  databaseId = databases.find((item) => item.name === 'ouooo-catalog')?.uuid;
}
if (!sessionNamespaceId) {
  const output = await capture(npxCommand, ['wrangler', 'kv', 'namespace', 'list']);
  const namespaces = JSON.parse(output.slice(output.indexOf('[')));
  sessionNamespaceId = namespaces.find((item) => item.title === 'ouooo-catalog-session')?.id;
}
if (!databaseId) throw new Error('Cloudflare D1 database "ouooo-catalog" was not found.');
if (!sessionNamespaceId) throw new Error('Cloudflare KV namespace "ouooo-catalog-session" was not found.');

process.stdout.write('\n[OUOOO] Building cross-locale product slug map\n');
await run(process.execPath, ['scripts/build-product-slug-map.mjs'], {});

if (localeNames.some((locale) => locale !== localeData.defaultLocale)) {
  const english = localeData.locales[localeData.defaultLocale];
  const environment = {
    ASTRO_TELEMETRY_DISABLED: '1',
    OUOOO_LOCALE: localeData.defaultLocale,
    OUOOO_SITE_URL: `https://${english.host}`,
    OUOOO_PUBLISHED_LOCALES: publishedLocales,
  };
  process.stdout.write('\n[OUOOO] Extracting the approved English page-copy scope\n');
  await run(npmCommand, ['run', 'build'], environment);
  await run(npmCommand, ['run', 'extract:site-copy'], environment);
  for (const locale of localeNames.filter((item) => item !== localeData.defaultLocale)) {
    await run(npmCommand, ['run', 'translate:site-copy'], { ...environment, OUOOO_LOCALE: locale });
  }
}
for (const locale of localeNames) {
  const definition = localeData.locales[locale];
  const workerName = locale === localeData.defaultLocale ? 'ouooo-catalog' : `ouooo-${locale}`;
  const configFile = join(stateRoot, `deploy-${locale}.jsonc`);
  const config = {
    $schema: '../node_modules/wrangler/config-schema.json',
    name: workerName,
    main: '../dist/server/entry.mjs',
    compatibility_date: '2026-08-01',
    compatibility_flags: ['nodejs_compat'],
    ...(manageRoutes
      ? {
          routes:
            locale === localeData.defaultLocale
              ? [{ pattern: `${definition.host}/*`, zone_name: definition.host }]
              : [{ pattern: definition.host, custom_domain: true }],
        }
      : {}),
    assets: { directory: '../dist/client', binding: 'ASSETS' },
    d1_databases: [
      {
        binding: 'DB',
        database_name: 'ouooo-catalog',
        database_id: databaseId,
        migrations_dir: '../migrations',
      },
    ],
    kv_namespaces: [{ binding: 'SESSION', id: sessionNamespaceId }],
    observability: { enabled: true, head_sampling_rate: 0.1 },
  };
  await writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  const environment = {
    ASTRO_TELEMETRY_DISABLED: '1',
    WRANGLER_LOG_PATH: join(stateRoot, `deploy-${locale}.log`),
    OUOOO_LOCALE: locale,
    OUOOO_SITE_URL: `https://${definition.host}`,
    OUOOO_PUBLISHED_LOCALES: publishedLocales,
  };
  process.stdout.write(`\n[OUOOO] Building ${locale} for ${definition.host}\n`);
  await run(npmCommand, ['run', 'build'], environment);
  if (locale !== localeData.defaultLocale) {
    await run(npmCommand, ['run', 'localize:built-html'], environment);
    await run(npmCommand, ['run', 'verify:localized-html'], environment);
  }

  // Point this locale's robots.txt at its own sitemap so search engines
  // discover the per-host sitemap (the shared public robots.txt is EN-only).
  const robotsFile = join(root, 'dist', 'client', 'robots.txt');
  try {
    const robots = await readFile(robotsFile, 'utf8');
    const sitemapUrl = `https://${definition.host}/sitemap.xml`;
    const nextRobots = /^Sitemap:.*$/m.test(robots)
      ? robots.replace(/^Sitemap:.*$/m, `Sitemap: ${sitemapUrl}`)
      : `${robots.replace(/\s*$/, '\n')}\nSitemap: ${sitemapUrl}\n`;
    await writeFile(robotsFile, nextRobots, 'utf8');
    process.stdout.write(`[OUOOO] robots.txt sitemap -> ${sitemapUrl}\n`);
  } catch (error) {
    process.stdout.write(
      `[OUOOO] robots.txt update skipped: ${error instanceof Error ? error.message : String(error)}\n`
    );
  }

  process.stdout.write(`[OUOOO] Deploying ${locale} to ${workerName}\n`);
  await runWithRetry(
    npxCommand,
    [
      'wrangler',
      'deploy',
      join(root, 'dist', 'server', 'entry.mjs'),
      '--config',
      configFile,
      '--assets',
      join(root, 'dist', 'client'),
    ],
    environment,
    { label: `Deploying ${workerName}` }
  );
  process.stdout.write(`[OUOOO] Deployed https://${definition.host}\n`);
}
