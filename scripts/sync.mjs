import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const UPSTREAM_URL = 'https://quyt.vercel.app';
const INDEX_PATH = path.resolve(process.cwd(), 'index.html');

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SyncBot/1.0)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

function ensureCert(tmpDir) {
  const keyPath = path.join(tmpDir, 'quyen07.key');
  const crtPath = path.join(tmpDir, 'quyen07.crt');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', crtPath,
    '-days', '3650', '-subj', '/CN=quyen07/O=quyen07',
  ], { stdio: 'ignore' });
  return { keyPath, crtPath };
}

function resignMobileConfig(base64Payload, tmpDir, cert, index) {
  const rawIn = path.join(tmpDir, `in_${index}.mobileconfig`);
  const xmlRaw = path.join(tmpDir, `raw_${index}.xml`);
  const xmlNew = path.join(tmpDir, `new_${index}.xml`);
  const signedOut = path.join(tmpDir, `out_${index}.mobileconfig`);

  fs.writeFileSync(rawIn, Buffer.from(base64Payload, 'base64'));

  try {
    execFileSync('openssl', [
      'smime', '-verify', '-noverify', '-inform', 'DER',
      '-in', rawIn, '-out', xmlRaw,
    ], { stdio: 'ignore' });
  } catch {
    // Fallback if unsigned XML
    fs.copyFileSync(rawIn, xmlRaw);
  }

  let xml = fs.readFileSync(xmlRaw, 'utf8');
  xml = xml.replaceAll('quýt💤', 'quyen07').replaceAll('quýt', 'quyen07');
  fs.writeFileSync(xmlNew, xml, 'utf8');

  execFileSync('openssl', [
    'smime', '-sign', '-signer', cert.crtPath, '-inkey', cert.keyPath,
    '-nodetach', '-outform', 'DER', '-in', xmlNew, '-out', signedOut,
  ], { stdio: 'ignore' });

  const outBuf = fs.readFileSync(signedOut);
  return {
    dataUri: `data:application/x-apple-aspen-config;base64,${outBuf.toString('base64')}`,
    sha256: crypto.createHash('sha256').update(outBuf).digest('hex'),
    size: `${(outBuf.length / 1024).toFixed(1)} KB`,
  };
}

async function main() {
  if (!fs.existsSync(INDEX_PATH)) {
    throw new Error('index.html not found in repository root.');
  }

  console.log(`Fetching ${UPSTREAM_URL}...`);
  const html = await fetchText(UPSTREAM_URL);

  // Collect HTML + any same-origin JS bundles
  const scriptSrcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => m[1])
    .filter((src) => !src.startsWith('http') || src.startsWith(UPSTREAM_URL));

  let corpus = html;
  for (const src of scriptSrcs) {
    try {
      const fullUrl = new URL(src, UPSTREAM_URL).toString();
      corpus += '\n' + (await fetchText(fullUrl));
    } catch (err) {
      console.warn(`Skipped script ${src}: ${err.message}`);
    }
  }

  // Match mobileconfig data URIs
  const dataUriMatches = [...corpus.matchAll(/data:application\/x-apple-aspen-config;base64,([A-Za-z0-9+/=]+)/g)];
  if (dataUriMatches.length === 0) {
    console.log('No mobileconfig base64 payloads found in upstream HTML/JS; keeping current index.html.');
    return;
  }

  let indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'locket-sync-'));

  try {
    const cert = ensureCert(tmpDir);
    const serverIds = [1, 2, 3, 4, 5];
    let activeCount = 0;

    for (const sid of serverIds) {
      // Look for payload near server filename or SERVER X marker
      const markerRegex = new RegExp(
        `(?:locketfreesever${sid}\\.mobileconfig|SERVER\\s*${sid})[\\s\\S]{0,2500}?data:application\\/x-apple-aspen-config;base64,([A-Za-z0-9+/=]+)`,
        'i'
      );
      const match = corpus.match(markerRegex);
      const isMaintenance = !match;

      if (!isMaintenance) {
        activeCount++;
        const updated = resignMobileConfig(match[1], tmpDir, cert, sid);
        const patchRe = new RegExp(
          `(id:\\s*${sid},[\\s\\S]*?size:\\s*')[^']*(',[\\s\\S]*?sha256:\\s*')[^']*(',[\\s\\S]*?dataUri:\\s*)"[^"]*"(,[\\s\\S]*?maintenance:\\s*)(?:true|false)`
        );
        indexHtml = indexHtml.replace(
          patchRe,
          `$1${updated.size}$2${updated.sha256}$3${JSON.stringify(updated.dataUri)}$4false`
        );
        console.log(`Server ${sid}: synced & re-signed (${updated.size})`);
      } else {
        const maintRe = new RegExp(
          `(id:\\s*${sid},[\\s\\S]*?dataUri:\\s*)"[^"]*"(,[\\s\\S]*?maintenance:\\s*)(?:true|false)`
        );
        indexHtml = indexHtml.replace(maintRe, `$1""$2true`);
        console.log(`Server ${sid}: marked as maintenance`);
      }
    }

    // Update status summary text
    indexHtml = indexHtml.replace(
      /\d+\/5 tệp sẵn sàng[^<]*/,
      `${activeCount}/5 tệp sẵn sàng • Chuẩn MIME Safari iOS`
    );

    // Sync MediaFire IPA link if present
    const mfMatch = corpus.match(/https:\/\/www\.mediafire\.com\/file\/[^\s"'<>]+/);
    if (mfMatch) {
      indexHtml = indexHtml.replace(
        /https:\/\/www\.mediafire\.com\/file\/[^\s"'<>]+/g,
        mfMatch[0]
      );
    }

    fs.writeFileSync(INDEX_PATH, indexHtml, 'utf8');
    console.log(`Sync complete. Active servers: ${activeCount}/5`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Sync failed:', err);
  process.exit(1);
});
