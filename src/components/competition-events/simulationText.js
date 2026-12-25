export const numerals = '一二三四五六七八九十'.split('').concat('十一', '十二');

const beijing = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

export function fullTime(value) {
    const date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return '—';
    const part = Object.fromEntries(beijing.formatToParts(date).map(p => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}:${part.second}`;
}

// 注意事项 of a module whose organiser wrote none.
export const DEFAULT_NOTES = `（1）请一定在裁判宣布开始后再进行操作；
（2）注意赛场内设施设备的使用安全。注意阅读桌面上的《安全文明操作说明》，所有由于选手触碰电源和网络线路造成的损失责任由选手自负；
（3）开始任务后，系统会加载数据，请确保数据加载完之后再进行任务操作，避免出现数据缺失无法进行正常任务操作的问题；
（4）竞赛过程中，注意数据的实时保存，一定在规定时间内结束各项任务，不要在系统倒计时最后几秒时再提交关键数据，防止网络延迟和设备故障造成无法提交；
（5）竞赛过程中，如有问题，请及时举牌请裁判和技术人员协助解决。`;
