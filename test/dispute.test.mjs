import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, ref, signedReading } from '../demo/sample.mjs';
import { hash } from '../lib/shape.mjs';
import { setup } from './support.mjs';

const disputeKey = (meter, position) => meter.installation + ':' + position;

function publishedReport(f, meter, sec, request = 'report', readings = [ref(meter, 1)]) {
  const item = f.draft(request, sec, readings);
  f.approve(item, sec + 1);
  f.publish(item, sec + 2);
  return item;
}

test('a different signed material for the same position is formally accepted as an evidence dispute without blocking normal records', (t) => {
  const f = setup(t);
  const cabinet = f.connect();
  const otherCabinet = f.connect('cab-b', 'pool', 2);
  const meter = f.bind('meter-1', 'meter', 3);
  const other = f.bind('meter-2', 'meter-b', 9);
  f.calibrate(meter, 16, { starts: at(16), ends: at(400), reference: hash('cal-a') });
  f.calibrate(other, 17, { starts: at(17), ends: at(400), reference: hash('cal-b') });
  f.receive('first', cabinet, 20, [signedReading(meter, cabinet, 1, 18)]);
  const challenge = signedReading(meter, cabinet, 1, 18, 6420);
  // 同批补送里夹着另一台仪器的正常观测，仍照常接收
  const normal = f.receive('normal', otherCabinet, 21, [signedReading(other, otherCabinet, 1, 19)]);
  assert.equal(normal.saved.length, 1);
  const result = f.receive('supplement', cabinet, 22, [challenge]);
  assert.deepEqual(result.saved, []);
  assert.deepEqual(result.disputes, [disputeKey(meter, 1)]);
  const dispute = f.read('disputes', { site: 'pool' }, 22).items[0];
  assert.equal(dispute.status, 'open');
  assert.equal(dispute.first.batch, 'first');
  assert.equal(dispute.second.batch, 'supplement');
  assert.equal(dispute.candidates.length, 2);
  // 序号表仍只有一条记录，没有虚增
  const rows = f.read('readings', { installation: meter.installation }, 22).items;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].disposition, 'evidence-dispute');
  assert.equal(f.db.verify('auditor').status, 'consistent');
});

test('identical retries keep the original receipt and never open a dispute', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  const reading = signedReading(meter, cabinet, 1, 12);
  f.receive('first', cabinet, 13, [reading]);
  const repeat = f.receive('again', cabinet, 15, [reading]);
  assert.equal(repeat.duplicates, 1);
  assert.deepEqual(repeat.disputes, []);
  assert.equal(f.read('disputes', { site: 'pool' }, 15).items.length, 0);
  assert.equal(f.read('readings', { installation: meter.installation }, 15).items[0].batch, 'first');
});

test('a repeated submission of the same dispute candidate by another receiver does not duplicate evidence', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 13, [signedReading(meter, cabinet, 1, 12)]);
  const challenge = signedReading(meter, cabinet, 1, 12, 6420);
  f.receive('supplement', cabinet, 15, [challenge]);
  const again = f.receive('re-sent', cabinet, 16, [challenge]);
  assert.equal(again.disputeDetails[0].opened, false);
  assert.deepEqual(again.disputes, []);
  const dispute = f.read('disputes', { site: 'pool' }, 16).items[0];
  assert.equal(dispute.candidates.length, 2);
  // 交送核验仍能对到该争议候选，且不重复计数
  const proof = f.read('batch-proof', { batch: 're-sent' }, 16);
  assert.equal(proof.outcomes[0].dispute, disputeKey(meter, 1));
});

test('materials failing original source verification cannot enter a dispute', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 13, [signedReading(meter, cabinet, 1, 12)]);
  const wrongSite = signedReading(meter, cabinet, 1, 12, 6420, { site: 'inlet' });
  assert.throws(() => f.receive('bad-site', cabinet, 14, [wrongSite]), { code: 'observation_binding' });
  const forged = signedReading(meter, cabinet, 1, 12, 6421);
  forged.signature = signedReading(meter, cabinet, 2, 12).signature;
  assert.throws(() => f.receive('forged', cabinet, 14, [forged]), { code: 'signature' });
  assert.equal(f.read('disputes', { site: 'pool' }, 14).items.length, 0);
});

test('while a dispute is open neither material can ground a new approval and existing users are flagged', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 20, [signedReading(meter, cabinet, 1, 14)]);
  const item = publishedReport(f, meter, 24, 'report');
  const packet = f.read('packet', { bulletin: item.bulletin }, 26);
  f.ack(item, 'ack-1', 27, 'classroom');
  f.receive('supplement', cabinet, 28, [signedReading(meter, cabinet, 1, 14, 6420)]);
  assert.throws(() => f.draft('new-report', 29, [ref(meter, 1)]), { code: 'bulletin_evidence' });
  const bulletin = f.read('bulletin', { bulletin: item.bulletin }, 29);
  assert.equal(bulletin.status, 'restricted');
  assert.equal(bulletin.invalidated.kind, 'dispute');
  const receipt = f.read('verify-receipt', { packet, consumer: 'classroom' }, 29);
  assert.equal(receipt.followupRequired, true);
  assert.equal(receipt.authentic, true);
  assert.equal(f.read('receipts', { bulletin: item.bulletin }, 29).items[0].followupRequired, true);
});

test('an independent reviewer ruling for the first material restores the original bulletin', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 20, [signedReading(meter, cabinet, 1, 14)]);
  const item = publishedReport(f, meter, 24, 'report');
  const packet = f.read('packet', { bulletin: item.bulletin }, 26);
  f.receive('supplement', cabinet, 28, [signedReading(meter, cabinet, 1, 14, 6420)]);
  const key = disputeKey(meter, 1);
  assert.throws(() => f.put('self', 'receiver', 29,
    { kind: 'decide-dispute', dispute: key, decision: 'first', note: '受理人不能自裁' }), { code: 'role_scope' });
  f.put('ruling', 'inspector', 29, { kind: 'decide-dispute', dispute: key, decision: 'first', note: '现场确认原始材料' });
  const bulletin = f.read('bulletin', { bulletin: item.bulletin }, 29);
  assert.equal(bulletin.status, 'published');
  assert.equal(bulletin.invalidated, null);
  assert.equal(f.read('verify', { packet }, 29).current, true);
  const row = f.read('readings', { installation: meter.installation }, 29).items[0];
  assert.equal(row.dispute, undefined);
  assert.equal(row.disposition, 'eligible');
  assert.equal(f.db.verify('auditor').status, 'consistent');
});

test('when the other material wins the publisher formally reissues the bulletin while the original remains traceable', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 20, [signedReading(meter, cabinet, 1, 14)]);
  const item = publishedReport(f, meter, 24, 'report');
  const packet = f.read('packet', { bulletin: item.bulletin }, 26);
  const originalDigest = packet.scope.items[0].digest;
  f.ack(item, 'ack-1', 27, 'classroom');
  f.receive('supplement', cabinet, 28, [signedReading(meter, cabinet, 1, 14, 6420)]);
  const key = disputeKey(meter, 1);
  f.put('ruling', 'inspector', 29, { kind: 'decide-dispute', dispute: key, decision: 'second', note: '现场支持另一份' });
  const frame = f.read('readings', { installation: meter.installation }, 29).items[0];
  assert.equal(frame.batch, 'supplement');
  assert.equal(frame.value, 6420);
  assert.equal(frame.disposition, 'eligible');
  // 正式重办：同窗口、指向原版
  const correction = f.draft('correction', 30, [ref(meter, 1)], { predecessor: item.bulletin });
  f.approve(correction, 31);
  f.publish(correction, 32);
  const newPacket = f.read('packet', { bulletin: correction.bulletin }, 32);
  assert.notEqual(newPacket.seal, packet.seal);
  assert.equal(newPacket.scope.items[0].digest, frame.digest);
  // 原发布件仍可核验，并保留当初采了哪一份
  const old = f.read('verify', { packet }, 32);
  assert.equal(old.authentic, true);
  assert.equal(old.status, 'superseded');
  assert.equal(old.sources[0].digest, frame.digest);
  assert.notEqual(old.sources[0].digest, originalDigest);
  assert.equal(packet.scope.items[0].digest, originalDigest);
  const compare = f.read('compare', { former: item.bulletin, later: correction.bulletin }, 32);
  assert.equal(compare.added.length, 1);
  assert.equal(compare.omitted.length, 1);
  assert.equal(compare.followed[0].needsFollowup, true);
  assert.equal(f.db.verify('auditor').status, 'consistent');
});

test('a ruling that neither material qualifies quarantines the position and keeps affected bulletins restricted', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 20, [signedReading(meter, cabinet, 1, 14)]);
  const item = publishedReport(f, meter, 24, 'report');
  f.receive('supplement', cabinet, 28, [signedReading(meter, cabinet, 1, 14, 6420)]);
  const key = disputeKey(meter, 1);
  f.put('ruling', 'inspector', 29, { kind: 'decide-dispute', dispute: key, decision: 'neither', note: '两份均无法对应现场' });
  const row = f.read('readings', { installation: meter.installation }, 29).items[0];
  assert.equal(row.phase, 'quarantined');
  assert.equal(row.quality, 'dispute-rejected');
  assert.equal(f.read('bulletin', { bulletin: item.bulletin }, 29).status, 'restricted');
  assert.throws(() => f.draft('again', 30, [ref(meter, 1)]), { code: 'bulletin_evidence' });
  assert.equal(f.db.verify('auditor').status, 'consistent');
});

test('a first-material ruling does not restore a bulletin whose evidence lost eligibility for another reason', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('first', cabinet, 20, [signedReading(meter, cabinet, 1, 14)]);
  const item = publishedReport(f, meter, 24, 'report');
  f.receive('supplement', cabinet, 28, [signedReading(meter, cabinet, 1, 14, 6420)]);
  const key = disputeKey(meter, 1);
  // 争议未决期间采集柜被撤回，证据另有资格问题
  f.put('withdraw', 'registrar', 29, { kind: 'withdraw-gateway', gateway: cabinet.gateway, reason: '停用采集柜' });
  f.put('ruling', 'inspector', 30, { kind: 'decide-dispute', dispute: key, decision: 'first', note: '现场确认原始材料' });
  assert.equal(f.read('bulletin', { bulletin: item.bulletin }, 30).status, 'restricted');
  assert.equal(f.db.verify('auditor').status, 'consistent');
});

test('a dispute cannot be ruled twice and a pending disputed frame holds the prefix until decided', (t) => {
  const f = setup(t);
  const { cabinet, meter } = f.basic();
  f.receive('ahead', cabinet, 17, [signedReading(meter, cabinet, 2, 13)]);
  f.receive('conflict', cabinet, 18, [signedReading(meter, cabinet, 2, 13, 8888)]);
  const key = disputeKey(meter, 2);
  f.receive('one', cabinet, 19, [signedReading(meter, cabinet, 1, 12)]);
  assert.equal(f.read('installation', { installation: meter.installation }, 19).head, 1);
  f.put('ruling', 'inspector', 21, { kind: 'decide-dispute', dispute: key, decision: 'second', note: '另一份属实' });
  assert.equal(f.read('installation', { installation: meter.installation }, 21).head, 2);
  assert.throws(() => f.put('again', 'inspector', 22,
    { kind: 'decide-dispute', dispute: key, decision: 'first', note: '重复裁定' }), { code: 'dispute_state' });
  assert.equal(f.db.verify('auditor').status, 'consistent');
});

test('bulletins using only unrelated observations proceed normally throughout the dispute', (t) => {
  const f = setup(t);
  const cabinet = f.connect();
  const otherCabinet = f.connect('cab-b', 'pool', 2);
  const meter = f.bind('meter-1', 'meter', 3);
  const other = f.bind('meter-2', 'meter-b', 9);
  f.calibrate(meter, 16, { starts: at(16), ends: at(400), reference: hash('cal-a') });
  f.calibrate(other, 17, { starts: at(17), ends: at(400), reference: hash('cal-b') });
  f.receive('a', cabinet, 20, [signedReading(meter, cabinet, 1, 18)]);
  f.receive('b', otherCabinet, 21, [signedReading(other, otherCabinet, 1, 19)]);
  f.receive('dispute-batch', cabinet, 22, [signedReading(meter, cabinet, 1, 18, 6420)]);
  const clean = publishedReport(f, other, 24, 'clean-report');
  assert.equal(f.read('bulletin', { bulletin: clean.bulletin }, 26).status, 'published');
  assert.equal(f.read('verify', { packet: f.read('packet', { bulletin: clean.bulletin }, 26) }, 26).current, true);
});
