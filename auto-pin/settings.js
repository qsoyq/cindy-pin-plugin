(async () => {
  const byId = id => document.getElementById(id);
  const fields = document.querySelector('fieldset');
  const status = byId('status');
  const switches = [...fields.querySelectorAll('input')];
  const { context } = await fetch('/app-context').then(r => r.json()).catch(() => ({}));
  const zh = (context?.uiLocale ?? context?.locale) === 'zh-CN';
  if (zh) {
    document.documentElement.lang = 'zh-CN';
    byId('heading').textContent = '首次发送消息时自动置顶';
    byId('dialogue-label').textContent = '新对话';
    byId('project-label').textContent = '新项目任务';
    byId('foreground-label').textContent = '仅置顶本机前台会话';
    byId('foreground-note').textContent = '开启后会跳过后台任务，也可能漏掉远程发起的对话。前台状态无法确认消息是谁发的。';
    byId('note').textContent = '已有对话保持原样。手动取消置顶后，继续聊天不会再次置顶。';
  }

  async function load() {
    const response = await fetch('/kv');
    if (!response.ok) throw new Error('settings');
    return response.json();
  }

  try {
    const settings = await load();
    for (const input of switches) {
      input.checked = input.id === 'foregroundOnly' ? settings.foregroundOnly === true : settings[input.id] !== false;
    }
    fields.disabled = false;
  } catch {
    status.dataset.error = '';
    status.textContent = zh ? '读取失败，请重新打开设置。' : 'Could not load preferences. Reopen settings to retry.';
    return;
  }

  fields.addEventListener('change', async ({ target }) => {
    fields.disabled = true;
    status.textContent = '';
    try {
      const settings = await load();
      settings[target.id] = target.checked;
      const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(settings) });
      if (!response.ok) throw new Error('settings');
      delete status.dataset.error;
      status.textContent = zh ? '已保存' : 'Saved';
    } catch {
      target.checked = !target.checked;
      status.dataset.error = '';
      status.textContent = zh ? '保存失败，请重试。' : 'Could not save. Try again.';
    } finally {
      fields.disabled = false;
      target.focus();
    }
  });
})();
