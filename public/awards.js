import { secondsLabel } from './session-labels.js';

const placements = ['闪电手', '追风手', '火花手', '稳场王', '慢热选手', '磨字大师', '耐力王', '终点守门员'];

const comments = {
  empty: ['计时器上了一整场班，正文还在等你打卡。', '开场和散场用的是同一张截图。', '光标在起点站了全程，堪称模范岗哨。',
    '键盘整场保持出厂状态，连热身照都能当完赛照。', '光标蹭亮了第一格，第二格还崭新。', '这一局的行李很好收，起点的东西一点没动。', '题目等到散场，连个错别字都没等来。', '第一颗按键举了半天手，主持人已经收麦了。'],
  almost: ['就差最后一点，终点线都准备把你拉过去了。', '前面都打完了，偏偏最后几字把门锁上了。', '正文已经在收拾东西，就等你补最后一笔。',
    '末班车的门已经关了，你的最后几个字还在掏车票。', '稿子都送去装订了，结尾还压在键盘底下。', '倒数几字排在门外，上一句都替它们把座占好了。', '终点的合影冲印好了，偏偏少了最后几笔。', '前面铺了整条红毯，最后一步赶上人家收摊。'],
  timeout: ['计时器已经下班，你的正文还在加班。', '倒计时跑完全程，正文只好原地等下一班。', '这局最大的对手是钟，它比你先到终点。',
    '时间交卷了，你这份还夹着一张草稿纸。', '光标走到半路，计时器已经在群里发散场合照。', '键盘还想讲两句，铃声把麦克风收走了。', '这篇稿子赶上了夜班，没赶上截稿。', '刚找到节奏，闹钟已经来关灯。'],
  skipped: ['这一棒走了旁门，接力棒自己去找下一位了。', '句号没等到你，接力顺序先翻了页。', '这段正文排着队，最后被叫到了下一个号码。',
    '这一段收到了临时调度，下一棒先出发了。', '排练单上这一场画了个圈，台词留给了下次。', '本来该在这里落笔，接棒顺序已经往下走了。', '这一页夹了个书签，下一位接手时还看得见。', '交接单少了一段签字，剩下的进度已经留档。'],
  stopped: ['收工铃响了，正文决定把悬念留到下一局。', '这一页留了半截，像一封忘记发出的邮件。', '进度保存得很完整，正文完成得挺随意。',
    '句子的后半段暂时休假，前半段已经来领工资。', '书签卡得很准，下次见面还能认出这一页。', '稿子提前收进了抽屉，末尾还留着一截空白。', '台灯先关了，写到哪里都替你记着。', '这页停在半道，光标倒是稳稳地停进了车位。'],
  detour: ['别人敲键盘，你在给键盘挠痒。', '选词在附近转了好几圈，终于找到了正门。', '差错栏比进度条忙，还差一点就要申请加班。',
    '候选框今天生意红火，绕了好几桌才找到正主。', '退格键申请了一次调休，理由相当充分。', '这趟走了几条错路，正确的字最后还是接到了。', '稿子交上来了，校对笔的墨也少了一截。', '字典翻得挺勤，下一局给错字少发几张入场券。'],
  slow: ['这局跟时间谈判谈得很久，最后总算签了字。', '打得很慢，但终点线看在坚持的份上没下班。', '键盘的散热非常成功，全程没感到它在忙。',
    '每个字都享受了贵宾待遇，连句号也是慢慢送到门口。', '蜗牛在旁边看完了整场，临走还给你盖了个章。', '稿子终于出炉，等在一旁的茶已经能直接喝了。', '这一程走得从容，光标差点办了沿途的月票。', '手指把慢动作演完整了，最后一笔总算赶到。'],
  clean: ['差错栏今天没活干，只好提前下班。', '字字都对，校对员怀疑自己来错了会场。', '候选词排好队，一个也没跑错窗口。',
    '校对笔躺了一局，笔帽到现在都没拔。', '每个字第一次敲门就进对了房间。', '从头看到尾，橡皮连包装纸都没拆。', '这一页交上去，改错用的红笔只画得出一个勾。', '看完最后一行，差错栏还是一张白纸。'],
  fast: ['计时器刚打完招呼，你已经提交了。', '键盘还在热身，正文已经散会。', '其他人正在选词，你已经在结算页坐下了。',
    '第一张完稿放上桌时，后排的回车键还没坐稳。', '终点刚挂好横幅，第一份稿子已经送到了。', '键盘上的余温还在，冠军的签收单已经写好了。', '计时员低头抄个数字，抬头就得给你颁奖。', '第一名交稿的声音，比提醒交稿的铃还干脆。'],
  relayFast: ['接力棒刚递到手上，下一位就得把手伸出来了。', '计时员把两张分段单加了一遍，又给你的名字画了个圈。', '别人想趁你接棒喝口茶，杯盖还没拧开就轮到了。',
    '两棒的秒数一合计，最快的这把椅子归你。', '交接区最忙的是接你下一棒的人。', '你的两段录完，记分员给头名那一栏换上了你的名字。', '接棒时响了两声，记分板上亮了个一。', '今天的接力速度榜，让你的两棒占了头条。'],
  done: ['光标总算到终点，键盘可以先喝口水了。', '正文从头到尾走了一趟，句号负责签收。', '这一单已经结清，手指可以下班了。',
    '最后一个字落座，全篇总算到齐。', '收稿箱响了一声，这一页已经躺平等装订。', '一路写到收尾，连最挑剔的句号都点了头。', '屏幕这头松了口气，稿子那头已经签收。', '回车键下了班，留下整整齐齐的一篇正文。'],
  waiting: ['接力棒还在前一桌，你的键盘已经准备好了。', '你等的是发车信号，先等到的却是散场铃。', '这班车没开到你的站，站牌上的名字还在。', '台词已经背熟，你的出场铃却没响。', '座位有人，接力棒仍在路上。', '交接册翻到上一页就收工了，你这一栏还在等棒。', '手指都摆好了，这一棒终究没传过来。', '提词器亮到前一位就熄了，你的戏份留给下一场。']
};

const timeoutNames = ['超时社死奖', '闹钟追债奖', '截稿线失守奖', '拖堂课代表奖', '钟声绝杀奖', '末班车目送奖', '红灯滞留奖', '倒计时苦主奖'];
const unfinishedNames = ['未完待续奖', '半场书签奖', '下集预告奖', '半卷存根奖', '中场留白奖', '悬念编剧奖', '下回分解奖', '提前打烊奖'];
const waitingNames = ['候场望远镜奖', '接棒瞭望员', '待发站台奖', '最佳候场席', '接力守候奖', '未响的发令枪', '下一棒预约奖', '后台就位奖'];
const startNames = ['起点钉子户奖', '键盘盆栽奖', '光标站岗奖'];
const nearNames = ['门缝卡壳奖', '终点打烊奖', '临门掉链奖'];
const skipNames = ['接棒绕行奖', '剧本跳页奖', '临时改道奖'];

function pick(options, random, used) {
  const remaining = used ? options.filter((text) => !used.has(text)) : options;
  const choices = remaining.length ? remaining : options;
  const selected = choices[Math.floor(random() * choices.length)] ?? choices[0];
  used?.add(selected);
  return selected;
}

function progressOf(row) {
  return (row.progress ?? row.count) / Math.max(1, row.total);
}

function manyErrors(row) {
  return row.errors >= Math.max(3, Math.ceil(row.total * .025));
}

export function selectComment(row, random = Math.random, used) {
  const fraction = progressOf(row);
  let category;
  if (!row.full) {
    category = row.waitingTurn ? 'waiting' : row.status === 'skipped' ? 'skipped' : fraction === 0 ? 'empty' :
      fraction >= .85 ? 'almost' : row.status === 'timeout' ? 'timeout' : 'stopped';
  } else {
    category = manyErrors(row) ? 'detour' : row.slow || (row.ms >= 90000 && row.value < 38) ? 'slow' :
      row.place === 1 ? (row.turns ? 'relayFast' : 'fast') : row.errors === 0 ? 'clean' : 'done';
  }
  return pick(comments[category], random, used);
}

function unfinishedAward(row, random, used) {
  if (row.waitingTurn) return ['waiting', pick(waitingNames,random,used),
    row.turns.some((turn) => turn.status === 'done') ? '已完成轮到的棒次，本局在下一次交接前结束。' : '本局结束前，接力棒还没有传到这个座位。'];
  const timeout = row.status === 'timeout', skipped = row.status === 'skipped';
  const total = row.total, count = row.progress ?? row.count ?? 0;
  const names = timeout ? timeoutNames : unfinishedNames;
  const preferred = skipped ? skipNames : !timeout ? [] : count === 0 ? startNames : progressOf(row) >= .85 ? nearNames : [];
  const label = pick(preferred.some((name) => !used.has(name)) ? preferred : names, random, used);
  const why = row.status === 'removed' ? '移出时保留已确认进度' :
    skipped ? '分配的段落中有被跳过的棒次' : timeout ? '到时收稿' : '会话提前结束';
  return [timeout ? 'timeout' : 'unfinished', label, why + '，已录入 ' + count + ' / ' + total + ' 字。'];
}

export function decorateRanking(ranking, round, random = Math.random) {
  const full = ranking.filter((row) => row.full);
  const relay = round.mode === 'relay';
  const duration = round.endAt - round.startAt;
  const assigned = relay ? ranking.reduce((sum, row) => sum + row.total, 0) : 0;
  const turtles = new Set();
  if (full.length > 1) {
    if (relay) {
      const rates = full.map((row) => Number(row.value.toFixed(1)));
      const lowest = Math.min(...rates);
      if (rates.some((rate) => rate > lowest)) {
        full.forEach((row, index) => { if (rates[index] === lowest) turtles.add(row); });
      }
    } else turtles.add([...full].sort((a, b) => b.finishedAt - a.finishedAt || b.order - a.order)[0]);
  }
  const award = (kind, label, row, reason) => ({ kind, label, id: row.id, name: row.name, reason });
  const awards = [];
  const usedNames = new Set(), usedComments = new Set();

  for (const row of ranking) {
    const timedOut = round.finishReason === 'timeout' && (!row.turns || row.turns.some((turn) => turn.status === 'unfinished'));
    row.status = row.full ? 'completed' : round.removed?.[row.id] ? 'removed' : timedOut ? 'timeout' :
      row.turns?.some((turn) => turn.status === 'skipped') ? 'skipped' : 'stopped';
    if (!row.full && row.turns?.some((turn) => turn.status === 'unfinished' && turn.ms === null) &&
        row.turns.every((turn) => turn.status === 'done' || turn.status === 'unfinished' && turn.ms === null)) row.waitingTurn = true;
    const main = row.full
      ? ['place-' + row.place, placements[row.place - 1], '正式成绩第 ' + row.place + ' 名。']
      : unfinishedAward(row, random, usedNames);
    row.mainAward = award(main[0], main[1], row, main[2]);
    const share = assigned > 0 ? duration * row.total / assigned : 0;
    const snail = row.full && (relay ? share > 0 && row.ms >= .85 * share
      : row.finishedAt >= round.startAt + .85 * duration);
    row.comment = selectComment({ ...row, slow: snail || turtles.has(row) }, random, usedComments);
    if (turtles.has(row)) awards.push(award('turtle', '乌龟奖', row, relay
      ? '本人两棒 ' + row.value.toFixed(1) + ' 字/分，在完赛成员中' + (turtles.size > 1 ? '并列最低。' : '最低。')
      : '今晚走得最慢，也走到了终点。'));
    if (snail) awards.push(award('snail', '蜗牛奖', row, relay
      ? '本人两棒用时 ' + secondsLabel(row.ms) + ' 秒，达到个人参考时限（' + secondsLabel(share) + ' 秒）的 85%。'
      : '用掉了至少 85% 的整局时限才完成。'));
    if (row.full && row.errors === 0) awards.push(award('clean', '零失误', row, '完整提交，差错为零。'));
    if (manyErrors(row)) awards.push(award('detour', '键盘绕路奖', row, '本局累计 ' + row.errors + ' 次差错。'));
    if (row.status === 'timeout' && !row.waitingTurn && progressOf(row) === 0) awards.push(award('camp', '原地搭帐篷奖', row, '计时结束时还没有录入正确的字。'));
    if (row.status === 'timeout' && !row.waitingTurn && progressOf(row) >= .85) awards.push(award('almost', '差一口气奖', row, '录入已过 85%，差一点就到终点。'));
  }

  if (round.mode === 'relay' && full.length) {
    const diff = (row) => Math.abs(row.turns[0].value - row.turns[1].value);
    const steady = [...full].sort((a, b) => diff(a) - diff(b) || a.place - b.place)[0];
    awards.push(award('steady', '稳稳接棒', steady, '两段都完成，速度仅相差 ' + diff(steady).toFixed(1) + ' 字/分。'));
  }
  return awards;
}
