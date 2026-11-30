import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { chromium } from 'playwright-core';

const UPSTREAM_URL = 'https://quyt.vercel.app';
const SITE_ORIGIN = 'https://locket-free.vercel.app';
const INDEX_PATH = path.resolve(process.cwd(), 'index.html');
const SR_DIR = path.resolve(process.cwd(), 'sr');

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

async function captureDownloadWithName(page, locator) {
  try {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 4000 }),
      locator.click({ timeout: 4000 }),
    ]);
    const dlPath = await download.path();
    const filename = download.suggestedFilename();
    if (dlPath && filename) return { filename, buf: fs.readFileSync(dlPath) };
  } catch {
    return null;
  }
  return null;
}

async function main() {
  if (!fs.existsSync(INDEX_PATH)) throw new Error('index.html not found.');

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

    for (let sid = 1; sid <= 5; sid++) {
      const btn = page.locator(`button:has-text("Tải cấu hình Server ${sid}")`).first();
      if ((await btn.count()) === 0 || (await btn.isDisabled())) {
        serverBuffers[sid] = null;
        continue;
      }
      const res = await captureDownloadWithName(page, btn);
      serverBuffers[sid] = res ? res.buf : null;
      if (serverBuffers[sid]) console.log(`DNS Server ${sid}: ${serverBuffers[sid].length} bytes.`);
    }

    const srTabs = page.locator('button:visible:has-text("Shadowrocket"), a:visible:has-text("Shadowrocket")');
    const cnt = await srTabs.count();
    for (let t = 0; t < cnt; t++) {
      await srTabs.nth(t).click().catch(() => {});
      await page.waitForTimeout(800);
      const visible = await page.locator('text=LocketGold.mobileconfig').first().isVisible().catch(() => false);
      if (visible) break;
    }

    const srLabels = await page.evaluate(() => {
      return [...document.querySelectorAll('button')]
        .filter((b) => b.offsetParent !== null)
        .map((b) => (b.innerText || '').replace(/\s+/g, ' ').trim())
        .filter((t) => /Tải|Cài|All_In_One|locketmphong|sgmodule|conf/i.test(t) && !/Server \d|1\. Tải bằng Safari/i.test(t));
    });

    console.log('SR download buttons found:', srLabels);
    const seen = {};
    for (const label of srLabels) {
      const idx = seen[label] || 0;
      seen[label] = idx + 1;
      const btn = page.locator('button:visible', { hasText: label }).nth(idx);
      if ((await btn.count()) === 0) continue;
      const res = await captureDownloadWithName(page, btn);
      if (res && res.buf.length > 100) {
        srBuffers[res.filename] = res.buf;
        console.log(`Shadowrocket ${res.filename}: ${res.buf.length} bytes.`);
      }
    }

    const ipaTab = page.locator('button:visible:has-text("Locket Gold IPA"), a:visible:has-text("Locket Gold IPA")').first();
    if (await ipaTab.count()) {
      await ipaTab.click().catch(() => {});
      await page.waitForTimeout(800);
      ipaLink = await page.evaluate(() => document.querySelector('a[href*="mediafire.com/file/"]')?.getAttribute('href') || null);
    }
  } finally {
    await browser.close();
  }

  let indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'locket-sync-'));
  fs.mkdirSync(SR_DIR, { recursive: true });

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

    const srMap = {};
    for (const [name, buf] of Object.entries(srBuffers)) {
      if (name.endsWith('.mobileconfig')) {
        srMap[name] = resignBuffer(buf, tmpDir, cert, name).dataUri;
      } else {
        const txt = buf.toString('utf8').replaceAll('quýt💤', 'quyen07').replaceAll('quýt', 'quyen07');
        fs.writeFileSync(path.join(SR_DIR, name), txt, 'utf8');
        const publicUrl = `${SITE_ORIGIN}/sr/${name}`;
        srMap[name] = name.endsWith('.sgmodule')
          ? `shadowrocket://install?module=${publicUrl}`
          : `shadowrocket://config/add/${publicUrl}`;
      }
    }

    if (Object.keys(srMap).length > 0) {
      const injectBlock = `window.SR_REAL_FILES = ${JSON.stringify(srMap)};`;
      if (indexHtml.includes('window.SR_REAL_FILES =')) {
        indexHtml = indexHtml.replace(/window\.SR_REAL_FILES = \{[\s\S]*?\};/, injectBlock);
      } else {
        indexHtml = indexHtml.replace(
          'window.downloadSRFile = function(filename) {',
          `${injectBlock}\n    window.downloadSRFile = function(filename) {\n      if (window.SR_REAL_FILES && window.SR_REAL_FILES[filename]) {\n        window.location.href = window.SR_REAL_FILES[filename]; showToast('Đang mở Shadowrocket để cài ' + filename + '...', 'success'); return;\n      }`
        );
        indexHtml = indexHtml.replace(
          "triggerSampleDownload(fname, `<?xml version=\"1.0\" encoding=\"UTF-8\"?>\\n<!-- Anti-Revoke ${fname} -->\\n<plist version=\"1.0\"><dict></dict></plist>`);",
          "if (window.SR_REAL_FILES && window.SR_REAL_FILES[fname]) { window.location.href = window.SR_REAL_FILES[fname]; showToast('Đang tải ' + fname + '...', 'success'); } else { triggerSampleDownload(fname, `<?xml version=\"1.0\" encoding=\"UTF-8\"?>\\n<!-- Anti-Revoke ${fname} -->\\n<plist version=\"1.0\"><dict></dict></plist>`); }"
        );
      }

      // Upgrade renderSRFiles to show direct <a href="shadowrocket://..."> + Download file + Copy link
      const renderStart = indexHtml.indexOf('    function renderSRFiles() {');
      const renderEnd = indexHtml.indexOf('    window.downloadSRFile = function(');
      if (renderStart !== -1 && renderEnd !== -1) {
        const newRenderFn = `    function renderSRFiles() {
      const grid = document.getElementById('sr-grid');
      const filtered = SR_FILES.filter(item => state.srFilter === 'all' || item.type === state.srFilter);
      const isLight = state.theme === 'light';
      const cardCls = isLight ? 'bg-white border-slate-200 shadow-sm' : 'bg-white/[0.03] border-white/10';
      const mutedCls = isLight ? 'text-slate-600' : 'text-slate-400';

      grid.innerHTML = filtered.map(item => {
        const srScheme = (window.SR_REAL_FILES && window.SR_REAL_FILES[item.file]) ? window.SR_REAL_FILES[item.file] : '#';
        const rawUrl = '${SITE_ORIGIN}/sr/' + item.file;
        return \`
        <article class="rounded-2xl border \${cardCls} p-5 flex flex-col justify-between gap-4">
          <div class="space-y-3">
            <div class="flex items-start justify-between gap-2">
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/30">\${item.badge}</span>
              <span class="font-mono text-xs px-2 py-0.5 rounded-lg bg-white/5 border border-white/10">\${item.size}</span>
            </div>
            <h3 class="text-base font-bold">\${item.title}</h3>
            <p class="text-xs \${mutedCls} leading-relaxed">\${item.desc}</p>
            <div class="font-mono text-xs text-amber-400 bg-amber-500/10 px-3 py-2 rounded-xl border border-amber-500/20 truncate">\${item.file}</div>
          </div>
          <div class="space-y-2">
            <a href="\${srScheme}" class="block w-full text-center py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs sm:text-sm transition-all active:scale-95">
              🚀 Mở &amp; Cài vào Shadowrocket
            </a>
            <div class="grid grid-cols-2 gap-2">
              <a href="/sr/\${item.file}" download="\${item.file}" class="text-center py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold">⬇️ Tải file</a>
              <button type="button" onclick="copyText('\${rawUrl}', 'Đã copy link')" class="py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold">📋 Copy link</button>
            </div>
          </div>
        </article>
        \`;
      }).join('');
    }

    `;
        indexHtml = indexHtml.slice(0, renderStart) + newRenderFn + indexHtml.slice(renderEnd);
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
