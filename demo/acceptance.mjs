import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { at, brief, calibration, delivery, enroll, gateway, ref, registry, signedReading } from './sample.mjs';
import { hash } from '../lib/shape.mjs';

const command = fileURLToPath(new URL('../bin/desk.mjs', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'watershed-acceptance-'));
try {
  const database = join(work, 'demo.sqlite');
  const call = (args, input, code = 0) => {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', command, database, ...args],
      { encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input) });
    assert.equal(result.status, code, result.stderr);
    return JSON.parse(code === 0 ? result.stdout : result.stderr);
  };
  const put = (request, actor, sec, input) => call(['submit', actor, at(sec), request, '-'], input).result;
  const read = (view, args, sec) => call(['query', 'auditor', at(sec), '-'], { view, args });
  call(['init', 'registrar', at(0), 'init', '-'], registry());
  const cabinet = gateway(put, 'north-desk', 'pool', 1);
  const spare = gateway(put, 'east-desk', 'pool', 2);
  const inst = enroll(put, 'oxygen-1', 'meter', 3);
  const other = enroll(put, 'oxygen-2', 'meter-alt', 9, { channel: 'temperature' });
  put('calibration', 'inspector', 12, calibration(inst, { starts: at(12), reference: hash('合成校准' + inst.installation) }));
  put('calibration-alt', 'inspector', 13, calibration(other, { starts: at(13),
    reference: hash('合成校准' + other.installation + '-alt') }));
  assert.equal(read('installation-proof', { installation: inst.installation }, 13).verified, true);
  const ahead = signedReading(inst, cabinet, 2, 15);
  const later = put('second-first', 'receiver', 16, delivery('second-first', cabinet, 16, [ahead]));
  assert.equal(later.advanced[0].head, 0);
  const first = signedReading(inst, cabinet, 1, 14);
  const received = put('earlier-second', 'receiver', 17, delivery('earlier-second', cabinet, 17, [first]));
  assert.equal(received.advanced[0].head, 2);
  assert.ok(received.advanced[0].consumed.every((row) => row.quality === 'eligible'));
  const proposal = put('morning', 'publisher', 24, brief({ readings: [ref(inst, 1), ref(inst, 2)] }));
  put('approval', 'inspector', 25, { kind: 'review-bulletin', bulletin: proposal.bulletin,
    seal: proposal.seal, decision: 'approved', note: '已核查读数及签名归属' });
  put('posted', 'publisher', 26, { kind: 'publish-bulletin', bulletin: proposal.bulletin });
  const packet = read('packet', { bulletin: proposal.bulletin }, 26);
  put('received', 'receiver', 27, { kind: 'acknowledge-bulletin', bulletin: proposal.bulletin,
    seal: proposal.seal, consumer: 'teaching-board', note: '记录实际使用' });
  const checkpoint = call(['audit', 'auditor']);
  // 证据争议：同一安装、同一序号补来另一份双签名均有效的不同材料，同批还夹着其他仪器的正常观测。
  const alternative = signedReading(inst, cabinet, 1, 14, 6420);
  const normalOther = signedReading(other, spare, 1, 15);
  const disputed = put('disputed-delivery', 'receiver', 29,
    delivery('disputed-delivery', cabinet, 29, [alternative]));
  const normalBatch = put('normal-delivery', 'receiver', 29,
    delivery('normal-delivery', spare, 29, [normalOther]));
  assert.deepEqual(disputed.disputes, [inst.installation + ':1']);
  assert.equal(normalBatch.saved.length, 1);
  const disputeId = inst.installation + ':1';
  // 一模一样的重试仍按原回证，不重复办理也不虚增证据。
  const resent = put('dispute-resend', 'receiver', 30, delivery('dispute-resend', cabinet, 30, [alternative]));
  assert.equal(resent.disputeDetails[0].opened, false);
  assert.equal(read('disputes', { site: 'pool', status: 'open' }, 30).items[0].candidates.length, 2);
  // 未决期间两份都不能作为新批准依据，已实际使用原通报的一方收到待查提醒。
  assert.throws(() => put('blocked-draft', 'publisher', 31,
    brief({ readings: [ref(inst, 1)], note: '争议未决不能采用' })), /bulletin_evidence/);
  assert.equal(read('verify-receipt', { packet, consumer: 'teaching-board' }, 31).followupRequired, true);
  // 独立复核人依据现场证明认定另一份，发布员据此正式重办通报。
  put('dispute-ruling', 'inspector', 32, { kind: 'decide-dispute', dispute: disputeId,
    decision: 'second', note: '现场核验确认补送读数' });
  const corrected = put('corrected-bulletin', 'publisher', 33,
    brief({ readings: [ref(inst, 1)], predecessor: proposal.bulletin, note: '按争议裁定正式重办' }));
  put('corrected-approval', 'inspector', 34, { kind: 'review-bulletin', bulletin: corrected.bulletin,
    seal: corrected.seal, decision: 'approved', note: '复核更正后的证据引用' });
  put('corrected-posted', 'publisher', 35, { kind: 'publish-bulletin', bulletin: corrected.bulletin });
  const historicalPacket = read('verify', { packet }, 35);
  assert.equal(historicalPacket.authentic, true);
  assert.equal(historicalPacket.status, 'superseded');
  assert.notEqual(historicalPacket.sources[0].digest, packet.scope.items[0].digest);
  // 只用到其他观测的通报不受争议影响，照常办理。
  const clean = put('clean-bulletin', 'publisher', 36, brief({ readings: [ref(other, 1)], note: '不涉及争议序号' }));
  put('clean-approval', 'inspector', 37, { kind: 'review-bulletin', bulletin: clean.bulletin,
    seal: clean.seal, decision: 'approved', note: '独立复核无关观测' });
  put('clean-posted', 'publisher', 38, { kind: 'publish-bulletin', bulletin: clean.bulletin });
  assert.equal(read('bulletin', { bulletin: clean.bulletin }, 38).status, 'published');
  // 采集柜撤回仍是独立的资格事件，不改变争议更正结论。
  const stopping = put('recalled', 'registrar', 39, { kind: 'withdraw-gateway', gateway: spare.gateway, reason: '停用备用柜资格' });
  assert.deepEqual(stopping.affected, [clean.bulletin]);
  const historical = read('verify-receipt', { packet, consumer: 'teaching-board' }, 40);
  assert.equal(historical.authentic, true);
  assert.equal(historical.followupRequired, true);
  const old = call(['as-of', 'auditor', String(checkpoint.sequence), at(27), '-'], { view: 'verify', args: { packet } });
  assert.equal(old.answer.current, true);
  assert.equal(call(['verify-state', 'auditor']).status, 'consistent');
  const complete = call(['audit', 'auditor']);
  assert.equal(complete.status, 'verified');
  console.log(JSON.stringify({ assembled: received.advanced[0].head, qualified: proposal.count,
    disputes: disputed.disputes.length, correction: corrected.bulletin,
    restricted: stopping.affected.length, followup: historical.followupRequired,
    historical: historical.authentic, events: complete.sequence }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
