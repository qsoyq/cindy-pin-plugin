(async () => {
  const byId = id => document.getElementById(id);
  const fields = document.querySelector('fieldset');
  const status = byId('status');
  const regular = ['dialogue', 'project'];
  const switches = [...fields.querySelectorAll('input')];
  const { context } = await fetch('/app-context').then(r => r.json()).catch(() => ({}));
  const zh = (context?.uiLocale ?? context?.locale) === 'zh-CN';
  if (zh) {
    document.documentElement.lang = 'zh-CN';
    byId('heading').textContent = '自动置顶';
    byId('regular').textContent = '常规任务';
    byId('background').textContent = '后台任务';
    byId('advanced').textContent = '高级选项';
    byId('subtask-label').textContent = '主任务派发的子任务';
    byId('automation-label').textContent = '自动化创建的任务';
    byId('worker-label').textContent = 'Orca 协作 Worker 任务';
    byId('routine-label').textContent = '伙伴例行任务';
    byId('plugin-label').textContent = '插件创建的任务';
    byId('background-note').textContent = '仅置顶在本机执行的任务。自动化包含它派发的子任务。区分派发来源时，Cindy 可能返回任务和上级任务的首条输入（含跨电脑），插件只使用来源字段。';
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
      input.checked = regular.includes(input.id) ? settings[input.id] !== false : settings[input.id] === true;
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
      // Do not backfill tasks from the previous scan when a filter is relaxed.
      if (!regular.includes(target.id)) {
        const foreground = target.id === 'foregroundOnly';
        if (foreground ? !target.checked : target.checked) {
          settings.enabledAt ??= {};
          settings.enabledAt[foreground ? 'background' : target.id] = Date.now();
        }
      }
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
