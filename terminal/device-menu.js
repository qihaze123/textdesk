import { handoffLabel, newHandoffs, syncLabel } from '../public/device-sync.js';
import { receiptId } from '../public/history.js';
import { serverOrigin } from './room-client.js';

export function chooseDraft(journal, value) {
  const drafts = journal.drafts();
  const draft = value === undefined ? drafts[0] : drafts.find((d) => d.id === receiptId(value));
  if (!draft) throw new Error(value ? '此设备没有这份待续单练。' : '本机暂无待续单练，请先练习并录入一个字。');
  return draft;
}
export const sentLabel = (item) => '已发送《' + item.title + '》。在另一台设备运行 textdesk pickup，或打开「我的战绩 → 设备同步」接着练。';

export function practiceTransfers({device, journal, menu, perform, tell, resume}) {
  const receive = async (id, version) => resume((await device.receivePractice(id, version)).id);
  const send = (id, back) => perform(async () => {
    const item = await device.sendPractice(chooseDraft(journal,id)); back(); tell(sentLabel(item));
  });
  async function show(cancel, pickup) {
    const items = await device.handoffs();
    const fresh = newHandoffs(items);
    const shown = pickup ? fresh : [...fresh, ...items.filter((item) => item.mine || item.localId)];
    if (pickup && shown.length === 1) return receive(shown[0].id, shown[0].version);
    const again = () => open(cancel, pickup);
    const options = [];
    if (!pickup) {
      const local = journal.drafts();
      if (local.length) options.push(['发送本机单练', () => menu('选择要发送的单练',
        local.map((d) => [d.prompt.title + ' · ' + d.record.position + ' 字符', () => send(d.id, cancel)]), again)]);
    }
    function manage(item) {
      const label = handoffLabel(item);
      const remove = () => perform(async () => {
        await device.withdrawPractice(item);
        await show(cancel,false);
        tell('已移除服务副本。');
      });
      menu(label, [
        item.localId ? ['打开本机记录', () => resume(item.localId)] : ['接着练', () => perform(() => receive(item.id, item.version))],
        ['移除服务副本', () => menu('移除服务上的这份进度？两端本机仍保留', [['保留', again], ['确认移除', remove]], again)]
      ], again);
    }
    for (const item of shown) {
      options.push([handoffLabel(item) + (item.mine ? ' · 本机发送' : item.localId ? ' · 本机已接收' : ''),
        pickup ? () => perform(() => receive(item.id, item.version)) : () => manage(item)]);
    }
    options.push(['刷新列表', again], ['返回', cancel]);
    menu((pickup ? '其他设备发来的单练' : '跨设备续练') + ' · ' + shown.length + ' 局', options, cancel);
    if (pickup && !shown.length) tell(items.some((item) => !item.mine && item.localId) ? '发来的进度都已接收。已接的练习可从待续单练或我的战绩打开。' :
      '暂无待接单练。在另一台设备暂停练习后，选择「发到我的设备」。');
  }
  const open = (cancel, pickup = false, id) => perform(() => id ? receive(id) : show(cancel, pickup));
  return {open, send};
}

export function deviceMenu({ device, menu, field, details, tell, perform, preferred, open, transfers }) {
  return function devices(cancel) {
    const link = device.readLink();
    const back = () => devices(cancel);
    const pair = () => perform(async () => {
      const result = await device.pair(link?.origin ?? await open());
      details('配对码 ' + result.code, () => [result.origin, '五分钟内在自己的另一台设备输入此码。',
        '网页入口：我的战绩 → 设备同步', '终端入口：我的战绩 → 设备同步 → 输入配对码',
        '也可运行 textdesk link ' + result.code + ' --server ' + result.origin], back);
      tell(syncLabel(await device.sync()));
    });
    const options = [['生成配对码', pair]];
    if (link) options.push(['立即同步', () => perform(async () => { const result = await device.sync({verifyLegacy:true}); back(); tell(syncLabel(result)); })],
      ['跨设备续练', () => transfers.open(back)],
      ['解除此设备', () => menu('最后一台解除时清除服务副本，本机保留战绩', [
        ['保留关联', back], ['确认解除', () => perform(async () => { await device.leave(); back(); tell('已解除此设备。'); })]
      ], back)]);
    else options.push(['输入配对码', () => field('配对码所属服务', preferred(), 320, '填写生成配对码时显示的 IP 或域名。', (address) => {
      let origin;
      try { origin = serverOrigin(address); } catch (e) { return tell(e.message); }
      field('配对码', '', 16, '将合并两端的个人战绩和错字本。', (value) => perform(async () => {
        await device.enroll(origin,value);
        back(); tell(syncLabel(await device.sync()));
      }), back);
    }, back)]);
    options.push(['返回', cancel]);
    menu('设备同步 · ' + (link?.origin ?? '未关联'), options, cancel);
  };
}
