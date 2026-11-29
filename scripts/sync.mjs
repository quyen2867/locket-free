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

function resignBuffer(rawBuf, tmpDir, cert, index) {
  const rawIn = path.join(tmpDir, `in_${index}.mobileconfig`);
  const xmlRaw = path.join(tmpDir, `raw_${index}.xml`);
  const xmlNew = path.join(tmpDir, `new_${index}.xml`);
  const signedOut = path.join(tmpDir, `out_${index}.mobileconfig`);

  fs.writeFileSync(rawIn, rawBuf);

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
  const serverBuffers = {};
  let ipaLink = null;

  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.goto(UPSTREAM_URL, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(2000);

    for (let sid = 1; sid <= 5; sid++) {
      const btn = page.locator(`button:has-text("Tải cấu hình Server ${sid}")`).first();
      const count = await btn.count();
      if (count === 0 || (await btn.isDisabled())) {
        console.log(`Server ${sid}: button missing or disabled (maintenance).`);
        serverBuffers[sid] = null;
        continue;
      }

      try {
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: 6000 }),
          btn.click(),
        ]);
        const dlPath = await download.path();
        if (dlPath) {
          serverBuffers[sid] = fs.readFileSync(dlPath);
          console.log(`Server ${sid}: downloaded ${serverBuffers[sid].length} bytes.`);
          continue;
        }
      } catch {
        // Fallback: check if clicking revealed a data: link
        const dataHref = await page.evaluate((id) => {
          const links = [...document.querySelectorAll('a[href^="data:application/x-apple-aspen-config"]')];
          const found = links.find((a) => (a.getAttribute('download') || '').includes(`sever${id}`)) || links[links.length - 1];
          return found ? found.getAttribute('href') : null;
        }, sid);

        if (dataHref && dataHref.includes('base64,')) {
          serverBuffers[sid] = Buffer.from(dataHref.split('base64,')[1].trim(), 'base64');
          console.log(`Server ${sid}: extracted from fallback link (${serverBuffers[sid].length} bytes).`);
        } else {
          console.log(`Server ${sid}: no download triggered (maintenance).`);
          serverBuffers[sid] = null;
        }
      }
    }

    // Check IPA link on #ipa tab
    const ipaTab = page.locator('button:has-text("Locket Gold IPA")').first();
    if (await ipaTab.count()) {
      await ipaTab.click();
      await page.waitForTimeout(500);
      ipaLink = await page.evaluate(() => {
        return document.querySelector('a[href*="mediafire.com/file/"]')?.getAttribute('href') || null;
      });
    }
  } finally {
    await browser.close();
  }

  const foundCount = Object.values(serverBuffers).filter(Boolean).length;
  if (foundCount === 0) {
    console.log('Could not capture any .mobileconfig downloads; keeping current index.html.');
    return;
  }

  let indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'locket-sync-'));

  try {
    const cert = ensureCert(tmpDir);
    let activeCount = 0;

    for (let sid = 1; sid <= 5; sid++) {
      const buf = serverBuffers[sid];
      if (buf && buf.length > 500) {
        activeCount++;
        const updated = resignBuffer(buf, tmpDir, cert, sid);
        const patchRe = new RegExp(
          `(id:\\s*${sid},[\\s\\S]*?size:\\s*')[^']*(',[\\s\\S]*?sha256:\\s*')[^']*(',[\\s\\S]*?dataUri:\\s*)"[^"]*"(,[\\s\\S]*?maintenance:\\s*)(?:true|false)`
        );
        indexHtml = indexHtml.replace(
          patchRe,
          `$1${updated.size}$2${updated.sha256}$3${JSON.stringify(updated.dataUri)}$4false`
        );
        console.log(`Server ${sid}: re-signed as quyen07 (${updated.size})`);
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

    if (ipaLink) {
      indexHtml = indexHtml.replace(
        /https:\/\/www\.mediafire\.com\/file\/[^\s"'<>]+/g,
        ipaLink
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
