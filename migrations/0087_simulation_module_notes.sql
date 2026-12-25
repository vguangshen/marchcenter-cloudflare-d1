-- 注意事项 of a module, beside its 竞赛要求 in `instructions`. Empty shows the general notes.
ALTER TABLE simulation_modules ADD COLUMN notes TEXT NOT NULL DEFAULT '';

-- The arena used to choose these two by name: races published before keep them.
UPDATE simulation_modules SET notes = '（1）请一定在裁判宣布开始后再进行操作；
（2）注意赛场内设施设备的使用安全。注意阅读桌面上的《安全文明操作说明》，所有由于选手触碰电源和网络线路造成的损失责任由选手自负；
（3）竞赛过程中，注意数据的实时保存，一定在规定时间内结束各项任务，不要在系统倒计时最后几秒时再提交关键数据，防止网络延迟和设备故障造成无法提交；
（4）操作过程中如有问题，请及时举牌请裁判和技术人员协助解决。'
WHERE notes = '' AND (instr(title, '纳税事务处理') OR competition_id IN (SELECT id FROM competitions WHERE instr(title, '纳税事务处理')));
UPDATE simulation_modules SET notes = '（1）请一定在裁判宣布开始后再进行操作；
（2）注意赛场内设施设备的使用安全。注意阅读桌面上的《安全文明操作说明》，所有由于选手触碰电源和网络线路造成的损失责任由选手自负；
（3）竞赛过程中，注意数据的实时保存，一定在规定时间内结束各项任务，不要在系统倒计时最后几秒时再提交关键数据，防止网络延迟和设备故障造成无法提交；
（4）文档上传时如有问题，请及时举牌请裁判和技术人员协助解决。'
WHERE notes = '' AND (instr(title, '财务数据分析') OR competition_id IN (SELECT id FROM competitions WHERE instr(title, '财务数据分析')));
