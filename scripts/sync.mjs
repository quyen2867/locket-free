import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { chromium } from 'playwright-core';

const UPSTREAM_URL = 'https://quyt.vercel.app';
const INDEX_PATH = path.resolve(process.cwd(), 'index.html');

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

  console.log(`Opening ${UPSTREAM_URL} in headless Chrome...`);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let extracted;

  try {
    const page = await browser.newPage();
    await page.goto(UPSTREAM_URL, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(2500);

    extracted = await page.evaluate(() => {
      const results = {};
      const links = [...document.querySelectorAll('a[href^="data:application/x-apple-aspen-config"]')];

      for (let sid = 1; sid <= 5; sid++) {
        const expectedFile = `locketfreesever${sid}.mobileconfig`;
        let match = links.find((a) => (a.getAttribute('download') || '').toLowerCase() === expectedFile);

        if (!match) {
          match = links.find((a) => {
            const card = a.closest('article, section, div[class*="rounded"], div[class*="border"]');
            const txt = card ? card.innerText : '';
            return new RegExp(`SERVER\\s*${sid}\\b|${expectedFile}`, 'i').test(txt);
          });
        }

        const href = match ? match.getAttribute('href') : '';
        const b64 = href.includes('base64,') ? href.split('base64,')[1].trim() : '';
        results[sid] = b64 || null;
      }

      // Check MediaFire IPA link if visible
      const ipaLink = document.querySelector('a[href*="mediafire.com/file/"]')?.getAttribute('href') || null;
      return { servers: results, ipaLink, totalLinks: links.length };
    });
  } finally {
    await browser.close();
  }

  console.log(`Found ${extracted.totalLinks} .mobileconfig link(s) in rendered DOM.`);
  if (extracted.totalLinks === 0) {
    console.log('No mobileconfig links rendered; keeping current index.html.');
    return;
  }

  let indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'locket-sync-'));

  try {
    const cert = ensureCert(tmpDir);
    let activeCount = 0;

    for (let sid = 1; sid <= 5; sid++) {
      const b64 = extracted.servers[sid];
      if (b64) {
        activeCount++;
        const updated = resignMobileConfig(b64, tmpDir, cert, sid);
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

    indexHtml = indexHtml.replace(
      /\d+\/5 tệp sẵn sàng[^<]*/,
      `${activeCount}/5 tệp sẵn sàng • Chuẩn MIME Safari iOS`
    );

    if (extracted.ipaLink) {
      indexHtml = indexHtml.replace(
        /https:\/\/www\.mediafire\.com\/file\/[^\s"'<>]+/g,
        extracted.ipaLink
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
