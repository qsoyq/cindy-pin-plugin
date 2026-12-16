const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

async function exercise(browser, locale, colorScheme, width) {
  const page = await browser.newPage({ colorScheme, viewport: { width, height: 480 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(4500);
  const zh = locale === 'zh-CN';
  let settings = { unrelated: 42 };
  let failed = false;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'https://plugin.test') {
      errors.push('External request');
      return route.abort();
    }
    if (url.pathname === '/app-context') return route.fulfill({ json: { context: { uiLocale: locale } } });
    if (url.pathname === '/kv') {
      if (failed) return route.fulfill({ status: 503 });
      if (request.method() === 'PUT') {
        settings = JSON.parse(request.postData());
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ json: settings });
    }
    if (!['/settings.html', '/settings.css', '/settings.js'].includes(url.pathname)) return route.abort();
    return route.fulfill({ path: path.join(__dirname, '../auto-pin', url.pathname),
      headers: { 'Content-Security-Policy': "default-src 'self'" } });
  });
  await page.goto('https://plugin.test/settings.html');
  const dialogue = page.getByRole('switch', { name: zh ? '新对话' : 'New conversations' });
  const project = page.getByRole('switch', { name: zh ? '新项目任务' : 'New project tasks' });
  const foreground = page.getByRole('switch', {
    name: zh ? '仅置顶本机前台会话' : 'Only pin foreground sessions on this computer'
  });
  await page.waitForSelector('fieldset:enabled');
  const extra = [
    [
      "subtask",
      "主任务派发的子任务",
      "Subtasks dispatched by a main task"
    ],
    [
      "automation",
      "自动化创建的任务",
      "Automation tasks"
    ],
    [
      "worker",
      "Orca 协作 Worker 任务",
      "Orca Worker tasks"
    ],
    [
      "routine",
      "伙伴例行任务",
      "Companion routines"
    ],
    [
      "plugin",
      "插件创建的任务",
      "Plugin-created tasks"
    ]
  ];
  assert.equal(await page.getByRole('switch').count(), 8);
  for (const [key, cn, en] of extra) {
    const input = page.getByRole('switch', { name: zh ? cn : en, exact: true });
    assert.equal(await input.getAttribute('id'), key);
    assert.equal(await input.isChecked(), false);
  }
  assert.equal(await dialogue.isChecked(), true);
  assert.equal(await project.isChecked(), true);
  assert.equal(await foreground.isChecked(), false);
  assert.match(await page.locator('#foreground-note').innerText(), zh ? /远程/ : /remotely/);
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await dialogue.click();
  await page.getByText(zh ? '已保存' : 'Saved', { exact: true }).waitFor();
  assert.deepEqual(settings, { unrelated: 42, dialogue: false });
  await foreground.click();
  await page.waitForSelector('fieldset:enabled');
  assert.deepEqual(settings, { unrelated: 42, dialogue: false, foregroundOnly: true });
  await page.reload();
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await dialogue.isChecked(), false);
  assert.equal(await project.isChecked(), true);
  assert.equal(await foreground.isChecked(), true);
  for (const [key] of extra) {
    await page.locator('#' + key).click();
    await page.waitForSelector('fieldset:enabled');
    assert.equal(settings[key], true);
    assert.ok(settings.enabledAt[key] > 0);
  }
  await page.reload();
  await page.waitForSelector('fieldset:enabled');
  for (const [key] of extra) assert.equal(await page.locator('#' + key).isChecked(), true);
  assert.equal(settings.unrelated, 42);
  failed = true;
  await foreground.press('Space');
  await page.waitForSelector('#status[data-error]');
  assert.equal(await foreground.isChecked(), true);
  await project.press('Space');
  await page.waitForSelector('fieldset:enabled');
  assert.equal(await project.isChecked(), true);
  assert.equal(await project.isEnabled(), true);
  await page.reload();
  await page.waitForSelector('#status[data-error]');
  assert.equal(await dialogue.isEnabled(), false);
  assert.equal(await foreground.isEnabled(), false);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('OK', locale, colorScheme, width);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ||
    (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined) });
  try {
    for (const locale of ['zh-CN', 'en', 'ja']) {
      for (const scheme of ['light', 'dark']) await exercise(browser, locale, scheme, scheme === 'light' ? 480 : 320);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
