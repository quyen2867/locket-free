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

async function captureDownload(page, locator) {
  try {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 6000 }),
      locator.click(),
    ]);
    const dlPath = await download.path();
    if (dlPath) return fs.readFileSync(dlPath);
  } catch {
    return null;
  }
  return null;
}

async function main() {
  if (!fs.existsSync(INDEX_PATH)) {
    throw new Error('index.html not found in repository root.');
  }

  console.log(`Opening ${UPSTREAM_URL} in headless Chrome...`);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const serverBuffers = {};
  const srBuffers = {};
  let ipaLink = null;

  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.goto(UPSTREAM_URL, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(2000);

    // 1. Sync 5 DNS Servers
    for (let sid = 1; sid <= 5; sid++) {
      const btn = page.locator(`button:has-text("Tải cấu hình Server ${sid}")`).first();
      if ((await btn.count()) === 0 || (await btn.isDisabled())) {
        serverBuffers[sid] = null;
        continue;
      }
      serverBuffers[sid] = await captureDownload(page, btn);
      if (serverBuffers[sid]) console.log(`DNS Server ${sid}: ${serverBuffers[sid].length} bytes.`);
    }

    // 2. Switch to Shadowrocket tab and capture 2 anti-revoke + 3 config/module files
    const srTab = page.locator('button:has-text("Shadowrocket"), a:has-text("Shadowrocket")').first();
    if (await srTab.count()) {
      await srTab.click();
      await page.waitForTimeout(1000);

      const srTargets = [
        { key: 'LocketGold.mobileconfig', selectors: ['LocketGold.mobileconfig', 'Chống thu hồi #1'] },
        { key: 'locketlam.mobileconfig', selectors: ['locketlam.mobileconfig', 'Chống thu hồi #2'] },
        { key: 'All_In_One.sgmodule', selectors: ['All_In_One.sgmodule', 'All In One VIP'] },
        { key: 'All_In_One.conf', selectors: ['All_In_One.conf', 'Cấu hình: All In One'] },
        { key: 'locketmphong.conf', selectors: ['locketmphong.conf', 'Locket Gold v9.5'] },
      ];

      for (const item of srTargets) {
        let buf = null;
        for (const text of item.selectors) {
          const cardBtn = page.locator(`article:has-text("${text}") button, div:has-text("${text}") >> button:has-text("Tải")`).first();
          if (await cardBtn.count()) {
            buf = await captureDownload(page, cardBtn);
            if (buf) break;
          }
        }
        if (buf) {
          srBuffers[item.key] = buf;
          console.log(`Shadowrocket ${item.key}: ${buf.length} bytes.`);
        }
      }
    }

    // 3. Check IPA link
    const ipaTab = page.locator('button:has-text("Locket Gold IPA"), a:has-text("Locket Gold IPA")').first();
    if (await ipaTab.count()) {
      await ipaTab.click();
      await page.waitForTimeout(500);
      ipaLink = await page.evaluate(() => document.querySelector('a[href*="mediafire.com/file/"]')?.getAttribute('href') || null);
    }
  } finally {
    await browser.close();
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
      } else {
        const maintRe = new RegExp(
          `(id:\\s*${sid},[\\s\\S]*?dataUri:\\s*)"[^"]*"(,[\\s\\S]*?maintenance:\\s*)(?:true|false)`
        );
        indexHtml = indexHtml.replace(maintRe, `$1""$2true`);
      }
    }

    indexHtml = indexHtml.replace(
      /\d+\/5 tệp sẵn sàng[^<]*/,
      `${activeCount}/5 tệp sẵn sàng • Chuẩn MIME Safari iOS`
    );

    // Embed Shadowrocket real files
    const srMap = {};
    for (const [name, buf] of Object.entries(srBuffers)) {
      if (name.endsWith('.mobileconfig')) {
        srMap[name] = resignBuffer(buf, tmpDir, cert, name).dataUri;
      } else {
        const txt = buf.toString('utf8').replaceAll('quýt💤', 'quyen07').replaceAll('quýt', 'quyen07');
        srMap[name] = `data:text/plain;charset=utf-8,${encodeURIComponent(txt)}`;
      }
    }

    if (Object.keys(srMap).length > 0) {
      const injectBlock = `window.SR_REAL_FILES = ${JSON.stringify(srMap)};`;
      if (indexHtml.includes('window.SR_REAL_FILES =')) {
        indexHtml = indexHtml.replace(/window\.SR_REAL_FILES = \{[\s\S]*?\};/, injectBlock);
      } else {
        indexHtml = indexHtml.replace(
          'window.downloadSRFile = function(filename) {',
          `${injectBlock}\n    window.downloadSRFile = function(filename) {\n      if (window.SR_REAL_FILES && window.SR_REAL_FILES[filename]) {\n        const a = document.createElement('a'); a.href = window.SR_REAL_FILES[filename]; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); showToast('Đang tải ' + filename + '...', 'success'); return;\n      }`
        );
        indexHtml = indexHtml.replace(
          "triggerSampleDownload(fname, `<?xml version=\"1.0\" encoding=\"UTF-8\"?>\\n<!-- Anti-Revoke ${fname} -->\\n<plist version=\"1.0\"><dict></dict></plist>`);",
          "if (window.SR_REAL_FILES && window.SR_REAL_FILES[fname]) { window.location.href = window.SR_REAL_FILES[fname]; showToast('Đang tải ' + fname + '...', 'success'); } else { triggerSampleDownload(fname, `<?xml version=\"1.0\" encoding=\"UTF-8\"?>\\n<!-- Anti-Revoke ${fname} -->\\n<plist version=\"1.0\"><dict></dict></plist>`); }"
        );
      }
    }

    if (ipaLink) {
      indexHtml = indexHtml.replace(/https:\/\/www\.mediafire\.com\/file\/[^\s"'<>]+/g, ipaLink);
    }

    fs.writeFileSync(INDEX_PATH, indexHtml, 'utf8');
    console.log(`Sync complete. DNS: ${activeCount}/5, Shadowrocket: ${Object.keys(srMap).length}/5`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Sync failed:', err);
  process.exit(1);
});
