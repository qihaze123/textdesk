import { deviceStore, drafts, journal, recoverPracticeWrites } from './browser-history.js';
import { DeviceSync, handoffLabel, newHandoffs, syncLabel } from './device-sync.js';

const key = 'textdesk:device-link';
function readLink() {
  try {
    const link = JSON.parse(deviceStore.getItem(key));
    return link?.origin === location.origin && typeof link.token === 'string' ? link : null;
  } catch { return null; }
}
const device = new DeviceSync({ journal, readLink, writeLink(link) {
  if (link) {
    try { deviceStore.setItem(key, JSON.stringify(link), true); }
    catch { deviceStore.removeItem(key); throw new Error('浏览器无法保存关联，请先允许本机存储。'); }
  } else deviceStore.removeItem(key);
  polling();
} });
export const isPaired = () => Boolean(readLink());
export async function sendPractice(id) {
  await recoverPracticeWrites();
  const draft = drafts().find((item) => item.id === id);
  if (!draft) throw new Error('这局暂无待续进度，请先录入一个字。');
  return device.sendPractice(draft);
}
let pending, interval, lastStatus = '';
export async function synchronize(verifyLegacy = false) {
  const result = await device.sync({verifyLegacy});
  if (result) {
    lastStatus = syncLabel(result);
    window.dispatchEvent(new CustomEvent('textdesk-device-synced', {detail:result}));
  }
  return result;
}
function auto() {
  if (!readLink()) return;
  clearTimeout(pending);
  pending = setTimeout(() => synchronize().catch((error) => { lastStatus = error.message; }), 400);
}
function polling() {
  clearInterval(interval);
  if (readLink()) {
    interval = setInterval(() => { if (!document.hidden) auto(); }, 30_000);
    auto();
  }
}
journal.onAdd = auto;
window.addEventListener('online', auto);
document.addEventListener('visibilitychange', () => { if (!document.hidden) auto(); });
window.addEventListener('storage', (e) => { if (e.key === key) polling(); });
polling();

export function devicePanel(element, signal, refresh) {
  element.innerHTML = `<summary>设备同步</summary><p data-description></p>
    <p>配对后会合并个人战绩、奖项和错字本。配对码仅供自己的设备使用。</p>
    <div class="button-row"><button type="button" class="btn small ghost" data-pair>生成配对码</button>
    <button type="button" class="btn small ghost" data-sync>立即同步</button>
    <button type="button" class="btn small ghost" data-leave>解除此设备</button></div>
    <form class="device-join"><label>另一台设备的配对码 <input class="field" name="code" autocomplete="off" autocapitalize="characters" required maxlength="16" placeholder="ABCDE-12345"></label>
    <button class="btn small ghost" type="submit">关联并合并战绩</button></form>
    <p class="device-code" hidden><strong></strong><br>五分钟内在另一台设备输入，每个码可用一次。</p>
    <section data-handoff hidden><h3>跨设备续练</h3>
    <div class="button-row" data-outgoing hidden><label>本机待续单练 <select class="field" data-drafts></select></label>
    <button type="button" class="btn small ghost" data-send>发送选中单练</button></div>
    <button type="button" class="btn small ghost" data-load>刷新待接单练</button>
    <div data-incoming></div></section>
    <div data-confirm hidden><p>解除后本机保留已有战绩。最后一台设备解除时，会清除服务上的同步副本。</p>
    <button class="btn small ghost" type="button" data-cancel>保留关联</button> <button class="btn small ghost" type="button" data-revoke>确认解除</button></div>
    <p role="status" data-status></p>`;
  const find = (selector) => element.querySelector(selector);
  const note = (message) => { find('[data-status]').textContent = message; };
  let items = [], generation = 0, shownToken;
  function localDrafts() {
    const select = find('[data-drafts]'), selected = select.value;
    const local = drafts();
    select.replaceChildren(...local.map((d) => new Option(d.prompt.title + ' · ' + d.record.position + ' 字符', d.id)));
    if (local.some((d) => d.id === selected)) select.value = selected;
    find('[data-outgoing]').hidden = !local.length;
  }
  function renderItems() {
    const list = find('[data-incoming]');
    list.replaceChildren();
    if (!items.length) { list.textContent = '暂无待接单练。在另一台已关联设备暂停练习后，可以把进度发到这里。'; return; }
    const fresh = newHandoffs(items);
    const count = document.createElement('p');
    count.textContent = fresh.length ? '其他设备有 ' + fresh.length + ' 局新进度可接。' : '暂时没有其他设备发来的新进度。';
    list.append(count);
    for (const item of [...fresh, ...items.filter((item) => item.mine || item.localId)]) {
      const row = document.createElement('div');
      row.className = 'handoff-row';
      const title = document.createElement('span');
      title.textContent = handoffLabel(item) + (item.mine ? ' · 本机发送' : item.localId ? ' · 本机已接收' : '');
      row.append(title);
      const open = item.localId ? ['openRun','打开本机记录'] : ['receive','接着练'];
      for (const [action,label] of [open,['withdraw','移除副本']]) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'btn small ghost'; button.textContent = label;
        button.dataset[action] = action === 'openRun' ? item.localId : item.id;
        if (action === 'receive') button.dataset.version = item.version;
        row.append(button);
      }
      list.append(row);
    }
  }
  async function loadItems() {
    const current = ++generation;
    const next = await device.handoffs();
    if (signal.aborted || current !== generation) return;
    items = next; renderItems();
  }
  function showTransfers() {
    if (!element.open || !readLink()) return;
    localDrafts();
    const token = readLink().token;
    loadItems().catch((error) => {
      if (!signal.aborted && token === readLink()?.token) find('[data-incoming]').textContent = error.message;
    });
  }
  function paint() {
    const token = readLink()?.token, linked = Boolean(token);
    if (token !== shownToken) {
      generation++; items = []; find('[data-incoming]').replaceChildren(); shownToken = token;
      if (linked) showTransfers();
    }
    find('summary').textContent = linked ? '设备同步 · 已关联' : '设备同步 · 未关联';
    find('[data-description]').textContent = (linked ? '同步服务 ' : '将在此服务配对 ') + location.origin;
    find('form').hidden = linked;
    find('[data-sync]').hidden = find('[data-leave]').hidden = !linked;
    find('[data-handoff]').hidden = !linked;
    if (linked && element.open) localDrafts();
    if (!linked) find('.device-code').hidden = find('[data-confirm]').hidden = true;
  }
  let busy = false, expiry;
  async function work(fn) {
    if (busy) return;
    busy = true;
    for (const button of element.querySelectorAll('button')) button.disabled = true;
    note('正在连接同步服务…');
    try { await fn(); } catch (e) { note(e.message); }
    finally {
      busy = false;
      for (const button of element.querySelectorAll('button')) button.disabled = false;
      paint();
    }
  }
  element.onclick = (e) => {
    const clicked = e.target.closest('button');
    if (!clicked) return;
    const data = {...clicked.dataset};
    if ('pair' in data) work(async () => {
      const result = await device.pair(location.origin);
      find('.device-code strong').textContent = result.code;
      find('.device-code').hidden = false;
      clearTimeout(expiry);
      expiry = setTimeout(() => { find('.device-code').hidden = true; }, Math.max(0,result.until - Date.now()));
      note(syncLabel(await synchronize()));
    });
    if ('sync' in data) work(async () => note(syncLabel(await synchronize(true))));
    if ('load' in data) work(async () => { await loadItems(); note('已刷新待接单练。'); });
    if ('send' in data) work(async () => {
      const item = await sendPractice(find('[data-drafts]').value);
      await loadItems(); note('已发送《' + item.title + '》。另一台设备可点「接着练」或运行 textdesk pickup。');
    });
    if (data.receive) work(async () => {
      await recoverPracticeWrites();
      const result = await device.receivePractice(data.receive, data.version);
      if (!signal.aborted) location.assign('/practice?run=' + encodeURIComponent(result.id));
    });
    if (data.openRun) location.assign('/practice?run=' + encodeURIComponent(data.openRun));
    if (data.withdraw) {
      const item = items.find((entry) => entry.id === data.withdraw);
      if (!item) return;
      const button = e.target.closest('button');
      button.textContent = '确认移除服务副本'; delete button.dataset.withdraw;
      button.dataset.remove = item.id; button.dataset.version = item.version;
      const cancel = document.createElement('button');
      cancel.className = 'btn small ghost'; cancel.textContent = '保留'; cancel.dataset.keep = '';
      button.after(cancel);
    }
    if ('keep' in data) renderItems();
    if (data.remove) work(async () => {
      await device.withdrawPractice({id:data.remove,version:data.version}); await loadItems(); note('已移除服务副本，本机进度已保留。');
    });
    if ('leave' in data) find('[data-confirm]').hidden = false;
    if ('cancel' in data) find('[data-confirm]').hidden = true;
    if ('revoke' in data) work(async () => {
      await device.leave(); lastStatus = ''; note('此设备已解除，已有战绩保存在本机。');
    });
  };
  find('form').onsubmit = (e) => {
    e.preventDefault();
    work(async () => {
      await device.enroll(location.origin, find('input').value.trim());
      find('input').value = '';
      note(syncLabel(await synchronize()));
    });
  };
  window.addEventListener('textdesk-device-synced', (e) => {
    if (e.detail.received) refresh().catch(() => note('已取回战绩，重新打开本页可查看。'));
    if (!busy && (e.detail.received || e.detail.uploaded)) note(lastStatus);
  }, {signal});
  window.addEventListener('storage', (e) => { if (e.key === key) paint(); }, {signal});
  element.addEventListener('toggle', showTransfers, {signal});
  window.addEventListener('textdesk-history-changed', () => { if (element.open && readLink()) localDrafts(); }, {signal});
  signal.addEventListener('abort', () => clearTimeout(expiry), {once:true});
  paint(); note(lastStatus);
  if (readLink()) auto();
}
